import {
  type Checkout,
  type Host,
  PROJECT_SETTINGS_COPY_MAX_BYTES,
  type ProjectSettingsFile,
} from "@pifi/protocol";

/** One reported checkout: a column of the comparison. */
export interface PiSettingsColumn {
  checkout: Checkout;
  hostName: string;
  connected: boolean;
  dir: string;
}

export interface PiSettingsRow {
  name: string;
  /** Per column: the file, or null when that host has none. */
  cells: (ProjectSettingsFile | null)[];
  /** Every reported host has the file with the same hash. */
  same: boolean;
}

export interface PiSettingsDiff {
  columns: PiSettingsColumn[];
  rows: PiSettingsRow[];
  /** Checkouts whose host has not reported (offline since, or an older PiFi). */
  unreported: { checkout: Checkout; hostName: string }[];
  truncated: boolean;
}

const hostName = (hostsById: Record<string, Host>, id: string) =>
  hostsById[id]?.name ?? "Unknown host";

/**
 * Compare the per-project Pi settings each host reported for a project's checkouts, file by file.
 * The files are opaque: only names, sizes and hashes are compared.
 */
export function piSettingsDiff(
  checkouts: Checkout[],
  hostsById: Record<string, Host>,
): PiSettingsDiff {
  const columns: PiSettingsColumn[] = [];
  const unreported: PiSettingsDiff["unreported"] = [];
  let truncated = false;
  for (const c of checkouts) {
    if (!c.piSettings) {
      unreported.push({ checkout: c, hostName: hostName(hostsById, c.hostId) });
      continue;
    }
    truncated ||= c.piSettings.truncated === true;
    columns.push({
      checkout: c,
      hostName: hostName(hostsById, c.hostId),
      connected: hostsById[c.hostId]?.connectivity === "connected",
      dir: c.piSettings.dir,
    });
  }
  const names = new Set<string>();
  for (const col of columns) for (const f of col.checkout.piSettings!.files) names.add(f.name);
  const rows = [...names].map((name): PiSettingsRow => {
    const cells = columns.map(
      (col) => col.checkout.piSettings!.files.find((f) => f.name === name) ?? null,
    );
    const first = cells[0];
    const same =
      !!first?.sha256 && cells.every((cell) => cell !== null && cell.sha256 === first.sha256);
    return { name, cells, same };
  });
  rows.sort((a, b) => Number(a.same) - Number(b.same) || a.name.localeCompare(b.name));
  return { columns, rows, unreported, truncated };
}

/** Columns that can be copied from: they have the file, hashed and small enough. */
export function copySources(row: PiSettingsRow): number[] {
  return row.cells.flatMap((cell, i) =>
    cell?.sha256 && cell.size <= PROJECT_SETTINGS_COPY_MAX_BYTES ? [i] : [],
  );
}

/** Columns a copy from `from` could replace: another host, and a different (or no) file. */
export function copyTargets(diff: PiSettingsDiff, row: PiSettingsRow, from: number): number[] {
  const source = row.cells[from];
  const host = diff.columns[from]?.checkout.hostId;
  return diff.columns.flatMap((col, i) => {
    if (i === from || col.checkout.hostId === host) return [];
    const cell = row.cells[i];
    // A file too large to hash cannot be replaced safely: its current version is unknown.
    if (cell && (!cell.sha256 || cell.sha256 === source?.sha256)) return [];
    return [i];
  });
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
