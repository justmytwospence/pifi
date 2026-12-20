import { shell } from "../native/native";
import { isTextField } from "./useComposing";

/**
 * iOS Safari ignores `interactive-widget`: the on-screen keyboard shrinks only the visual
 * viewport and scrolls the page under it, so a full-height shell loses its top bar. While a text
 * field has the keyboard up this sizes the phone shell to the visible height (`--pifi-vh`) and
 * keeps the page scrolled to the top. The native app resizes its web view itself.
 */
export function installViewport(): () => void {
  const vv = typeof window === "undefined" ? null : window.visualViewport;
  if (!vv || shell() === "native") return () => undefined;
  const root = document.documentElement;
  const update = () => {
    const covered =
      vv.scale === 1 && isTextField(document.activeElement) && window.innerHeight - vv.height > 80;
    if (!covered) {
      root.style.removeProperty("--pifi-vh");
      return;
    }
    root.style.setProperty("--pifi-vh", `${Math.round(vv.height)}px`);
    if (vv.offsetTop > 0 || window.scrollY > 0) window.scrollTo(0, 0);
  };
  const deferred = () => setTimeout(update, 0);
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  document.addEventListener("focusin", update);
  document.addEventListener("focusout", deferred);
  return () => {
    vv.removeEventListener("resize", update);
    vv.removeEventListener("scroll", update);
    document.removeEventListener("focusin", update);
    document.removeEventListener("focusout", deferred);
    root.style.removeProperty("--pifi-vh");
  };
}
