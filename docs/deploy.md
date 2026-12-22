# Deploying Tracewise publicly (Oracle Cloud Always Free)

This guide puts Tracewise on the internet at a free address such as `https://yourname.duckdns.org`.

**What runs where:**

| Part | Where | Cost |
|---|---|---|
| API, worker, Redis, dashboard + HTTPS (Caddy) | One Oracle Cloud **Always Free** ARM server (Docker Compose, `deploy/docker-compose.yml`) | Free |
| Database (MongoDB + Vector Search) | A **new** MongoDB Atlas M0 cluster, used only by the public site | Free |
| Address | A DuckDNS name (`yourname.duckdns.org`) | Free |
| HTTPS certificate | Let's Encrypt, fetched and renewed by Caddy | Free |
| AI (Groq + Voyage), email (Gmail SMTP) | The same keys as on your laptop | Free tiers |

Only ports 80 and 443 (Caddy) and 22 (SSH) are open to the internet. Redis and the API are reachable only from the other containers.

The address is the same for everything: the dashboard, the login cookie, and the SDKs (`https://yourname.duckdns.org/api/v1/events`).

Plan for about 1 to 2 hours the first time. Most of that is sign-ups and waiting for the first build.

---

## 1. Create the Oracle Cloud account

1. Sign up at **https://signup.cloud.oracle.com**.
2. **Home region:** pick it carefully, because it **cannot be changed later**, and Always Free servers can only be created there. From India, choose **India South (Hyderabad)** or **India West (Mumbai)**. Hyderabad is often reported to have more free ARM capacity, but that is not guaranteed.
3. **Card:** Oracle checks the card with a small temporary charge, which is refunded. Indian cards need **international / online transactions** turned on in your bank app. Oracle's FAQ says it accepts credit cards and debit cards that work like credit cards (Visa / Mastercard debit cards that can pay online), and refuses prepaid, virtual and single-use cards. The account stays free: Always Free resources are never charged.

## 2. Create the server

In the Oracle Cloud console, open **Compute → Instances → Create instance**. The screen names below may differ slightly from what you see.

| Setting | Value |
|---|---|
| Name | `tracewise` |
| Image | **Change image → Ubuntu → Canonical Ubuntu 24.04** (the normal one, not "Minimal") |
| Shape | **Change shape → Virtual machine → Ampere → VM.Standard.A1.Flex**, **2 OCPUs, 12 GB memory**. It shows "Always Free-eligible". The free allowance is 4 OCPUs and 24 GB in total, so this leaves room. |
| Networking | **Create new virtual cloud network** + **Create new public subnet**, and **Automatically assign public IPv4 address**: on |
| SSH keys | **Generate a key pair for me → Save private key**. Keep this file safe: it is the only way into the server. |
| Boot volume | Leave the default (about 47 GB; the free allowance is 200 GB in total) |

Click **Create**. When the state is **Running**, copy the **Public IP address** from the instance page.

If you see **"Out of capacity for shape VM.Standard.A1.Flex"**: no free ARM servers are left in that place right now.
- Try another **Availability domain** (in the Placement section), or 1 OCPU / 6 GB.
- Or try again a few hours later. This is common and not an error in your setup.

## 3. Open ports 80 and 443 in Oracle's firewall

Oracle blocks everything except SSH by default.

1. On the instance page, click the **subnet** link, then the **Default Security List**.
2. Click **Add Ingress Rules** and add two rules:

| Source CIDR | IP Protocol | Destination Port Range |
|---|---|---|
| `0.0.0.0/0` | TCP | `80` |
| `0.0.0.0/0` | TCP | `443` |

## 4. Log in to the server (from PowerShell on your laptop)

Move the downloaded key into your `.ssh` folder. Windows' SSH refuses a key that other accounts can read, so also lock its permissions:

