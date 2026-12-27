import { useEffect } from "react";
import { useLocation, useNavigationType, useParams, useSearchParams } from "react-router";
import { useFrame } from "../../app/stack/StackHost";
import { usePrefs } from "../../prefs";
import { useViewingSession } from "../../presence";
import { useSession, useSyncStore } from "../../sync/store";
import { recordVisit } from "../keymap/navState";
import { AdapterCommandDialog } from "./AdapterCommandDialog";
import { CodeLayout } from "./CodeLayouts";
import type { InspectorTab } from "./context";
import { useSessionLookup } from "./hooks";
import { useImageRoute } from "./imageRoute";
import { isBuiltinInspectorTab } from "./inspectorTabs";
import { navigationKey } from "./sessionLayout";
import { ImageLightbox } from "./TranscriptImages";
import { useAdapterCommands } from "./useAdapterCommands";

/**
 * Sessions: `/code` and `/code/:sessionId`. `?interaction=<id>` opens that exact request and
 * `?tab=<view>` one of the session's views, each once per navigation. `/code` alone is the list:
 * no session is opened, and so none marked read, without being picked.
 */
export default function CodeView() {
  const { sessionId: rawId } = useParams();
  const sessionId = rawId ?? null;
  const [params] = useSearchParams();
  const tabParam = params.get("tab");
  const requestedTab: InspectorTab | null =
    tabParam && isBuiltinInspectorTab(tabParam) ? tabParam : null;
  const location = useLocation();
  const { top } = useFrame();
  const hydrated = useSyncStore((s) => s.hydrated);
  const session = useSession(sessionId);
  const lookup = useSessionLookup(sessionId, session, hydrated);
  const setPref = usePrefs((s) => s.set);

  const imageRoute = useImageRoute();
  // Only the conversation in front counts as seen, not one a phone keeps under another screen.
  useViewingSession(session && top ? session.id : null);
  const adapterCommands = useAdapterCommands(session?.id ?? null);

  useEffect(() => {
    if (!session || session.role === "overseer") return;
    if (session.id !== usePrefs.getState().lastSessionId) setPref("lastSessionId", session.id);
  }, [session, setPref]);

  // What the keyboard's next-attention and back/forward cycle through.
  const shownId = session?.id;
  const navigationType = useNavigationType();
  useEffect(() => {
    if (shownId) recordVisit(shownId, navigationType, location.key);
  }, [shownId, navigationType, location.key]);

  return (
    <>
      <CodeLayout
        session={session}
        sessionId={sessionId}
        hydrated={hydrated && lookup.state !== "loading"}
        loadError={lookup.state === "error" ? lookup.error : null}
        focusInteractionId={params.get("interaction")}
        // Each navigation (e.g. "Review changes" again) asks for its tab again.
        tabRequest={
          sessionId && requestedTab
            ? { tab: requestedTab, key: navigationKey(sessionId, location) }
            : null
        }
      />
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
