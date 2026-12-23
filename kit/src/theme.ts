export type Theme = "light" | "dark";

let unfollow: (() => void) | undefined;

/** Lights the whole document; `system` follows the computer. Called once at the start and when the boss chooses. */
export function setTheme(choice: Theme | "system") {
  unfollow?.();
  unfollow = undefined;
  const set = (theme: Theme) => (document.documentElement.dataset.theme = theme);
  if (choice !== "system") return void set(choice);
  const light = matchMedia("(prefers-color-scheme: light)");
  const follow = () => set(light.matches ? "light" : "dark");
  follow();
  light.addEventListener("change", follow);
  unfollow = () => light.removeEventListener("change", follow);
}

export const theme = (): Theme => (document.documentElement.dataset.theme === "light" ? "light" : "dark");
