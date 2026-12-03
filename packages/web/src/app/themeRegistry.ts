import type { ITheme } from "@xterm/xterm";

export type Scheme = "light" | "dark";
export type ThemeMode = "system" | "light" | "dark";
export type ShikiThemeId =
  | "github-light"
  | "github-dark"
  | "solarized-light"
  | "solarized-dark"
  | "github-light-default"
  | "github-dark-default"
  | "catppuccin-latte"
  | "catppuccin-mocha"
  | "gruvbox-light-medium"
  | "gruvbox-dark-medium"
  | "rose-pine-dawn"
  | "nord"
  | "dracula"
  | "tokyo-night"
  | "one-dark-pro";

export interface ThemeDef {
  id: string;
  label: string;
  scheme: Scheme;
  /** Syntax-highlighting theme for code blocks. */
  shiki: ShikiThemeId;
  /** Terminal palette; dark themes only. */
  terminal?: ITheme;
}

/** bg, fg, 8 normal ANSI colors, 8 bright ANSI colors (cursor defaults to the foreground). */
function palette(bg: string, fg: string, ansi: string, cursor = fg): ITheme {
  const c = ansi.split(" ");
  return {
    background: bg,
    foreground: fg,
    cursor,
    selectionBackground: "rgba(127, 127, 127, 0.35)",
    black: c[0],
    red: c[1],
    green: c[2],
    yellow: c[3],
    blue: c[4],
    magenta: c[5],
    cyan: c[6],
    white: c[7],
    brightBlack: c[8],
    brightRed: c[9],
    brightGreen: c[10],
    brightYellow: c[11],
    brightBlue: c[12],
    brightMagenta: c[13],
    brightCyan: c[14],
    brightWhite: c[15],
  };
}

export const THEMES: readonly ThemeDef[] = [
  { id: "pifi-light", label: "PiFi Light", scheme: "light", shiki: "github-light" },
  { id: "solarized-light", label: "Solarized Light", scheme: "light", shiki: "solarized-light" },
  { id: "github-light", label: "GitHub Light", scheme: "light", shiki: "github-light-default" },
  { id: "catppuccin-latte", label: "Catppuccin Latte", scheme: "light", shiki: "catppuccin-latte" },
  { id: "gruvbox-light", label: "Gruvbox Light", scheme: "light", shiki: "gruvbox-light-medium" },
  { id: "rose-pine-dawn", label: "Rosé Pine Dawn", scheme: "light", shiki: "rose-pine-dawn" },
  {
    id: "pifi-dark",
    label: "PiFi Dark",
    scheme: "dark",
    shiki: "github-dark",
    terminal: { background: "#000000", foreground: "#ffffff", cursor: "#ffffff" },
  },
  {
    id: "solarized-dark",
    label: "Solarized Dark",
    scheme: "dark",
    shiki: "solarized-dark",
    terminal: palette(
      "#002b36",
      "#839496",
      "#073642 #dc322f #859900 #b58900 #268bd2 #d33682 #2aa198 #eee8d5 #586e75 #cb4b16 #586e75 #657b83 #839496 #6c71c4 #93a1a1 #fdf6e3",
    ),
  },
  {
    id: "github-dark",
    label: "GitHub Dark",
    scheme: "dark",
    shiki: "github-dark-default",
    terminal: palette(
      "#0d1117",
      "#e6edf3",
      "#484f58 #ff7b72 #3fb950 #d29922 #58a6ff #bc8cff #39c5cf #b1bac4 #6e7681 #ffa198 #56d364 #e3b341 #79c0ff #d2a8ff #56d4dd #ffffff",
    ),
  },
  {
    id: "catppuccin-mocha",
    label: "Catppuccin Mocha",
    scheme: "dark",
    shiki: "catppuccin-mocha",
    terminal: palette(
      "#1e1e2e",
      "#cdd6f4",
      "#45475a #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #bac2de #585b70 #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #a6adc8",
      "#f5e0dc",
    ),
  },
  {
    id: "gruvbox-dark",
    label: "Gruvbox Dark",
    scheme: "dark",
    shiki: "gruvbox-dark-medium",
    terminal: palette(
      "#282828",
      "#ebdbb2",
      "#282828 #cc241d #98971a #d79921 #458588 #b16286 #689d6a #a89984 #928374 #fb4934 #b8bb26 #fabd2f #83a598 #d3869b #8ec07c #ebdbb2",
    ),
  },
  {
    id: "nord",
    label: "Nord",
    scheme: "dark",
    shiki: "nord",
    terminal: palette(
      "#2e3440",
      "#d8dee9",
      "#3b4252 #bf616a #a3be8c #ebcb8b #81a1c1 #b48ead #88c0d0 #e5e9f0 #4c566a #bf616a #a3be8c #ebcb8b #81a1c1 #b48ead #8fbcbb #eceff4",
    ),
  },
  {
    id: "dracula",
    label: "Dracula",
    scheme: "dark",
    shiki: "dracula",
    terminal: palette(
      "#282a36",
      "#f8f8f2",
      "#21222c #ff5555 #50fa7b #f1fa8c #bd93f9 #ff79c6 #8be9fd #f8f8f2 #6272a4 #ff6e6e #69ff94 #ffffa5 #d6acff #ff92df #a4ffff #ffffff",
    ),
  },
  {
    id: "tokyo-night",
    label: "Tokyo Night",
    scheme: "dark",
    shiki: "tokyo-night",
    terminal: palette(
      "#1a1b26",
      "#c0caf5",
      "#15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5",
    ),
  },
  {
    id: "one-dark",
    label: "One Dark",
    scheme: "dark",
    shiki: "one-dark-pro",
    terminal: palette(
      "#282c34",
      "#abb2bf",
      "#282c34 #e06c75 #98c379 #e5c07b #61afef #c678dd #56b6c2 #abb2bf #5c6370 #e06c75 #98c379 #d19a66 #61afef #c678dd #56b6c2 #ffffff",
    ),
  },
];

export const DEFAULT_THEME: Record<Scheme, string> = { light: "pifi-light", dark: "pifi-dark" };

export function themesFor(scheme: Scheme): ThemeDef[] {
  return THEMES.filter((t) => t.scheme === scheme);
}

/** The theme for an id when it exists and has this scheme, else the scheme's default. */
export function themeFor(id: string | null | undefined, scheme: Scheme): ThemeDef {
  const found = THEMES.find((t) => t.id === id && t.scheme === scheme);
  return found ?? (THEMES.find((t) => t.id === DEFAULT_THEME[scheme]) as ThemeDef);
}

export function resolveScheme(mode: ThemeMode, systemDark: boolean): Scheme {
  return mode === "system" ? (systemDark ? "dark" : "light") : mode;
}

/**
 * The mode after flipping the active scheme: the opposite scheme, or System when that is what
 * the device already shows, so the app keeps following the device where it can.
 */
export function toggledMode(active: Scheme, systemDark: boolean): ThemeMode {
  const next: Scheme = active === "dark" ? "light" : "dark";
  return next === (systemDark ? "dark" : "light") ? "system" : next;
}
