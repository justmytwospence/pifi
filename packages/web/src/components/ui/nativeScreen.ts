import { useLayoutEffect, useRef } from "react";
import { toChrome } from "../../native/bridge";
import { postNative, shell } from "../../native/native";
import { topKeyboardLayer } from "./keyboardLayers";
import type { MenuHeading, MenuItem } from "./Menu";
import type { ScreenProps } from "./Screen";

/**
 * In the native app, every mounted Screen stacks here; the one on top tells the app what its bars
 * show (`{type:"screen", chrome}`) and receives the app's taps on them (`window.pifiScreen`).
 */
interface Entry {
  props: ScreenProps;
}

const stack: Entry[] = [];
let lastSent = "";

function report(): void {
  const top = stack[stack.length - 1];
  if (!top) return;
  const chrome = toChrome(top.props);
  const json = JSON.stringify(chrome);
  if (json === lastSent) return;
  lastSent = json;
  void postNative({ type: "screen", chrome });
}

function findItem(
  items: (MenuItem | MenuHeading | "separator")[] | undefined,
  id: string,
): MenuItem | undefined {
  return items?.find((i): i is MenuItem => i !== "separator" && !("heading" in i) && i.id === id);
}

function install(): void {
  const w = window as unknown as { pifiScreen?: unknown };
  if (w.pifiScreen) return;
  const top = () => stack[stack.length - 1]?.props;
  w.pifiScreen = {
    action: (id: string) =>
      top()
        ?.actions?.find((a) => a.id === id)
        ?.onPress?.(),
    menuItem: (actionId: string, itemId: string) =>
      findItem(top()?.actions?.find((a) => a.id === actionId)?.menu, itemId)?.onSelect(),
    primary: () => top()?.primaryAction?.onPress?.(),
    primaryItem: (itemId: string) => findItem(top()?.primaryAction?.menu, itemId)?.onSelect(),
    back: () => {
      const back = top()?.back;
      if (back && "onBack" in back) back.onBack();
    },
    // The app's scrim was tapped: close the top overlay, as Escape does.
    dismiss: () => topKeyboardLayer()?.onEscape(),
  };
}

/** Reports a screen's bars to the native app (docs/native-bridge.md). */
export function useNativeScreen(props: ScreenProps): void {
  const entry = useRef<Entry>({ props });
  entry.current.props = props;
  useLayoutEffect(() => {
    if (shell() !== "native") return;
    install();
    const e = entry.current;
    stack.push(e);
    report();
    return () => {
      const i = stack.indexOf(e);
      if (i >= 0) stack.splice(i, 1);
      report();
    };
  }, []);
  // Every render: the declaration may have changed (titles, menus, disabled states).
  useLayoutEffect(() => {
    if (shell() === "native" && stack[stack.length - 1] === entry.current) report();
  });
}
