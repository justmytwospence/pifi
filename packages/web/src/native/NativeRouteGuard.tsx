import { useEffect, useRef } from "react";
import { type Location, useLocation, useNavigate, useNavigationType } from "react-router";
import { useNavLayout } from "../app/navigation";
import { type ScreenRef, screenChain } from "../app/stack/screens";
import { guardDecision } from "./bridge";
import { postNative } from "./native";

const href = (l: Location) => l.pathname + l.search + l.hash;

/** Set while `window.pifiGo` moves this web view to the screen the app gives it. */
let adopting = false;
let warmed = false;

/**
 * In the native app each web view is one screen: a link to another screen asks the app to push it
 * (`open`), a link to the screen beneath asks it to pop (`pop`), and this page stays where it was.
 */
export function NativeRouteGuard() {
  const location = useLocation();
  const type = useNavigationType();
  const navigate = useNavigate();
  const nav = useNavLayout();
  const root = useRef<ScreenRef[] | null>(null);
  const allowed = useRef<Location | null>(null);
  const undoing = useRef(false);
  // A warm web view (`/native/blank`) is handed its screen by the app: it becomes that screen.
  useEffect(() => {
    (window as unknown as { pifiGo?: (path: string) => void }).pifiGo = (path) => {
      adopting = true;
      navigate(path, { replace: true });
    };
    if (location.pathname === "/native/blank" && !warmed) {
      warmed = true;
      void postNative({ type: "warm" });
    }
    // biome-ignore lint/correctness/useExhaustiveDependencies: installed once, on the first screen
  }, [navigate, location.pathname]);
  useEffect(() => {
    if (adopting) {
      adopting = false;
      root.current = screenChain(location.pathname, nav);
      allowed.current = location;
      return;
    }
    if (!root.current) {
      root.current = screenChain(location.pathname, nav);
      allowed.current = location;
      return;
    }
    if (undoing.current) {
      undoing.current = false;
      return;
    }
    const decision = guardDecision(root.current, screenChain(location.pathname, nav));
    if (decision === "allow") {
      allowed.current = location;
      return;
    }
    const previous = allowed.current;
    void postNative(
      decision === "open" ? { type: "open", path: href(location) } : { type: "pop" },
    ).then((reply) => {
      if (reply.kind === "missing" || !previous) return;
      undoing.current = true;
      if (type === "PUSH") navigate(-1);
      else navigate(href(previous), { replace: true, state: previous.state });
    });
  }, [location, nav, navigate, type]);
  return null;
}
