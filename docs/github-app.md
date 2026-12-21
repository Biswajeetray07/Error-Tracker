# "Connect with GitHub": setting up the Tracewise GitHub App

Website owners connect their repository to the AI fix agent with one click:
**Settings → Connect with GitHub → sign in → install Tracewise on the repo → pick it**.
They never create or paste a token.

For this to work, whoever runs Tracewise registers **one** GitHub App, **once**, and puts its four values in `backend/.env`. Without them, the fix agent cannot be connected to a repository (error tracking and AI summaries still work).

## How it works

1. **Connect with GitHub** sends the user to GitHub's sign-in page. It carries a signed `state` that is tied to this project and this user, and it expires after 15 minutes.
2. GitHub sends the browser back to `/api/github/callback` with a one-time `code`. The API passes it on to the dashboard page `/github/callback`.
3. The backend checks the `state`. It exchanges the `code` for the user's token, then **asks GitHub** which installations of the app this user can access, and their repositories. It never trusts an `installation_id` from a URL, because GitHub warns that these can be faked. The user's token is used for this and then forgotten.
4. The user picks a repository from that list. The server only accepts a repository from the list it signed.
5. From then on, the agent works with **installation tokens**. They last one hour and are created only when needed. No long-lived token is stored.

If the app isn't installed yet, step 3 finds no repositories, and the page shows **Install Tracewise on GitHub**. After installing, GitHub returns the user to `/api/github/setup`, which signs them in again to list the new repositories.

## Register the app (once)

Open **https://github.com/settings/apps/new**. For an organization, use the organization's Settings → Developer settings → GitHub Apps.

| Field | Value |
|---|---|
| GitHub App name | Any unique name, e.g. `Tracewise <yourname>`. It becomes the app's URL name (the *slug*). |
| Homepage URL | Your dashboard, e.g. `http://localhost:8080` |
| Callback URL | `http://localhost:4000/api/github/callback` (your API address + `/api/github/callback`) |
| Expire user authorization tokens | leave checked |
| Request user authorization (OAuth) during installation | **unchecked** |
| Enable Device Flow | unchecked |
| Setup URL | `http://localhost:4000/api/github/setup` |
| Redirect on update | **checked** |
| Webhook → Active | **unchecked** (Tracewise asks GitHub itself; nothing needs to reach your PC) |
| Repository permissions | **Contents: Read and write**, **Pull requests: Read and write**, **Actions: Read-only**. Metadata: Read-only is added automatically. |
| Where can this GitHub App be installed? | "Only on this account" while you test. Choose "Any account" when other people's websites should connect. |

Click **Create GitHub App**. Then, on the app's settings page:

1. **Slug:** the last part of the page address, `github.com/settings/apps/<slug>`.
2. **Client ID:** shown near the top (starts with `Iv`).
3. **Client secret:** click **Generate a new client secret** and copy it right away, because it's shown once.
4. **Private key:** at the bottom of the page, click **Generate a private key**. A `.pem` file downloads.

## Put the values in `backend/.env`

Add these lines, with your values:

```
GITHUB_APP_SLUG=tracewise-yourname
GITHUB_APP_CLIENT_ID=Iv23li...
GITHUB_APP_CLIENT_SECRET=...
```

The private key has to go on **one line**. This PowerShell command (run from the `Error-Tracker` folder) adds it for you without printing it:

```powershell
$pem = (Get-Content "$HOME\Downloads\YOUR-APP.private-key.pem" -Raw).Trim() -replace '\r?\n', '\n'
Add-Content backend\.env "GITHUB_APP_PRIVATE_KEY=`"$pem`""
```

Then restart the API and the worker. With Docker, run `docker compose up -d`.

Keep the `.pem` file and the client secret private: never commit them. Anyone who has them can act as your app on every repository it's installed on. If one leaks, delete it on the app's settings page and generate a new one.

## When you deploy

Change the **Callback URL** and the **Setup URL** to your public API address, e.g. `https://api.example.com/api/github/callback`. Set `DASHBOARD_URL` to the public dashboard address: the API sends people there after GitHub.
