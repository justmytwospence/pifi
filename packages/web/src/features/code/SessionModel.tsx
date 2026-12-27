import { useState } from "react";
import { Meter, PaneSection } from "../../components/ui/PropertyGrid";
import { useCodeContext } from "./context";
import type { SessionContext } from "./hooks";
import { composerBlockReason, contextMeter, modelLabel, piControlsAvailable } from "./model";
import { ContextRing, EffortControl, ModelControl } from "./PiControls";

/** The session's model, effort and context, with the controls the message box has. */
export function SessionModel({ ctx }: { ctx: SessionContext }) {
  const { session } = ctx;
  const { mobile } = useCodeContext();
  const [picking, setPicking] = useState(false);
  const enabled = piControlsAvailable(
    ctx.host,
    composerBlockReason({ session, hostLink: ctx.link, hostName: ctx.hostName }),
  );
  const meter = contextMeter(session);
  return (
    <div className="flex min-w-0 flex-col [&>section:first-child]:pt-1">
      <PaneSection title="Model">
        {session.model && (
          <p className="pb-2 text-sm break-words">
            {modelLabel(session.model)}
            {session.thinking && <span className="text-muted"> · {session.thinking} effort</span>}
          </p>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <ModelControl
            session={session}
            enabled={enabled}
            mobile={mobile}
            open={picking}
            onOpenChange={setPicking}
          />
          <EffortControl session={session} enabled={enabled} mobile={mobile} />
        </div>
      </PaneSection>
      {meter && (
        <PaneSection title="Context">
          <Meter percent={meter.percent ?? 0} tone={meter.tone} label="Context used" />
          <div className="flex min-w-0 items-center gap-2 pt-1.5">
            <p className="min-w-0 flex-1 text-xs text-muted">{`${meter.label} · ${meter.detail}`}</p>
            <ContextRing session={session} enabled={enabled} mobile={mobile} />
          </div>
        </PaneSection>
      )}
    </div>
  );
}
