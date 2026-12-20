import { platform, postNative } from "../native/native";

export type ShareResult = "shared" | "copied" | "cancelled" | "failed";

/**
 * Shares a link: the system share sheet in the app, `navigator.share` where the browser has it
 * (phones, the installed web app), otherwise the link goes on the clipboard.
 */
export async function shareLink(data: { title?: string; url: string }): Promise<ShareResult> {
  if (platform() !== "web") {
    const out = await postNative({ type: "share", ...data });
    if (out.kind === "ok") return out.reply === "shared" ? "shared" : "cancelled";
    if (out.kind === "error") return "cancelled";
  }
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share(data);
      return "shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "cancelled";
    }
  }
  try {
    await navigator.clipboard.writeText(data.url);
    return "copied";
  } catch {
    return "failed";
  }
}
