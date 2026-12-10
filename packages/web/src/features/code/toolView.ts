/**
 * What a tool call is: the one-line label of its transcript row and the detail shown when the
 * row is opened. The derivation lives in `@pifi/protocol` (`tool-view.ts`) so the host,
 * adapters and every client agree; a host or adapter view on the item is applied on top.
 */
import { applyToolView, describeTool, type ToolItemData, type ToolView } from "@pifi/protocol";

export {
  applyToolView,
  describeTool,
  editDiffFiles,
  relativePath,
  stringifyArgs,
  type ToolDetail,
  type ToolKind,
  type ToolView,
  toolLabel,
} from "@pifi/protocol";

const SESSION_TARGET_TOOLS = new Set(["pifi_send", "pifi_stop_session", "pifi_read_session"]);

/** Whether the tool's row names a session, so a caller only watches the sessions for those. */
export const namesSession = (name: string) => SESSION_TARGET_TOOLS.has(name);

/**
 * The PiFi session tools name their session by id; a person reads its title. Pure so the caller
 * decides where the sessions come from; an id that is not in `sessions` stays as written.
 */
export function withSessionTitle(
  view: ToolView,
  name: string,
  sessions: Record<string, { title: string }> | undefined,
): ToolView {
  if (!sessions || !SESSION_TARGET_TOOLS.has(name) || !view.target) return view;
  const title = sessions[view.target]?.title.trim();
  return title ? { ...view, target: title } : view;
}

/** The view of a transcript tool item: derived from its arguments, then what its host said. */
export function toolViewOf(
  data: Pick<ToolItemData, "name" | "args" | "view">,
  cwd: string | null,
  sessions?: Record<string, { title: string }>,
): ToolView {
  return withSessionTitle(applyToolView(describeTool(data, cwd), data.view), data.name, sessions);
}
