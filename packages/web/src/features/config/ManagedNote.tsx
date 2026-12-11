import type { ConfigKind } from "@pifi/protocol";
import { Lock } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/Button";
import { copyText } from "../../components/ui/Copy";
import { toast } from "../../components/ui/Toast";
import { apiText, errorMessage } from "../../sync/api";

/** A muted note that a thing is set in pifi.yaml, with a button to copy its declaration. */
export function ManagedNote({
  reason,
  kind,
  id,
}: {
  reason: string;
  kind: ConfigKind;
  id: string;
}) {
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    setBusy(true);
    try {
      const yaml = await apiText("/api/config/export", { kind, id });
      await copyText(yaml, "YAML copied");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      data-testid="managed-note"
      className="flex flex-wrap items-center gap-2 text-xs text-muted"
    >
      <Lock aria-hidden className="size-3.5 shrink-0" />
      <span>{reason}</span>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void copy()}>
        Copy as YAML
      </Button>
    </div>
  );
}
