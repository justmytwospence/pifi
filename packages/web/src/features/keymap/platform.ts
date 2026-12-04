import type { PiPlatform } from "./piKeymap";

export const isMac = (): boolean =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export const piPlatform = (): PiPlatform => {
  if (typeof navigator === "undefined") return "other";
  if (/Mac|iPhone|iPad/.test(navigator.platform)) return "mac";
  return /Win/.test(navigator.platform) ? "windows" : "other";
};
