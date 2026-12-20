import { ChevronRight, File, FileCode, FileImage, FileJson, FileText } from "lucide-react";
import { cn } from "../../lib/cn";
import { langFor } from "../../lib/highlight";
import { STATUS_LABEL } from "./Changes";

export type ChangeStatus = keyof typeof STATUS_LABEL;

export const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
};

export const CHANGE_BADGE: Record<ChangeStatus, { letter: string; tone: string }> = {
  added: { letter: "A", tone: "text-success" },
  untracked: { letter: "U", tone: "text-success" },
  modified: { letter: "M", tone: "text-warning" },
  renamed: { letter: "R", tone: "text-warning" },
  deleted: { letter: "D", tone: "text-danger" },
  binary: { letter: "B", tone: "text-muted" },
};

export function parentDir(path: string): string {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

export function ancestors(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

export function extOf(path: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(path);
  return (m?.[1] ?? "").toLowerCase();
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function iconFor(name: string) {
  const ext = extOf(name);
  if (ext === "json" || ext === "jsonc") return FileJson;
  if (["md", "mdx", "markdown", "txt"].includes(ext)) return FileText;
  if (ext in IMAGE_MIME) return FileImage;
  if (langFor(name)) return FileCode;
  return File;
}

export function StatusBadge({ status }: { status: ChangeStatus | undefined }) {
  if (!status) return null;
  const b = CHANGE_BADGE[status];
  return (
    <span
      title={STATUS_LABEL[status]}
      className={cn("shrink-0 font-mono text-caption font-semibold", b.tone)}
    >
      {b.letter}
    </span>
  );
}

/** A file's folder as links back into the tree. */
export function Breadcrumbs({
  dir,
  root,
  onReveal,
}: {
  dir: string;
  root: string;
  onReveal: (dir: string) => void;
}) {
  const parts = dir ? dir.split("/") : [];
  return (
    <nav aria-label="Folder" className="flex min-w-0 flex-wrap items-center font-mono text-xs">
      <button
        type="button"
        className="rounded px-0.5 text-muted hover:text-text hover:underline"
        onClick={() => onReveal("")}
      >
        {root}
      </button>
      {parts.map((part, i) => {
        const to = parts.slice(0, i + 1).join("/");
        return (
          <span key={to} className="flex items-center">
            <ChevronRight aria-hidden className="size-3 text-subtle" />
            <button
              type="button"
              className="rounded px-0.5 text-muted hover:text-text hover:underline"
              onClick={() => onReveal(to)}
            >
              {part}
            </button>
          </span>
        );
      })}
    </nav>
  );
}
