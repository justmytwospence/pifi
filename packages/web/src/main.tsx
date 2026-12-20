import "./styles.css";
import "./themes.css";
import "@fontsource-variable/source-serif-4/wght.css";
import "@fontsource-variable/source-serif-4/wght-italic.css";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, useNavigate } from "react-router";
import { installAppName } from "./app/appName";
import { installAppUpdates } from "./app/appUpdate";
import { checkAuth, initAuth } from "./app/auth";
import { installDensity } from "./app/density";
import { AppRoutes } from "./app/routes";
import { installTextAlign } from "./app/textAlign";
import { installTheme } from "./app/theme";
import { installShortViewport } from "./app/useBreakpoint";
import { installViewport } from "./app/viewport";
import { captureCatalogCallback } from "./features/settings/catalogCallback";
import { NativeRouteGuard } from "./native/NativeRouteGuard";
import { shell } from "./native/native";
import { closeResolvedNotifications } from "./push";

/** Notification clicks on an open window navigate in place (see sw.ts). */
function ServiceWorkerNavigation() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; url?: string } | null;
      if (data?.type !== "navigate" || typeof data.url !== "string") return;
      const url = new URL(data.url, location.origin);
      if (url.origin !== location.origin) return;
      navigate(url.pathname + url.search + url.hash);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    // A clear push while the app was in the background leaves a silent "Resolved" notice.
    const closeResolved = () => {
      if (document.visibilityState === "visible") void closeResolvedNotifications();
    };
    closeResolved();
    document.addEventListener("visibilitychange", closeResolved);
    return () => {
      navigator.serviceWorker.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", closeResolved);
    };
  }, [navigate]);
  return null;
}

captureCatalogCallback();
initAuth();
installDensity();
installTextAlign();
installShortViewport();
installTheme();
installViewport();
installAppUpdates();
installAppName();
if (
  !/^\/(sign-in|enroll)/.test(location.pathname) ||
  !/token=/.test(location.hash + location.search)
) {
  void checkAuth();
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <ServiceWorkerNavigation />
      {shell() === "native" && location.pathname !== "/native/bridge" && <NativeRouteGuard />}
      <AppRoutes />
    </BrowserRouter>
  </StrictMode>,
);
