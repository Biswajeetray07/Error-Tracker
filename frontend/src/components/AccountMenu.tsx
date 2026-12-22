import { LogOut, Settings, Shield } from "lucide-react";
import { useNavigate } from "react-router";
import { useAuth } from "../auth/context";
import { initials } from "../lib/format";
import { Menu, MenuItem, MenuSeparator } from "./Menu";

/** The avatar at the top right: who is signed in, Account settings, Admin (admins only), Log out */
export function AccountMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;

  return (
    <Menu
      label="Account menu"
      buttonClassName="grid h-8 w-8 place-items-center rounded-full bg-muted text-xs font-semibold text-foreground ring-1 ring-border transition-shadow hover:ring-input aria-expanded:ring-2 aria-expanded:ring-ring/40"
      button={initials(user.name, user.email)}
      className="w-60"
    >
      <div className="px-2 py-2">
        {user.name && <p className="truncate text-sm font-medium text-foreground">{user.name}</p>}
        <p className="truncate text-xs text-muted-foreground">{user.email}</p>
      </div>
      <MenuSeparator />
      <MenuItem icon={Settings} onSelect={() => navigate("/account")}>
        Account settings
      </MenuItem>
      {user.role === "admin" && (
        <MenuItem icon={Shield} onSelect={() => navigate("/admin")}>
          Admin dashboard
        </MenuItem>
      )}
      <MenuSeparator />
      <MenuItem icon={LogOut} onSelect={() => void logout()}>
        Log out
      </MenuItem>
    </Menu>
  );
}
