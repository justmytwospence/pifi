import type { CommandView } from "@pifi/protocol";
import { useState } from "react";
import { UINodeRenderer } from "../../components/intent/UINodeRenderer";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog, Drawer, Sheet } from "../../components/ui/Overlay";
import { STALE_ADAPTER_VIEW } from "./AdapterPanel";

export interface CommandViewDrawerProps {
  view: CommandView | null;
  open: boolean;
  busy: boolean;
  /** The extensions were reloaded since this view was made: its actions no longer apply. */
  stale?: boolean;
  mobile: boolean;
  onClose: () => void;
  onRun: (command: string) => void;
}

/**
 * A plugin command's web view, with its follow-up commands as buttons. A destructive one is
 * acknowledged once before it runs.
 */
export function CommandViewDrawer({
  view,
  open,
  busy,
  stale,
  mobile,
  onClose,
  onRun,
}: CommandViewDrawerProps) {
  const [confirming, setConfirming] = useState<{
    view: CommandView;
    action: CommandView["actions"][number];
  } | null>(null);
  if (!view) return null;
  // The question goes with the view it was asked about.
  const asked = confirming?.view === view && !stale ? confirming.action : null;
  const footer = stale ? (
    <p className="text-sm text-muted">{STALE_ADAPTER_VIEW}</p>
  ) : view.actions.length > 0 ? (
    <div className="flex flex-wrap gap-2">
      {view.actions.map((a) => (
        <Button
          key={a.command}
          size="sm"
          variant={a.tone === "primary" ? "primary" : a.tone === "danger" ? "danger" : "secondary"}
          disabled={busy}
          onClick={() => {
            if (a.tone === "danger") setConfirming({ view, action: a });
            else onRun(a.command);
          }}
        >
          {a.label}
        </Button>
      ))}
    </div>
  ) : undefined;
  const body = <UINodeRenderer node={view.body} />;
  return (
    <>
      {mobile ? (
        <Sheet open={open} onClose={onClose} title={view.title} footer={footer}>
          {body}
        </Sheet>
      ) : (
        <Drawer open={open} onClose={onClose} title={view.title} footer={footer} width={720}>
          {body}
        </Drawer>
      )}
      <ConfirmDialog
        open={open && !!asked}
        onClose={() => setConfirming(null)}
        title={`${asked?.label}?`}
        description={asked?.command}
        confirmLabel={asked?.label ?? "Confirm"}
        onConfirm={() => {
          setConfirming(null);
          if (asked && !busy) onRun(asked.command);
        }}
      />
    </>
  );
}