```powershell
New-Item -ItemType Directory -Force "$HOME\.ssh" | Out-Null
Move-Item "$HOME\Downloads\ssh-key-*.key" "$HOME\.ssh\tracewise-oracle.key"
icacls "$HOME\.ssh\tracewise-oracle.key" /inheritance:r
icacls "$HOME\.ssh\tracewise-oracle.key" /grant:r "$($env:USERNAME):(R)"
ssh -i "$HOME\.ssh\tracewise-oracle.key" ubuntu@YOUR_SERVER_IP
```

On the first connection, answer `yes` to "Are you sure you want to continue connecting". The prompt changes to `ubuntu@tracewise:~$`.

**Every command in sections 5, 10 and 11 runs on the server** (in this SSH window), not on your laptop.

## 5. Prepare the server

```bash
sudo apt update && sudo apt -y upgrade

# Ubuntu on Oracle has its own firewall (iptables) that also blocks 80/443: open them, and save
# the rules so they survive a reboot. Do this BEFORE installing Docker (Docker adds its own rules).
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p udp --dport 443 -j ACCEPT
sudo netfilter-persistent save

# Docker (official install script) + permission to use it without sudo
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu
exit
```

Log in again with the same `ssh` command (the new permission only applies to a new login), then check:

```bash
docker run --rm hello-world
docker compose version
```

Expected: `Hello from Docker!` and `Docker Compose version v2...` (or newer).

## 6. Get a free address (DuckDNS)

1. Open **https://www.duckdns.org** and sign in (GitHub or Google).
2. Type a subdomain, e.g. `tracewise-yourname`, and click **add domain**.
3. In **current ip**, enter your server's public IP and click **update ip**.

Check from PowerShell on your laptop:

```powershell
Resolve-DnsName tracewise-yourname.duckdns.org -Type A
```

Expected: a line with your server's IP. In the rest of this guide, **`DOMAIN`** means this name (`tracewise-yourname.duckdns.org`, without `https://`).

## 7. A separate MongoDB Atlas cluster for the public site

