import { Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { followSystemTheme, setThemePref } from "../lib/theme";

const isDark = () => document.documentElement.classList.contains("dark");

/**
 * Light / dark switch: every click flips it and remembers the choice. Until the first click,
 * the device's setting decides (and a change on the device is followed).
 */
export function ThemeToggle() {
  const [dark, setDark] = useState(isDark);
  useEffect(() => followSystemTheme(() => setDark(isDark())), []);

  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  return (
    <button
      type="button"
      onClick={() => {
        setThemePref(dark ? "light" : "dark");
        setDark(!dark);
      }}
      className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      title={label}
      aria-label={label}
    >
      {dark ? <Moon className="h-4 w-4" aria-hidden /> : <Sun className="h-4 w-4" aria-hidden />}
    </button>
  );
}
