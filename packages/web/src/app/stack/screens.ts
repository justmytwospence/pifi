import { DESTINATIONS, type NavId, type NavLayout } from "../navigation";

/** One screen of a navigation stack: its identity and the path that shows it. */
export interface ScreenRef {
  key: string;
  path: string;
}

/**
 * The stack a path belongs to, from its tab's root to the path itself. The phone's stack
 * navigator and the native app both use it: the first ref is the tab (a destination in the bar,
 * or More for the rest), each later ref is a screen pushed on it.
 */
export function screenChain(pathname: string, nav: Pick<NavLayout, "bar">): ScreenRef[] {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const inBar = new Set(nav.bar.map((d) => d.id));
  const root = (id: NavId, actual?: string): ScreenRef[] => {
    const ref = { key: id, path: actual ?? DESTINATIONS[id].to };
    return inBar.has(id) ? [ref] : [{ key: "more", path: "/more" }, ref];
  };
  const seg = path.split("/").slice(1).map(decodeURIComponent);
  const [a, b, c] = seg;
  switch (a) {
    case "more":
      if (seg.length === 1) return [{ key: "more", path: "/more" }];
      break;
    case "code":
      if (seg.length === 1) return root("code");
      if (seg.length === 2) return [...root("code"), { key: `session:${b}`, path }];
      // Another runtime's session (`/code/external/<host>/<source>/<id>`), under Sessions.
      if (seg.length === 5 && b === "external")
        return [...root("code"), { key: `external:${seg.slice(2).join("/")}`, path }];
      break;
    case "projects": {
      if (seg.length === 1) return root("projects");
      const project = {
        key: `project:${b}`,
        path: `/projects/${encodeURIComponent(b ?? "")}`,
      };
      if (seg.length === 2) return [...root("projects"), { ...project, path }];
      if (seg.length === 4 && c === "worktrees")
        return [...root("projects"), project, { key: `worktree:${seg[3]}`, path }];
      break;
    }
    case "board":
      if (seg.length === 1) return root("board");
      break;
    case "tasks":
      if (seg.length === 1) return root("tasks");
      if (seg.length === 2) return [...root("tasks"), { key: `task:${b}`, path }];
      break;
    case "attention":
    case "ask":
    case "queue":
      if (seg.length === 1) return root(a);
      break;
    case "automations":
      if (seg.length === 1 || (seg.length === 2 && (b === "activity" || b === "batches")))
        return root("automations", path);
      if (seg.length === 3 && b === "batches")
        return [...root("automations", "/automations/batches"), { key: `batch:${c}`, path }];
      if (seg.length === 2) return [...root("automations"), { key: `automation:${b}`, path }];
      break;
    case "time":
      return root("time", path);
    case "settings":
      if (seg.length === 1) return root("settings");
      if (b === "hosts" && seg.length >= 3)
        return [
          ...root("settings"),
          { key: "settings:hosts", path: "/settings/hosts" },
          { key: `settings:hosts/${seg.slice(2).join("/")}`, path },
        ];
      if (b === "projects" && seg.length >= 3)
        return [
          ...root("settings"),
          { key: "settings:projects", path: "/settings/projects" },
          { key: `settings:projects/${seg.slice(2).join("/")}`, path },
        ];
      if (seg.length === 2) return [...root("settings"), { key: `settings:${b}`, path }];
      break;
  }
  return [{ key: path, path }];
}
