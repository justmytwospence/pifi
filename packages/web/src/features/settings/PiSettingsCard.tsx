import type { Checkout, Host, Project } from "@pifi/protocol";
import { Copy } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Field } from "../../components/ui/Field";
import { ConfirmDialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { toast } from "../../components/ui/Toast";
import { apiPost } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import {
  copySources,
  copyTargets,
  formatBytes,
  type PiSettingsDiff,
  type PiSettingsRow,
  piSettingsDiff,
} from "./piSettings";

const short = (sha: string | null) => (sha ? sha.slice(0, 7) : "not hashed");

/**
 * Settings › Projects › project: each host's per-project Pi plugin settings, compared file by
 * file. Hosts own these files; this card shows where they differ and copies one only when asked.
 */
export function PiSettingsCard({
  project,
  hostsById,
}: {
  project: Project;
  hostsById: Record<string, Host>;
}) {
  const checkoutsById = useSyncStore((s) => s.checkouts);
  const checkouts = useMemo(
    () =>
      Object.values(checkoutsById)
        .filter((c: Checkout) => c.projectId === project.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [checkoutsById, project.id],
  );
  const diff = useMemo(() => piSettingsDiff(checkouts, hostsById), [checkouts, hostsById]);
  const [copying, setCopying] = useState<PiSettingsRow | null>(null);
  if (checkouts.length === 0) return null;
  const differing = diff.rows.filter((r) => !r.same).length;
  const hostCount = new Set(diff.columns.map((c) => c.checkout.hostId)).size;

  return (
    <Card
      title="Pi project settings"
      testId="pi-settings"
      description="Each host keeps its own per-project Pi plugin settings (tool-gate grants, plugin options). PiFi compares them by name, size and hash, and copies a file between hosts only when you ask."
    >
      {diff.columns.length === 0 ? (
        <p className="text-sm text-muted">No host has reported these settings yet.</p>
      ) : (
        <div className="flex min-w-0 flex-col gap-3">
          <p className="text-sm">
            {diff.rows.length === 0
              ? "No settings files on any reporting host."
              : hostCount < 2
                ? `${diff.rows.length} file${diff.rows.length === 1 ? "" : "s"} on one host.`
                : differing === 0
                  ? "Every host has the same files."
                  : `${differing} of ${diff.rows.length} file${diff.rows.length === 1 ? "" : "s"} differ between hosts.`}
          </p>
          <ul className="flex min-w-0 flex-col gap-1 text-xs text-muted">
            {diff.columns.map((col) => (
              <li key={col.checkout.id} className="break-all">
                <span className="font-medium text-text">{col.hostName}</span>{" "}
                <span className="font-mono">{col.dir}</span>
              </li>
            ))}
          </ul>
          {diff.rows.length > 0 && (
            <ul className="flex min-w-0 flex-col divide-y divide-border">
              {diff.rows.map((row) => (
                <SettingsRow
                  key={row.name}
                  row={row}
                  diff={diff}
                  canCopy={hostCount > 1 && !row.same && copySources(row).length > 0}
                  onCopy={() => setCopying(row)}
                />
              ))}
            </ul>
          )}
          {diff.truncated && (
            <p className="text-xs text-muted">Some hosts have more files than are listed.</p>
          )}
        </div>
      )}
      {diff.unreported.length > 0 && (
        <p className="mt-3 text-xs text-muted">
          Not reported: {diff.unreported.map((u) => u.hostName).join(", ")} (offline since the
          checkout was added, or running an older PiFi).
        </p>
      )}
      {copying && (
        <CopyDialog
          key={copying.name}
          project={project}
          diff={diff}
          row={copying}
          onClose={() => setCopying(null)}
        />
      )}
    </Card>
  );
}

function SettingsRow({
  row,
  diff,
  canCopy,
  onCopy,
}: {
  row: PiSettingsRow;
  diff: PiSettingsDiff;
  canCopy: boolean;
  onCopy: () => void;
}) {
  return (
    <li className="min-w-0 py-2 text-sm" data-testid={`pi-setting-${row.name}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-all font-mono font-medium">{row.name}</span>
        <Badge tone={row.same ? "success" : "warning"}>{row.same ? "Same" : "Differs"}</Badge>
        {canCopy && (
          <Button size="sm" className="ml-auto" icon={<Copy className="size-4" />} onClick={onCopy}>
            Copy…
          </Button>
        )}
      </div>
      {!row.same && (
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 text-xs">
          {diff.columns.map((col, i) => {
            const cell = row.cells[i];
            return (
              <div key={col.checkout.id} className="contents">
                <dt className="text-muted">{col.hostName}</dt>
                <dd className="font-mono">
                  {cell ? `${formatBytes(cell.size)} · ${short(cell.sha256)}` : "missing"}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </li>
  );
}

function CopyDialog({
  project,
  diff,
  row,
  onClose,
}: {
  project: Project;
  diff: PiSettingsDiff;
  row: PiSettingsRow;
  onClose: () => void;
}) {
  const ids = useId();
  const sources = copySources(row);
  const [from, setFrom] = useState(
    () => sources.find((i) => copyTargets(diff, row, i).length > 0) ?? sources[0]!,
  );
  const targets = copyTargets(diff, row, from);
  const [toChoice, setTo] = useState<number | null>(null);
  const to = toChoice !== null && targets.includes(toChoice) ? toChoice : targets[0];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const source = diff.columns[from]!;
  const target = to === undefined ? undefined : diff.columns[to];
  const replaced = to === undefined ? null : row.cells[to];
  const offline = [source, target].filter((c) => c && !c.connected).map((c) => c!.hostName);

  const confirm = async () => {
    if (!target || to === undefined) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost(`/api/projects/${encodeURIComponent(project.id)}/pi-settings/copy`, {
        file: row.name,
        fromCheckoutId: source.checkout.id,
        toCheckoutId: target.checkout.id,
        sourceSha256: row.cells[from]!.sha256,
        targetSha256: replaced?.sha256 ?? null,
      });
      toast.success(`Copied ${row.name} to ${target.hostName}`);
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={`Copy ${row.name}`}
      description="Replace one host's copy of this file with another host's."
      confirmLabel={target ? `${replaced ? "Replace" : "Create"} on ${target.hostName}` : "Copy"}
      confirmIcon={<Copy className="size-4" />}
      onConfirm={confirm}
      busy={busy}
      error={error}
      confirmDisabled={!target || offline.length > 0}
      disabledReason={
        !target
          ? "No other host can take this version."
          : offline.length > 0
            ? `${offline.join(" and ")} must be connected.`
            : undefined
      }
    >
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Field id={`${ids}-from`} label="From">
          <Select
            id={`${ids}-from`}
            value={String(from)}
            disabled={busy}
            onChange={(e) => setFrom(Number(e.target.value))}
          >
            {sources.map((i) => (
              <option key={i} value={i}>
                {diff.columns[i]!.hostName} ({short(row.cells[i]!.sha256)})
              </option>
            ))}
          </Select>
        </Field>
        <Field id={`${ids}-to`} label="To">
          <Select
            id={`${ids}-to`}
            value={to === undefined ? "" : String(to)}
            disabled={busy || targets.length === 0}
            onChange={(e) => setTo(Number(e.target.value))}
          >
            {targets.length === 0 && <option value="">No other host</option>}
            {targets.map((i) => (
              <option key={i} value={i}>
                {diff.columns[i]!.hostName}
                {row.cells[i] ? ` (${short(row.cells[i]!.sha256)})` : " (missing)"}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <p className="text-sm">
        These files can hold permission grants and facts about one machine (mounted volumes, local
        models). Copying replaces {target?.hostName ?? "the other host"}'s{" "}
        {replaced ? `version (${formatBytes(replaced.size)})` : "missing file"} with{" "}
        {source.hostName}'s ({formatBytes(row.cells[from]!.size)}) as a whole; it is refused if
        either changed since this comparison. The replaced file is kept in the host agent's
        project-settings-backup folder.
      </p>
    </ConfirmDialog>
  );
}
