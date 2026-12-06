import type { ActionEffects, Panel } from "@pifi/protocol";
import { CustomFrame } from "../../components/intent/CustomFrame";
import { UINodeRenderer } from "../../components/intent/UINodeRenderer";
import { UnsupportedCapability } from "../../components/ui/states";
import { useAdapterActionRunner } from "./adapterActions";
import { codeApi } from "./api";
import { useCodeContext } from "./context";
import type { SessionContext } from "./hooks";

/** Missing generations are legacy hosts, not generation zero. */
export function isAdapterViewStale(rendered?: string, current?: string): boolean {
  return rendered !== undefined && current !== undefined && rendered !== current;
}

export const STALE_ADAPTER_VIEW = "This extension view changed. Reopen it before trying again.";

/** Portable panels may render anywhere; sandboxed frames are restricted to the inspector. */
export function AdapterPanel({
  ctx,
  panel,
  allowFrame = false,
  bare = false,
  hideTitle = false,
  onEffect,
}: {
  ctx: SessionContext;
  panel: Panel;
  allowFrame?: boolean;
  /** Render flat without an outer card border/padding (for popovers and sheets). */
  bare?: boolean;
  /** Omit the panel header when the enclosing sheet already renders the title. */
  hideTitle?: boolean;
  /** An action that asked something of this client (insert, take the draft, open a panel) succeeded. */
  onEffect?: () => void;
}) {
  const { mobile, openFile } = useCodeContext();
  const runner = useAdapterActionRunner(ctx);
  const { busy, error } = runner;
  const stale = isAdapterViewStale(panel.adapterGeneration, ctx.session.adapterGeneration);
  const disabled =
    stale || ctx.session.readOnly || ctx.session.archivedAt !== null || ctx.link !== "connected";
  const action = async (id: string, payload?: unknown, effects?: ActionEffects) => {
    if (busy || disabled) return;
    const done = await runner.run(panel, id, effects, payload);
    if (done && effects && onEffect) onEffect();
  };
  const available = ctx.adapters.some(
    (adapter) =>
      adapter.id === panel.adapterId && adapter.status === "active" && adapter.webRenderer,
  );
  const frame = allowFrame && panel.webRenderer && !mobile && !!ctx.host && available && !disabled;
  return (
    <article
      className={
        bare
          ? "flex min-w-0 flex-col gap-3"
          : "flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-surface p-3"
      }
    >
      {!hideTitle && (
        <header className="flex min-w-0 items-baseline gap-2">
          <h4 className="min-w-0 flex-1 truncate text-sm font-medium" title={panel.title}>
            {panel.title}
          </h4>
          {!bare && (
            <span className="shrink-0 font-mono text-xs text-subtle">{panel.adapterId}</span>
          )}
        </header>
      )}
      {frame ? (
        <CustomFrame
          hostId={ctx.session.hostId}
          adapterId={panel.adapterId}
          node={panel.node}
          state={panel.state}
          title={panel.title}
          onAction={(id, payload) => void action(id, payload)}
        />
      ) : panel.node ? (
        <>
          {allowFrame && panel.webRenderer && mobile && (
            <p className="text-xs text-muted">
              Showing the portable version; this panel&apos;s custom renderer is desktop-only.
            </p>
          )}
          <UINodeRenderer
            node={panel.node}
            onOpenFile={openFile}
            busy={busy}
            disabled={disabled}
            onAction={(id, effects) => void action(id, undefined, effects)}
            readLog={(path) => codeApi.adapterLog(ctx.session.id, panel.adapterId, path)}
            onRespond={
              panel.contribution
                ? (response) => {
                    if (response.kind === "cancel") return;
                    if (response.kind === "action") {
                      void action(response.actionId);
                      return;
                    }
                    if (panel.contribution?.actionId)
                      void action(panel.contribution.actionId, response);
                  }
                : undefined
            }
          />
        </>
      ) : (
        // Already inside the panel's own card: said plainly, without a second box.
        <UnsupportedCapability
          flat
          capability="This panel"
          reason={
            mobile ? "Its custom renderer is desktop-only." : "Its custom renderer is unavailable."
          }
          fallback={
            <p className="text-sm">
              {panel.mobileFallback ?? "The adapter provides no portable fallback."}
            </p>
          }
        />
      )}
      {stale && <p className="text-sm text-muted">{STALE_ADAPTER_VIEW}</p>}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </article>
  );
}
