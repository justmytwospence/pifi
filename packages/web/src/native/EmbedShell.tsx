import { ShellRoutes } from "../app/routes";
import { Toaster } from "../components/ui/Toast";
import { OpenInClientDialog } from "../features/clients/OpenInClient";
import { SessionSwitcher } from "../features/palette/SessionSwitcher";

/**
 * The page inside the native app's web view: no rail, tab bar or nav bar (the app draws them
 * from what the page's Screen declares), only the page itself.
 */
export function EmbedShell() {
  return (
    <div className="fixed inset-0 flex min-w-0 flex-col">
      <main
        id="main"
        tabIndex={-1}
        className="relative min-h-0 flex-1 overflow-hidden outline-none"
      >
        <div
          data-frame
          data-scroll-root
          className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain bg-bg"
        >
          <ShellRoutes />
        </div>
      </main>
      <OpenInClientDialog />
      <SessionSwitcher />
      <Toaster />
    </div>
  );
}
