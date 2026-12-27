/** What Tools lists: a session's views and actions, grouped and searched (pure). */
import type { ActionEffects, Panel } from "@pifi/protocol";
import type { LucideIcon } from "lucide-react";
import type { Tone } from "../../components/ui/Badge";
import type { InspectorTab } from "./context";
import { TOOL_GROUPS, type ToolGroup } from "./inspectorTabs";
import type { CommandEntry } from "./model";

export interface ToolEntry {
  id: string;
  label: string;
  group: ToolGroup;
  icon: LucideIcon;
  /** What it says now, or what it does. */
  detail?: string;
  keywords?: string[];
  count?: number;
  countLabel?: string;
  tone?: Tone;
  /** Listed only once something is typed: there can be many. */
  searchOnly?: boolean;
  /** Why it cannot be used now. */
  disabled?: string;
  /** The view it opens; everything else is an action. */
  view?: InspectorTab;
  run: () => void;
}

const words = (query: string) => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** The entries every word of `query` is found in, by group; groups without any are left out. */
export function groupTools(
  entries: ToolEntry[],
  query: string,
): { group: ToolGroup; entries: ToolEntry[] }[] {
  const terms = words(query);
  const shown = entries.filter((e) => {
    if (terms.length === 0) return !e.searchOnly;
    const text = [e.label, e.detail, e.group, ...(e.keywords ?? [])].join(" ").toLowerCase();
    return terms.every((t) => text.includes(t));
  });
  return TOOL_GROUPS.map((group) => ({
    group,
    entries: shown.filter((e) => e.group === group),
  })).filter((g) => g.entries.length > 0);
}

export interface CommandTool {
  name: string;
  description: string | null;
  group: ToolGroup;
  /** Run it as it is, or put it in the message for its text and Send. */
  mode: "run" | "insert";
  searchOnly: boolean;
}

/**
 * Slash commands as tools. A command an extension registered runs when picked, unless it takes an
 * argument; prompts, skills and PiFi's own commands go into the message. Pi's terminal-only
 * commands are left out: nothing here could run them.
 */
export function commandTools(commands: CommandEntry[]): CommandTool[] {
  return commands.flatMap((c): CommandTool[] => {
    if (c.source === "terminal" || c.source === "adapter") return [];
    const extension = c.source === "extension";
    return [
      {
        name: c.name,
        description: c.description,
        group: c.source === "pifi" ? "Session" : "Extensions",
        mode: extension && !c.argumentHint ? "run" : "insert",
        searchOnly: !extension,
      },
    ];
  });
}

/** The one action a `composer.action` contribution offers, with what it asks of this client. */
export function panelAction(panel: Panel): {
  id: string;
  danger: boolean;
  disabled: boolean;
  effects: ActionEffects;
} | null {
  const a = panel.node?.t === "actions" ? panel.node.actions[0] : undefined;
  if (!a) return null;
  return {
    id: a.id,
    danger: a.tone === "danger",
    disabled: a.disabled === true,
    effects: {
      ...(a.insert !== undefined ? { insert: a.insert } : {}),
      ...(a.takeDraft !== undefined ? { takeDraft: a.takeDraft } : {}),
      ...(a.openPanel !== undefined ? { openPanel: a.openPanel } : {}),
    },
  };
}
