import { CircleDashed, CirclePlay, Columns3, Eye, GitMerge } from "lucide-react";
import type { StatusInfo } from "../../components/ui/StatusChip";
import type { BoardColumn } from "./model";

/** The status a Board column's heading draws; the label is always the column's own. */
export function columnStatus(column: Pick<BoardColumn, "id" | "label">): StatusInfo {
  const label = column.label;
  switch (column.id) {
    case "not_started":
      return { label, icon: CircleDashed, tone: "neutral", glyph: "none" };
    case "working":
      return { label, icon: CirclePlay, tone: "info", glyph: "running" };
    case "in_review":
      return { label, icon: Eye, tone: "success", glyph: "review" };
    case "merged":
      return { label, icon: GitMerge, tone: "accent" };
    default:
      return { label, icon: Columns3, tone: "neutral" };
  }
}
