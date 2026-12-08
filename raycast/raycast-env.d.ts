/// <reference types="@raycast/api">

/* 🚧 🚧 🚧
 * This file is auto-generated from the extension's manifest.
 * Do not modify manually. Instead, update the `package.json` file.
 * 🚧 🚧 🚧 */

/* eslint-disable @typescript-eslint/ban-types */

type ExtensionPreferences = {
  /** Coordinator URL - Base URL of your PiFi coordinator, such as https://pifi.example.com. Leave empty to use the one from Sign In or ~/.config/pifi/client.json. */
  "coordinatorUrl"?: string,
  /** Device Credential - A PiFi device credential. Takes priority over Sign In and ~/.config/pifi/client.json. Needs the Coordinator URL. */
  "token"?: string,
  /** Terminal - Terminal used by Open in Terminal (pifi tui). Ghostty, Terminal and iTerm are supported. */
  "terminalApp"?: import("@raycast/api").Application,
  /** pifi Executable - Path to the pifi command. Leave empty to look in /opt/homebrew/bin, /usr/local/bin and ~/.local/bin. */
  "pifiPath"?: string,
  /** Client Config Path - Where pifi login stored its credential. Defaults to ~/.config/pifi/client.json (like PIFI_CLIENT_CONFIG). */
  "clientConfigPath"?: string
}

/** Preferences accessible in all the extension's commands */
declare type Preferences = ExtensionPreferences

declare namespace Preferences {
  /** Preferences accessible in the `sessions` command */
  export type Sessions = ExtensionPreferences & {}
  /** Preferences accessible in the `attention` command */
  export type Attention = ExtensionPreferences & {}
  /** Preferences accessible in the `tasks` command */
  export type Tasks = ExtensionPreferences & {}
  /** Preferences accessible in the `create-task` command */
  export type CreateTask = ExtensionPreferences & {}
  /** Preferences accessible in the `start-session` command */
  export type StartSession = ExtensionPreferences & {}
  /** Preferences accessible in the `issues` command */
  export type Issues = ExtensionPreferences & {}
  /** Preferences accessible in the `hosts` command */
  export type Hosts = ExtensionPreferences & {}
  /** Preferences accessible in the `menu-bar` command */
  export type MenuBar = ExtensionPreferences & {}
  /** Preferences accessible in the `sign-in` command */
  export type SignIn = ExtensionPreferences & {}
}

declare namespace Arguments {
  /** Arguments passed to the `sessions` command */
  export type Sessions = {}
  /** Arguments passed to the `attention` command */
  export type Attention = {}
  /** Arguments passed to the `tasks` command */
  export type Tasks = {}
  /** Arguments passed to the `create-task` command */
  export type CreateTask = {}
  /** Arguments passed to the `start-session` command */
  export type StartSession = {}
  /** Arguments passed to the `issues` command */
  export type Issues = {}
  /** Arguments passed to the `hosts` command */
  export type Hosts = {}
  /** Arguments passed to the `menu-bar` command */
  export type MenuBar = {}
  /** Arguments passed to the `sign-in` command */
  export type SignIn = {}
}

