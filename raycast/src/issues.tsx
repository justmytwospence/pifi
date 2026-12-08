import { Action, ActionPanel, Color, Icon, List, open, Keyboard } from "@raycast/api";
import { showFailureToast, useCachedPromise } from "@raycast/utils";
import { useMemo, useState } from "react";
import { openIssue } from "./lib/api.ts";
import { describeError } from "./lib/client.ts";
import { relativeTime } from "./lib/format.ts";
import { webLinks } from "./lib/links.ts";
import { issueLabel, type IssueRow } from "./lib/model.ts";
import { connect } from "./raycast/connection.ts";
import { loadIssues } from "./raycast/data.ts";
import { confirm, runMutation } from "./raycast/mutations.ts";
import { isQuietProblem, ProblemEmptyView } from "./raycast/problem.tsx";
import { openSessionInTerminal } from "./raycast/terminal.ts";

const PR_COLOR: Record<string, Color> = { OPEN: Color.Green, MERGED: Color.Purple, CLOSED: Color.Red };

export default function Command() {
  const [scopeId, setScopeId] = useState("all");
  const { data, isLoading, error, revalidate } = useCachedPromise(loadIssues, [], {
    keepPreviousData: true,
    onError: (err) => {
      if (!isQuietProblem(err))
        showFailureToast(err, { title: "Could Not Refresh Issues", message: describeError(err) });
    },
  });
  const rows = useMemo(
    () => (data?.rows ?? []).filter((r) => scopeId === "all" || r.issue.scopeId === scopeId),
    [data, scopeId],
  );
  const groups = useMemo(() => {
    const byScope = new Map<string, IssueRow[]>();
    for (const row of rows) {
      const key = row.scopeName ?? "Unscoped";
      byScope.set(key, [...(byScope.get(key) ?? []), row]);
    }
    return [...byScope.entries()];
  }, [rows]);
  const now = Date.now();

  return (
    <List
      isLoading={isLoading}
      searchBarPlaceholder="Search tracked issues"
      searchBarAccessory={
        <List.Dropdown tooltip="Scope" storeValue defaultValue="all" onChange={setScopeId}>
          <List.Dropdown.Item value="all" title="All Scopes" />
          {(data?.scopes ?? []).map((s) => (
            <List.Dropdown.Item key={s.id} value={s.id} title={s.name} icon={Icon.Layers} />
          ))}
        </List.Dropdown>
      }
    >
      {error && !data ? <ProblemEmptyView error={error} onRetry={revalidate} /> : null}
      {!error && data && rows.length === 0 ? (
        <List.EmptyView
          icon={Icon.Bug}
          title="No Tracked Issues"
          description="A scope with a GitHub source follows issues assigned to you or on a project board."
          actions={
            <ActionPanel>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
            </ActionPanel>
          }
        />
      ) : null}
      {groups.map(([scopeName, items]) => (
        <List.Section key={scopeName} title={scopeName} subtitle={String(items.length)}>
          {items.map((row) => {
            const { issue } = row;
            const links = webLinks(data!.webBase);
            return (
              <List.Item
                key={issue.id}
                title={issue.title}
                subtitle={issueLabel(issue)}
                keywords={[
                  issue.repository,
                  String(issue.number),
                  row.projectName ?? "",
                  ...issue.assignees,
                  issue.branch ?? "",
                ]}
                icon={row.sessionId ? Icon.CircleFilled : Icon.Circle}
                accessories={[
                  ...(issue.branch ? [{ tag: issue.branch }] : []),
                  ...(issue.pullRequest
                    ? [{ tag: { value: `PR #${issue.pullRequest.number}`, color: PR_COLOR[issue.pullRequest.state] } }]
                    : []),
                  ...(issue.board?.status ? [{ tag: issue.board.status }] : []),
                  ...(row.sessionId
                    ? [{ icon: { source: Icon.Terminal, tintColor: Color.Green }, tooltip: "Has a session" }]
                    : []),
                  { text: relativeTime(issue.updatedAt, now) },
                ]}
                actions={
                  <ActionPanel>
                    <ActionPanel.Section>
                      <Action.OpenInBrowser title="Open Issue on GitHub" url={issue.url} />
                      <Action
                        title={row.sessionId ? "Open or Start Session" : "Start Session"}
                        icon={Icon.Play}
                        shortcut={Keyboard.Shortcut.Common.Save}
                        onAction={async () => {
                          const ok = await confirm({
                            title: `Start a Session on ${issueLabel(issue)}?`,
                            message: row.sessionId
                              ? "This issue already has a worktree and session; PiFi opens it rather than creating another."
                              : "PiFi creates the branch and worktree on a host and starts an idle session.",
                            primary: row.sessionId ? "Open Session" : "Start Session",
                          });
                          if (!ok) return;
                          await runMutation(
                            {
                              title: "Starting Session",
                              success: (r) => (r.created ? "Session Started" : "Existing Session Opened"),
                              failure: "Could Not Start Session",
                              primaryAction: (r) => ({
                                title: "Open in PiFi",
                                onAction: () => open(links.session(r.session.id)),
                              }),
                              onSuccess: revalidate,
                            },
                            async () => openIssue((await connect()).client, issue.id),
                          );
                        }}
                      />
                      {row.sessionId ? (
                        <Action.OpenInBrowser
                          title="Open Session in PiFi"
                          url={links.session(row.sessionId)}
                          icon={Icon.Window}
                        />
                      ) : null}
                      {row.sessionId ? (
                        <Action
                          title="Open Session in Terminal"
                          icon={Icon.Terminal}
                          shortcut={{ modifiers: ["cmd"], key: "t" }}
                          onAction={() => openSessionInTerminal(row.sessionId!, data!.coordinatorUrl)}
                        />
                      ) : null}
                    </ActionPanel.Section>
                    <ActionPanel.Section title="Copy">
                      <Action.CopyToClipboard
                        title="Copy Issue URL"
                        content={issue.url}
                        shortcut={Keyboard.Shortcut.Common.Copy}
                      />
                    </ActionPanel.Section>
                    <ActionPanel.Section>
                      <Action
                        title="Refresh"
                        icon={Icon.ArrowClockwise}
                        shortcut={Keyboard.Shortcut.Common.Refresh}
                        onAction={revalidate}
                      />
                    </ActionPanel.Section>
                  </ActionPanel>
                }
              />
            );
          })}
        </List.Section>
      ))}
    </List>
  );
}