Use a new, empty cluster, not the one your laptop uses, for two reasons:
- Your test data and test accounts stay off the public site.
- A free M0 cluster allows at most **3** search and vector search indexes in total ([MongoDB docs](https://www.mongodb.com/docs/vector-search/deployment/compatibility-limitations/)). Tracewise needs 2, so two copies of Tracewise cannot share one M0.

Atlas allows **one free cluster per project**, so create a new project:

1. **https://cloud.mongodb.com** → project menu (top left) → **New Project** → name it `tracewise-prod`.
2. **Create a cluster → M0 (Free)**, provider **AWS**, region **Mumbai (ap-south-1)**, which is near the server.
3. **Database Access → Add New Database User**: password authentication, **Autogenerate Secure Password**, and copy it. Role: **Read and write to any database**.
4. **Network Access → Add IP Address**: your **server's public IP** (it shows as `IP/32`). Only the server can connect. To run scripts from your laptop as well, add your laptop's IP too.
5. **Connect → Drivers**: copy the connection string. Put the password in it, and add the database name `tracewise` before the `?`:
   `mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/tracewise?retryWrites=true&w=majority`

Atlas clusters are replica sets, so transactions work.

## 8. A GitHub App for the public site

Register a **second** GitHub App for the public site, and keep your current one for `localhost`. An app has only one Setup URL, so a single app can't serve both.

Follow [github-app.md](github-app.md) with these values:

| Field | Value |
|---|---|
| GitHub App name | e.g. `Tracewise <yourname>` (it must be unique on GitHub) |
| Homepage URL | `https://DOMAIN` |
| Callback URL | `https://DOMAIN/api/github/callback` |
| Setup URL | `https://DOMAIN/api/github/setup` |
| Where can this GitHub App be installed? | **Any account**, so other people's websites can connect |

All other fields are the same as in [github-app.md](github-app.md). Keep the slug, Client ID, client secret and the `.pem` file for the next step.

## 9. The server's settings file (on your laptop)

The server needs its own `backend/.env`. Build it on your laptop from your current one, then copy it to the server. Run these from the `Error-Tracker` folder:

```powershell
Copy-Item backend\.env backend\.env.prod
code backend\.env.prod
```

`.env.prod` is ignored by git (the `.env.*` rule), like `.env`. In the editor, change these lines and save:

| Line | New value |
|---|---|
| `MONGODB_URI` | The connection string from step 7 |
| `JWT_SECRET` | A **new** secret. Generate it with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` and paste it into the file. The public site must not share secrets with your laptop. |
| `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | The values of the app from step 8 |
| `GITHUB_APP_PRIVATE_KEY` | **Delete this line** (it is added again just below, from the new app's `.pem`) |
| `FIX_CONFIRM_MINUTES`, `AI_LOG_PROMPTS`, `AUTH_RATE_LIMIT_ENABLED` | Delete them if present, to get the safe defaults (30 minutes, prompts not printed, login limits on) |

Keep `ADMIN_EMAILS`, `MAIL_*`, `LLM_*`, `VOYAGE_API_KEY`, `EMBEDDING_MODEL`, `CODE_EMBEDDING_MODEL` and `AGENT_MODEL` as they are. You don't need to change `NODE_ENV`, `PORT`, `REDIS_URL` or `DASHBOARD_URL`: `deploy/docker-compose.yml` sets them.

Add the new app's private key on one line, without printing it:

```powershell
$pem = (Get-Content "$HOME\Downloads\YOUR-NEW-APP.private-key.pem" -Raw).Trim() -replace '\r?\n', '\n'
Add-Content backend\.env.prod "GITHUB_APP_PRIVATE_KEY=`"$pem`""
```

## 10. Download Tracewise and start it (on the server)

```bash
git clone https://github.com/YOUR_GITHUB_NAME/Error-Tracker.git
```

If the repository is private, git asks for a username and a password. For the password, use a GitHub **personal access token** (fine-grained, read-only "Contents" on this repo); your GitHub password won't work.

Now copy the settings file. Run this **from PowerShell on your laptop**, in the `Error-Tracker` folder:

```powershell
scp -i "$HOME\.ssh\tracewise-oracle.key" backend\.env.prod ubuntu@YOUR_SERVER_IP:~/Error-Tracker/backend/.env
```

Back **on the server**:

```bash
cd ~/Error-Tracker/deploy
echo "DOMAIN=tracewise-yourname.duckdns.org" > .env
docker compose up -d --build
```

The first build takes about 5 to 15 minutes: it installs the packages, typechecks the backend and builds the dashboard. When it is done:

```bash
docker compose ps
```

Expected: `api` (healthy), `redis` (healthy), `web` and `worker`, all `Up`. Then check the certificate:

```bash
docker compose logs web | grep -i "certificate obtained"
```

Expected: a line with `certificate obtained successfully` and your DOMAIN.

Create the two vector indexes on the new Atlas cluster (once):

```bash
docker compose exec api npm run ai:index
docker compose exec api npm run agent:index
```

Expected: `Index "..." is ready` for the first one, and `Creating vector index ... on codechunks.embedding` for the second.

## 11. Check that it works

**1. Health**, from PowerShell on your laptop:

```powershell
Invoke-RestMethod https://DOMAIN/health
```

Expected: `db` = `up` and `redis` = `up`.

**2. Dashboard.** Open `https://DOMAIN` in the browser. You should see the padlock and the landing page.
- **Sign up** with an email from `ADMIN_EMAILS`. The 6-digit code arrives by email.
- After you sign in, the account can open **Admin** (it chooses between My projects and Admin).

**3. A real error from the internet.**
- Create a project and copy its **server key** from the setup page.
- Keep the issue list open in the browser.
- On your laptop (PowerShell), paste the key between the quotes, then run:

```powershell
$domain = "DOMAIN"
$key = "PASTE_THE_SERVER_KEY"
$event = @{
  eventId = [guid]::NewGuid().ToString()
  timestamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
  platform = "node"
  exception = @{ type = "Error"; message = "Hello from my laptop" }
  stacktrace = @(@{ function = "main"; file = "/app/hello.js"; line = 1; column = 1; inApp = $true })
  release = "test@1"
  environment = "production"
} | ConvertTo-Json -Depth 5
(Invoke-WebRequest -UseBasicParsing -Method Post -Uri "https://$domain/api/v1/events" -Headers @{ "x-api-key" = $key } -ContentType "application/json" -Body $event).StatusCode
```

Expected: `202`. Within about 2 seconds, the issue **"Error: Hello from my laptop"** appears in the open dashboard without a refresh.

**4. Your websites.** In the SDK setup, use `endpoint: "https://DOMAIN"` and the keys from the public dashboard. For a browser key, add the website's address under **Settings → Allowed websites**.

---

## Everyday commands (on the server, in `~/Error-Tracker/deploy`)

| What | Command |
|---|---|
| Update to the latest code | `cd ~/Error-Tracker && git pull && cd deploy && docker compose up -d --build` |
| See the logs | `docker compose logs -f api worker` (Ctrl+C stops watching, not the app) |
| Status | `docker compose ps` |
| Restart everything | `docker compose restart` |
| Stop | `docker compose down`. Your data is in Atlas and stays. **Don't** add `-v`: that also deletes the HTTPS certificate and the Redis queue. |
| Change a setting | Edit `backend/.env` on the server (`nano ~/Error-Tracker/backend/.env`), then `docker compose up -d` |
| Run a script | `docker compose exec api npm run <script>` (e.g. `ai:index`) |

## Keeping it running

- **Restarts:** the containers start again by themselves after a crash or a server reboot (`restart: unless-stopped`; Docker starts at boot).
- **Idle servers:** Oracle's documentation says it may **reclaim idle Always Free instances** (very low CPU, network and memory use over 7 days). A quiet Tracewise can look idle. To avoid this, you can **upgrade the account to Pay As You Go**: Always Free resources stay free. If you do, also create a **budget alert** (Billing → Budgets, e.g. ₹100) so that anything accidentally paid is noticed at once.
- **Backups:** the free Atlas M0 cluster has no automatic backups. For a demo this is fine. For real users, move to a paid tier or export regularly with `mongodump`.
- **Disk:** container logs are capped at 30 MB per container. Old images pile up after many updates; `docker image prune -f` removes the unused ones.

## When something goes wrong

| What you see | Why, and the fix |
|---|---|
| The browser can't reach `https://DOMAIN` at all | Port 443 is closed. Check the Security List (step 3) and the iptables rules (step 5); `sudo iptables -L INPUT -n --line-numbers` must show ACCEPT for 80 and 443 **above** the REJECT line. Also check that DuckDNS points to the server's current IP. |
| `docker compose logs web` shows certificate errors | Let's Encrypt couldn't reach the server on port 80, or DOMAIN doesn't point to it. Fix that, then `docker compose restart web`. Don't restart it many times in a row: Let's Encrypt limits failed attempts per hour. |
| `api` stays `unhealthy`, and `docker compose logs api` shows a MongoDB error | The server's IP isn't in Atlas **Network Access**, or `MONGODB_URI` is wrong (password, or `/tracewise` missing). |
| `Invalid environment variables (check backend/.env)` | A value in the server's `backend/.env` is wrong. The lines after the message name it. |
| No sign-up email | `MAIL_USER` / `MAIL_PASS` missing in the server's `backend/.env`. Look for the mail error in `docker compose logs api`. |
| "Connect with GitHub" lands on a GitHub error page | The production app's Callback URL or Setup URL isn't `https://DOMAIN/api/github/...`, or `backend/.env` still has the laptop app's values. |
| `Out of capacity` when creating the server | See step 2. |
