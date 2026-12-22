// Light / dark / follow the device. The choice is kept in localStorage ("tw-theme");
// index.html applies it before the first paint, so a page never flashes white in dark mode.

export type ThemePref = "light" | "dark" | "system";

const KEY = "tw-theme";
const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

export function getThemePref(): ThemePref {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

function apply(pref: ThemePref) {
  const dark = pref === "dark" || (pref === "system" && darkQuery().matches);
  document.documentElement.classList.toggle("dark", dark);
}

export function setThemePref(pref: ThemePref) {
  try {
    if (pref === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    // private mode: the choice lasts for this page only
  }
  apply(pref);
}

/**
 * Until the user picks light or dark, follow the device switching between them
 * (`onApplied` runs after each switch). Returns the stop function.
 */
export function followSystemTheme(onApplied?: () => void): () => void {
  const query = darkQuery();
  const onChange = () => {
    if (getThemePref() === "system") {
      apply("system");
      onApplied?.();
    }
  };
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
