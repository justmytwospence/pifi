// The maker of the plugin's names (`pifi.sessions.<short>`): a module of its own, so every file declaring a name
// imports it without a cycle.
import { plugin } from "@earendil-works/pi-roam/v1";

export const feedPlugin = plugin("pifi.sessions");
