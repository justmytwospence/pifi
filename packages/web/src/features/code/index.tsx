import { useEffect } from "react";
import { Navigate, useLocation, useNavigationType, useParams, useSearchParams } from "react-router";
import { useBreakpoint } from "../../app/useBreakpoint";
import { usePrefs } from "../../prefs";
import { useViewingSession } from "../../presence";
import { useSession, useSyncStore } from "../../sync/store";
import { recordVisit } from "../keymap/navState";
import { AdapterCommandDialog } from "./AdapterCommandDialog";
import { CodeDesktop, CodeMobile } from "./CodeLayouts";
import type { InspectorTab } from "./context";
import { useSessionLookup } from "./hooks";
import { useImageRoute } from "./imageRoute";
import { isBuiltinInspectorTab } from "./inspectorTabs";
import { ImageLightbox } from "./TranscriptImages";
import { useAdapterCommands } from "./useAdapterCommands";

/**
 * Code view: `/code` and `/code/:sessionId` (`?interaction=<id>` scrolls to and
 * highlights that question). Desktop >= 1200 has three panes; compact
 * 768-1199 has navigator + conversation with the inspector in a drawer; mobile
 * shows one surface at a time.
 */
export default function CodeView() {
  const { sessionId: rawId } = useParams();
  const sessionId = rawId ?? null;
  const [params] = useSearchParams();
  const focusInteractionId = params.get("interaction");
  const tabParam = params.get("tab");
  const requestedTab: InspectorTab | null =
    tabParam && isBuiltinInspectorTab(tabParam) ? tabParam : null;
  // Each navigation (e.g. "Review changes" again) re-applies the requested tab.
  const { key: requestKey, state } = useLocation();
  const bp = useBreakpoint();
  const hydrated = useSyncStore((s) => s.hydrated);
  const session = useSession(sessionId);
  const lookup = useSessionLookup(sessionId, session, hydrated);
  const lastSessionId = usePrefs((s) => s.lastSessionId);
  const lastSession = useSession(lastSessionId);
  const setPref = usePrefs((s) => s.set);

  const imageRoute = useImageRoute();
  useViewingSession(session ? session.id : null);
  const adapterCommands = useAdapterCommands(session?.id ?? null);

  useEffect(() => {
    if (!session || session.role === "overseer") return;
    if (session.id !== usePrefs.getState().lastSessionId) setPref("lastSessionId", session.id);
  }, [session, setPref]);

  // What the keyboard's next-attention and back/forward cycle through.
  const shownId = session?.id;
  const navigationType = useNavigationType();
  useEffect(() => {
    if (shownId) recordVisit(shownId, navigationType, requestKey);
  }, [shownId, navigationType, requestKey]);

  // Desktop and compact reopen the last session; mobile keeps the list at /code.
  if (!sessionId && bp !== "mobile" && hydrated && lastSession && lastSession.archivedAt === null) {
    // A palette/shortcut launcher request must survive reopening the last session.
    const launcherState =
      state && typeof state === "object" && "newSession" in state ? state : null;
    return (
      <Navigate to={`/code/${encodeURIComponent(lastSession.id)}`} replace state={launcherState} />
    );
  }

  const props = {
    session,
    sessionId,
    hydrated: hydrated && lookup.state !== "loading",
    loadError: lookup.state === "error" ? lookup.error : null,
    focusInteractionId,
    tabRequest: requestedTab ? { tab: requestedTab, key: requestKey } : null,
  };
  return (
    <>
      {bp === "mobile" ? (
        <CodeMobile {...props} />
      ) : (
        <CodeDesktop {...props} compact={bp === "compact"} />
      )}
      {session && (
        <ImageLightbox
          sessionId={session.id}
          media={imageRoute.image}
          onClose={imageRoute.closeImage}
        />
      )}
      <AdapterCommandDialog
        activeSessionId={session?.id ?? null}
        request={adapterCommands.preview && { panel: adapterCommands.preview, source: "palette" }}
        onClose={() => adapterCommands.setPreview(null)}
      />
    </>
  );
}
