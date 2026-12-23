import { ChevronLeft, ChevronRight } from "lucide-react";
import { IconButton } from "../../components/ui/IconButton";

export interface WorkspaceHistoryProps {
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
}

/** Back and forward through what this session's workspace showed: tabs, files, diffs and steps. */
export function WorkspaceHistory({
  canBack,
  canForward,
  onBack,
  onForward,
}: WorkspaceHistoryProps) {
  return (
    <div className="flex shrink-0 items-center">
      <IconButton
        label="Back in workspace"
        icon={<ChevronLeft className="size-4" />}
        disabled={!canBack}
        onClick={onBack}
      />
      <IconButton
        label="Forward in workspace"
        icon={<ChevronRight className="size-4" />}
        disabled={!canForward}
        onClick={onForward}
      />
    </div>
  );
}
