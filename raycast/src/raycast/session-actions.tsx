import { Action, ActionPanel, Icon, Keyboard } from "@raycast/api";
import { abortSession, archiveSession, resumeSession, stopSession, unarchiveSession } from "../lib/api.ts";
import { webLinks } from "../lib/links.ts";
import { INPUT_REASONS, sessionTitle, type SessionRow } from "../lib/model.ts";
import { isLiveRuntime } from "../lib/scopes.ts";
import { connect } from "./connection.ts";
import { confirm, runMutation } from "./mutations.ts";
import { SendPromptForm } from "./send-prompt-form.tsx";
import { openSessionInTerminal } from "./terminal.ts";

export interface SessionActionsProps {
  row: SessionRow;
  /** Origin for web links and the coordinator the terminal should talk to. */
  webBase: string;
  coordinatorUrl: string;
  /** Called after a mutation, to refresh. */
  onChanged: () => void;
  /** Extra sections (view-specific actions). */
  children?: React.ReactNode;
}

/** The first open input question, so a link can land on it. */
function openInteractionId(row: SessionRow): string | null {
  return row.attention.find((a) => INPUT_REASONS.includes(a.reason) && a.interactionId)?.interactionId ?? null;
}

export function SessionActions({ row, webBase, coordinatorUrl, onChanged, children }: SessionActionsProps) {
  const s = row.session;
  const links = webLinks(webBase);
  const live = isLiveRuntime(s.runtime);
  const archived = s.archivedAt !== null;
  const url = links.session(s.id, openInteractionId(row));
  const name = sessionTitle(row);

  async function resume() {
    await runMutation(
      { title: "Resuming", success: "Session Resumed", failure: "Could Not Resume", onSuccess: onChanged },
      async () => resumeSession((await connect()).client, s.id),
    );
  }

  async function abort() {
    const ok = await confirm({
      title: "Abort the Current Turn?",
      message: `"${name}" stops what it is doing now. The session stays open and can take a new prompt.`,
      primary: "Abort Turn",
      destructive: true,
    });
    if (!ok) return;
    await runMutation(
      { title: "Aborting", success: "Turn Aborted", failure: "Could Not Abort", onSuccess: onChanged },
      async () => abortSession((await connect()).client, s.id),
    );
  }

  async function stop() {
    const ok = await confirm({
      title: "Stop This Session?",
      message: `"${name}" ends its Pi process and clears its queued messages. You can resume it later.`,
      primary: "Stop Session",
      destructive: true,
    });
    if (!ok) return;
    await runMutation(
      { title: "Stopping", success: "Session Stopped", failure: "Could Not Stop", onSuccess: onChanged },
      async () => stopSession((await connect()).client, s.id),
    );
  }

  async function archive() {
    const ok = await confirm({
      title: "Archive This Session?",
      message: `"${name}" moves to Archived. A running session is stopped first. You can unarchive it later.`,
      primary: "Archive",
      destructive: true,
    });
    if (!ok) return;
    await runMutation(
      { title: "Archiving", success: "Session Archived", failure: "Could Not Archive", onSuccess: onChanged },
      async () => archiveSession((await connect()).client, s.id),
    );
  }

  async function unarchive() {
    await runMutation(
      { title: "Unarchiving", success: "Session Restored", failure: "Could Not Unarchive", onSuccess: onChanged },
      async () => unarchiveSession((await connect()).client, s.id),
    );
  }

  return (
    <ActionPanel>
      <ActionPanel.Section>
        <Action.OpenInBrowser title="Open in PiFi" url={url} />
        {s.terminal === true && !archived ? (
          <Action
            title="Open in Terminal"
            icon={Icon.Terminal}
            shortcut={{ modifiers: ["cmd"], key: "t" }}
            onAction={() => openSessionInTerminal(s.id, coordinatorUrl)}
          />
        ) : null}
      </ActionPanel.Section>
      <ActionPanel.Section title="Session">
        {!live && !archived ? (
          <Action
            title="Resume"
            icon={Icon.Play}
            shortcut={{ modifiers: ["cmd", "shift"], key: "r" }}
            onAction={resume}
          />
        ) : null}
        {!archived ? (
          <Action.Push
            title="Send Prompt"
            icon={Icon.Message}
            shortcut={{ modifiers: ["cmd", "shift"], key: "m" }}
            target={<SendPromptForm sessionId={s.id} title={name} onSent={onChanged} />}
          />
        ) : null}
        {s.runtime === "running" ? (
          <Action
            title="Abort Current Turn"
            icon={Icon.Pause}
            style={Action.Style.Destructive}
            shortcut={{ modifiers: ["ctrl"], key: "c" }}
            onAction={abort}
          />
        ) : null}
        {live ? (
          <Action
            title="Stop Session"
            icon={Icon.Stop}
            style={Action.Style.Destructive}
            shortcut={{ modifiers: ["ctrl"], key: "x" }}
            onAction={stop}
          />
        ) : null}
        {archived ? (
          <Action
            title="Unarchive"
            icon={Icon.Upload}
            shortcut={{ modifiers: ["ctrl"], key: "a" }}
            onAction={unarchive}
          />
        ) : (
          <Action
            title="Archive"
            icon={Icon.Box}
            style={Action.Style.Destructive}
            shortcut={{ modifiers: ["ctrl"], key: "a" }}
            onAction={archive}
          />
        )}
      </ActionPanel.Section>
      <ActionPanel.Section title="Copy">
        <Action.CopyToClipboard title="Copy Session Link" content={url} shortcut={Keyboard.Shortcut.Common.Copy} />
        <Action.CopyToClipboard title="Copy Session ID" content={s.id} shortcut={Keyboard.Shortcut.Common.CopyName} />
      </ActionPanel.Section>
      <ActionPanel.Section title="PiFi">
        <Action.OpenInBrowser title="Open Attention in PiFi" url={links.attention} icon={Icon.Bell} />
        <Action.OpenInBrowser title="Open Tasks in PiFi" url={links.tasks} icon={Icon.List} />
        <Action.OpenInBrowser title="Open Board in PiFi" url={links.board} icon={Icon.AppWindowGrid3x3} />
      </ActionPanel.Section>
      {children}
      <ActionPanel.Section>
        <Action
          title="Refresh"
          icon={Icon.ArrowClockwise}
          shortcut={Keyboard.Shortcut.Common.Refresh}
          onAction={onChanged}
        />
      </ActionPanel.Section>
    </ActionPanel>
  );
}
