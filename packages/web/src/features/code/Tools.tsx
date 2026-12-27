import { type CommandView, isLiveRuntime, type Panel } from "@pifi/protocol";
import {
  ChevronRight,
  Files,
  Info,
  ListTree,
  Puzzle,
  SquareChevronRight,
  SquarePlay,
  SquareTerminal,
} from "lucide-react";
import { useEffect, useState } from "react";
import { CountBadge } from "../../components/ui/Badge";
import { ConfirmDialog } from "../../components/ui/Overlay";
import { Spinner } from "../../components/ui/Spinner";
import { EmptyState } from "../../components/ui/states";
import { TextInput } from "../../components/ui/TextArea";
import { toast } from "../../components/ui/Toast";
import { readDraft, replaceDraft } from "../../drafts";
import { errorMessage } from "../../sync/api";
import { useContributions } from "../../sync/store";
import { AdapterCommandDialog, type AdapterCommandRequest } from "./AdapterCommandDialog";
import { isAdapterViewStale } from "./AdapterPanel";
import { useAdapterActionRunner } from "./adapterActions";
import { codeApi } from "./api";
import { CommandViewDrawer } from "./CommandViewDrawer";
import { useCodeContext } from "./context";
import { useDocuments, useSessionDocuments } from "./documents";
import type { SessionContext } from "./hooks";
import type { InspectorTabInfo } from "./inspectorTabs";
import { CLIENT_COMMANDS, composerBlockReason, mergeCommands, piControlsAvailable } from "./model";
import { openQuickActions } from "./QuickActions";
import type { SessionActions } from "./SessionActions";
import { commandTools, groupTools, panelAction, type ToolEntry } from "./toolEntries";
import { useSessionCommands } from "./useSessionCommands";
import { useKeptState } from "./viewState";

/** What Tools can do besides opening a view of its own. */
export interface ToolCommands {
  /** Switch between the conversation and the terminal; null without one. */
  terminal: { shown: boolean; toggle: () => void } | null;
  /** Open the conversation tree; null when Pi keeps none. */
  tree: (() => void) | null;
  /** Back to the conversation, with the message box focused. */
  compose: () => void;
}

/**
 * Everything this session offers, in one searchable list: its views, what its extensions
 * registered and the session's own actions. An entry is here only while something backs it.
 */
