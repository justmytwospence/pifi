import { platform, postNative } from "../native/native";

let iosSwitch: HTMLLabelElement | null = null;

/** The kinds the apps play (docs/native-bridge.md). */
export type HapticKind = "select" | "impact" | "success" | "warning";

const VIBRATE: Record<HapticKind, number | number[]> = {
  select: 8,
  impact: 15,
  success: [10, 40, 10],
  warning: [20, 60, 20],
};

function isAppleTouch(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/**
 * A tap of the haptic engine. In the app it is the system's own feedback; Android browsers have
 * `navigator.vibrate`; iOS Safari (18+) has none, but toggling a native switch control plays its
 * haptic, so we click a hidden one.
 */
export function haptic(kind: HapticKind = "select"): void {
  try {
    if (platform() !== "web") {
      void postNative({ type: "haptic", kind });
      return;
    }
    if (typeof navigator.vibrate === "function") {
      navigator.vibrate(VIBRATE[kind]);
      return;
    }
    if (!isAppleTouch()) return;
    if (!iosSwitch) {
      const label = document.createElement("label");
      label.setAttribute("aria-hidden", "true");
      label.style.cssText =
        "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-10px;top:0";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.setAttribute("switch", "");
      input.tabIndex = -1;
      label.appendChild(input);
      document.body.appendChild(label);
      iosSwitch = label;
    }
    iosSwitch.click();
  } catch {
    // Haptics are optional.
  }
}
