/** Light/dark theme. The choice lives in a cookie so the server renders the right theme with no flash. */
export type Theme = "light" | "dark";

export const THEME_COOKIE = "nexora-theme";
export const DEFAULT_THEME: Theme = "light";

/** Browser chrome color (address bar, etc.) for each theme: the page background. */
export const THEME_COLOR: Record<Theme, string> = { light: "#f5f7fb", dark: "#0b1020" };

export const parseTheme = (v: string | undefined | null): Theme => (v === "dark" ? "dark" : v === "light" ? "light" : DEFAULT_THEME);
