/**
 * Name the installed app after the manifest this deployment serves. The web image serves the
 * dev build's manifest ("PiFi Dev") when PIFI_WEB_FLAVOR=dev (deploy/web.Caddyfile), but iOS
 * names a home-screen app from `apple-mobile-web-app-title`, which index.html fixes at "PiFi".
 */
export function installAppName(): void {
  void fetch("/manifest.webmanifest")
    .then((r) => (r.ok ? r.json() : null))
    .then((m: { short_name?: unknown } | null) => {
      const name = m?.short_name;
      if (typeof name !== "string" || !name) return;
      document
        .querySelector('meta[name="apple-mobile-web-app-title"]')
        ?.setAttribute("content", name);
    })
    .catch(() => {});
}
