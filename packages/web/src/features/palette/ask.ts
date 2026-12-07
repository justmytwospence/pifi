import type { Project, Session, Task, Workspace } from "@pifi/protocol";
import { Compass } from "lucide-react";
import { ASK_LABEL } from "../../app/ask";
import type { PaletteItem } from "./registry";

/** What the current page is about, so a question to the Desk can carry it. */
export interface AskContext {
  label: string;
  href: string;
}

/** A question typed into the palette after `?`, or null when the query is not one. */
export function askQuestion(query: string): string | null {
  const m = /^\s*\?\s*([\s\S]*)$/.exec(query);
  return m ? m[1]!.trim() : null;
}

export function askContext(
  pathname: string,
  data: {
    sessions: Record<string, Session>;
    tasks: Record<string, Task>;
    workspaces: Record<string, Workspace>;
    projects: Record<string, Project>;
  },
): AskContext | null {
  const session = /^\/code\/([^/?#]+)/.exec(pathname);
  if (session) {
    const s = data.sessions[decodeURIComponent(session[1]!)];
    if (!s || s.role === "overseer") return null;
    const project = s.projectId ? data.projects[s.projectId]?.name : undefined;
    const branch = s.workspaceId ? data.workspaces[s.workspaceId]?.branch : undefined;
    return {
      label: [project, branch ?? s.title].filter(Boolean).join(" / "),
      href: `/code/${encodeURIComponent(s.id)}`,
    };
  }
  const task = /^\/tasks\/([^/?#]+)/.exec(pathname);
  if (task) {
    const t = data.tasks[decodeURIComponent(task[1]!)];
    return t ? { label: `task ${t.title}`, href: `/tasks/${encodeURIComponent(t.id)}` } : null;
  }
  return null;
}

/** The message the Desk receives: the question, after a link to what it is about. */
export function deskPrompt(question: string, context: AskContext | null): string {
  // Brackets in a label (a branch or title) would break the link.
  const label = context?.label.replace(/[[\]()]/g, "");
  return context ? `About [${label}](${context.href}): ${question}` : question;
}

/** The palette rows for a question: with the page's context, and without it. */
export function askItems(
  question: string,
  context: AskContext | null,
  send: (text: string, question: string, context: string | null) => void,
  suggestions: string[] = [],
): PaletteItem[] {
  if (!question && suggestions.length > 0) {
    return suggestions.map((s, i) => ({
      id: `ask:suggest:${i}`,
      title: s,
      ...(context ? { subtitle: `about: ${context.label}` } : {}),
      group: "Actions",
      icon: Compass,
      keepOpen: true,
      run: () => send(deskPrompt(s, context), s, context?.label ?? null),
    }));
  }
  if (!question) {
    return [
      {
        id: "ask:hint",
        title: `${ASK_LABEL}: type your question after ?`,
        group: "Actions",
        icon: Compass,
        keepOpen: true,
        run: () => {},
      },
    ];
  }
  const items: PaletteItem[] = [];
  if (context) {
    items.push({
      id: "ask:context",
      title: ASK_LABEL,
      subtitle: `about: ${context.label}`,
      group: "Actions",
      icon: Compass,
      keepOpen: true,
      run: () => send(deskPrompt(question, context), question, context.label),
    });
  }
  items.push({
    id: "ask:plain",
    title: context ? `${ASK_LABEL} without context` : ASK_LABEL,
    group: "Actions",
    icon: Compass,
    keepOpen: true,
    run: () => send(question, question, null),
  });
  return items;
}

/** The row offering to ask Ask PiFi a search that is not a `?` question. */
export function askFallbackItem(
  query: string,
  context: AskContext | null,
  send: (text: string, question: string, context: string | null) => void,
): PaletteItem {
  const q = query.trim();
  return {
    id: "ask:fallback",
    title: `${ASK_LABEL}: ${q}`,
    ...(context ? { subtitle: `about: ${context.label}` } : {}),
    group: "Actions",
    icon: Compass,
    keepOpen: true,
    run: () => send(deskPrompt(q, context), q, context?.label ?? null),
  };
}