export function ToolsView({
  ctx,
  actions,
  tabs,
  visible,
  commands: does,
}: {
  ctx: SessionContext;
  actions: SessionActions;
  tabs: InspectorTabInfo[];
  /** Commands are read from Pi only while the list shows. */
  visible: boolean;
  commands: ToolCommands;
}) {
  const { session } = ctx;
  const { openInspector, mobile } = useCodeContext();
  const [query, setQuery] = useKeptState(session.id, "tools", "");
  const [request, setRequest] = useState<AdapterCommandRequest | null>(null);
  const [confirm, setConfirm] = useState<Panel | null>(null);
  const [shown, setShown] = useState<{ view: CommandView; generation: string | undefined } | null>(
    null,
  );
  const [running, setRunning] = useState<string | null>(null);
  const runner = useAdapterActionRunner(ctx);
  useEffect(() => {
    if (runner.error) toast.error(runner.error);
  }, [runner.error]);
  const docs = useSessionDocuments(session.id);

  const block = composerBlockReason({ session, hostLink: ctx.link, hostName: ctx.hostName });
  const controls = piControlsAvailable(ctx.host, block);
  const { commands, loading } = useSessionCommands(
    session.id,
    visible && controls && isLiveRuntime(session.runtime),
    session.adapterGeneration,
  );
  const contributions = useContributions(session.id).filter(
    (p) => !isAdapterViewStale(p.adapterGeneration, session.adapterGeneration),
  );
  const readOnly = session.readOnly
    ? "This session is read-only"
    : ctx.link !== "connected"
      ? `${ctx.hostName} is not connected`
      : undefined;

  const runCommand = async (text: string) => {
    if (running) return;
    setRunning(text);
    const generation = session.adapterGeneration;
    try {
      const r = await codeApi.prompt(session.id, { text, mode: "prompt" });
      const view = r?.result?.view;
      setShown(view ? { view, generation } : null);
      if (!view) toast.success(`Ran ${text}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRunning(null);
    }
  };
  const insert = (name: string) => {
    if (readDraft(session.id).trim() !== "") {
      toast.info(`Your message is kept. Send or clear it, then use /${name}.`);
      return;
    }
    replaceDraft(session.id, `/${name} `);
    does.compose();
  };
  const runAction = async (panel: Panel) => {
    const action = panelAction(panel);
    if (!action || runner.busy) return;
    const done = await runner.run(panel, action.id, action.effects);
    if (done && action.effects.insert !== undefined) does.compose();
  };

  const entries: ToolEntry[] = [
    ...tabs.map(
      ({ id, ...tab }): ToolEntry => ({ ...tab, id: `view:${id}`, run: () => openInspector?.(id) }),
    ),
    ...(docs.docs.length > 0
      ? [
          {
            id: "open-files",
            label: "Open files",
            group: "Project" as const,
            icon: Files,
            detail: docs.docs.map((d) => d.ref.path.split("/").pop()).join(", "),
            keywords: ["tabs", "documents"],
            run: () => useDocuments.getState().activate(session.id, docs.docs.at(-1)!.id),
          },
        ]
      : []),
    ...(ctx.workspace
      ? [
          {
            id: "quick-actions",
            label: "Quick Actions",
            group: "Project" as const,
            icon: SquarePlay,
            keywords: ["commands", "scripts", "run", "worktree"],
            run: () => openQuickActions(openInspector),
          },
        ]
      : []),
    ...contributions.flatMap((panel): ToolEntry[] => {
      const placement = panel.contribution?.placement;
      const id = JSON.stringify([panel.adapterId, panel.contribution?.id]);
      const shared = {
        id,
        label: panel.title,
        group: "Extensions" as const,
        icon: Puzzle,
        keywords: [
          panel.adapterId,
          ...(panel.contribution?.placement === "palette.item"
            ? (panel.contribution.keywords ?? [])
            : []),
        ],
        ...(readOnly ? { disabled: readOnly } : {}),
      };
      if (placement === "palette.item" || placement === "slash.command")
        return [
          {
            ...shared,
            run: () =>
              setRequest({ panel, source: placement === "slash.command" ? "slash" : "palette" }),
          },
        ];
      const action = placement === "composer.action" ? panelAction(panel) : null;
      if (!action) return [];
      return [
        {
          ...shared,
          ...(action.disabled ? { disabled: "Not available now" } : {}),
          run: () => (action.danger ? setConfirm(panel) : void runAction(panel)),
        },
      ];
    }),
    ...(controls
      ? commandTools(mergeCommands(CLIENT_COMMANDS, commands)).map(
          (c): ToolEntry => ({
            id: `command:${c.name}`,
            label: `/${c.name}`,
            group: c.group,
            icon: SquareChevronRight,
            ...(c.description ? { detail: c.description } : {}),
            searchOnly: c.searchOnly,
            run: () => (c.mode === "run" ? void runCommand(`/${c.name}`) : insert(c.name)),
          }),
        )
      : []),
    ...(does.terminal
      ? [
          {
            id: "terminal",
            label: does.terminal.shown ? "Conversation" : "Terminal",
            group: "Session" as const,
            icon: SquareTerminal,
            keywords: ["shell", "tui", "chat"],
            run: does.terminal.toggle,
          },
        ]
      : []),
    ...(does.tree
      ? [
          {
            id: "tree",
            label: "Conversation tree",
            group: "Session" as const,
            icon: ListTree,
            keywords: ["branch", "rewind", "prompts", "fork"],
            run: does.tree,
          },
        ]
      : []),
    {
      id: "info",
      label: "Session info",
      group: "Session",
      icon: Info,
      keywords: ["id", "file", "cost", "usage"],
      run: actions.openInfo,
    },
  ];
  const groups = groupTools(entries, query);

  return (
    <div data-testid="tools" className="flex min-w-0 flex-col gap-3">
      <TextInput
        type="search"
        aria-label="Search tools"
        data-keyboard-search
        placeholder="Search tools and commands"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          const first = groups[0]?.entries.find((x) => !x.disabled);
          if (!first || query.trim() === "") return;
          e.preventDefault();
          first.run();
        }}
      />
      {groups.length === 0 && <EmptyState title="No matching tools" className="py-6" />}
      {groups.map((g) => (
        <section key={g.group} aria-label={g.group} className="min-w-0">
          <h3 className="px-1 pb-1 text-xs font-semibold text-subtle">{g.group}</h3>
          <ul className="flex min-w-0 flex-col divide-y divide-border">
            {g.entries.map((e) => (
              <li key={e.id} className="min-w-0">
                <button
                  type="button"
                  data-keyboard-item
                  data-tool={e.id}
                  disabled={!!e.disabled || running !== null}
                  title={e.disabled}
                  onClick={e.run}
                  className="tap flex min-h-11 w-full min-w-0 items-center gap-3 px-1 py-1.5 text-left hover:bg-surface-2 disabled:opacity-55"
                >
                  {running === e.label ? (
                    <Spinner className="size-4 shrink-0" />
                  ) : (
                    <e.icon aria-hidden className="size-4 shrink-0 text-muted" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{e.label}</span>
                    {(e.disabled ?? e.detail) && (
                      <span className="block truncate text-xs text-muted">
                        {e.disabled ?? e.detail}
                      </span>
                    )}
                  </span>
                  {e.count !== undefined && (
                    <CountBadge count={e.count} label={e.countLabel ?? ""} tone={e.tone} />
                  )}
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-subtle" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {loading && commands.length === 0 && (
        <p role="status" className="px-1 text-xs text-muted">
          Reading Pi&apos;s commands…
        </p>
      )}
      <AdapterCommandDialog
        activeSessionId={session.id}
        request={request}
        onClose={() => setRequest(null)}
      />
      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={`${confirm?.title ?? "Run this action"}?`}
        description={confirm ? `Extension: ${confirm.adapterId}` : undefined}
        confirmLabel={confirm?.title ?? "Run"}
        onConfirm={() => {
          const panel = confirm;
          setConfirm(null);
          if (panel) void runAction(panel);
        }}
      />
      <CommandViewDrawer
        view={shown?.view ?? null}
        open={shown !== null}
        busy={running !== null || !controls}
        stale={!!shown && isAdapterViewStale(shown.generation, session.adapterGeneration)}
        mobile={mobile}
        onClose={() => setShown(null)}
        onRun={(command) => void runCommand(command)}
      />
    </div>
  );
}
