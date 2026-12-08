import { Action, ActionPanel, Color, Icon, List } from "@raycast/api";
import { showFailureToast, useCachedPromise } from "@raycast/utils";
import { useMemo, useState } from "react";
import { describeError } from "./lib/client.ts";
import { CONNECTIVITY_LABEL, relativeTime, RUNTIME_LABEL, RUNTIME_TONE } from "./lib/format.ts";
import {
  filterSessionRows,
  groupSessionRows,
  queueCounts,
  scopeFilterId,
  SESSION_FILTER_LABEL,
  sessionDetailMarkdown,
  sessionSearchKeywords,
  sessionTitle,
  type SessionFilter,
  type SessionRow,
} from "./lib/model.ts";
import { loadSessions } from "./raycast/data.ts";
import { isQuietProblem, ProblemEmptyView } from "./raycast/problem.tsx";
import { SessionActions } from "./raycast/session-actions.tsx";
import { runtimeIcon, TONE_COLOR } from "./raycast/ui.ts";

export default function Command() {
  const [filter, setFilter] = useState<SessionFilter>("active");
  const [showDetail, setShowDetail] = useState(true);

  const { data, isLoading, error, revalidate } = useCachedPromise(loadSessions, [filter === "archived"], {
    keepPreviousData: true,
    onError: (err) => {
      if (!isQuietProblem(err))
        showFailureToast(err, { title: "Could Not Refresh Sessions", message: describeError(err) });
    },
  });

  const scopes = data?.scopes ?? [];
  // A scope that no longer exists falls back to Active.
  const effective: SessionFilter = useMemo(() => {
    const id = scopeFilterId(filter);
    return id && data && !scopes.some((s) => s.id === id) ? "active" : filter;
  }, [filter, data, scopes]);

  const rows = useMemo(() => (data ? filterSessionRows(data.rows, effective) : []), [data, effective]);
  const groups = useMemo(() => groupSessionRows(rows, effective), [rows, effective]);
  const now = Date.now();

  const toggleDetail = (
    <ActionPanel.Section>
      <Action
        title={showDetail ? "Hide Detail" : "Show Detail"}
        icon={Icon.AppWindowSidebarRight}
        shortcut={{ modifiers: ["cmd"], key: "d" }}
        onAction={() => setShowDetail((v) => !v)}
      />
    </ActionPanel.Section>
  );

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={showDetail && rows.length > 0}
      searchBarPlaceholder="Search sessions by title, project, branch or host"
      searchBarAccessory={
        <List.Dropdown
          tooltip="Filter Sessions"
          storeValue
          defaultValue="active"
          onChange={(v) => setFilter(v as SessionFilter)}
        >
          <List.Dropdown.Section>
            {(["active", "needs-input", "all", "archived"] as const).map((f) => (
              <List.Dropdown.Item key={f} value={f} title={SESSION_FILTER_LABEL[f]} />
            ))}
          </List.Dropdown.Section>
          {scopes.length > 0 ? (
            <List.Dropdown.Section title="Scopes">
              {scopes.map((s) => (
                <List.Dropdown.Item key={s.id} value={`scope:${s.id}`} title={s.name} icon={Icon.Layers} />
              ))}
            </List.Dropdown.Section>
          ) : null}
        </List.Dropdown>
      }
    >
      {error && !data ? <ProblemEmptyView error={error} onRetry={revalidate} /> : null}
      {!error && data && rows.length === 0 ? (
        <List.EmptyView
          icon={effective === "needs-input" ? Icon.CheckCircle : Icon.Terminal}
          title={effective === "needs-input" ? "Nothing Needs Your Input" : "No Sessions"}
          description={
            effective === "archived" ? "No archived sessions." : "Start one from Start Session, or in the PiFi web app."
          }
          actions={
            <ActionPanel>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
            </ActionPanel>
          }
        />
      ) : null}
      {groups.map((group) => (
        <List.Section key={group.title} title={group.title} subtitle={String(group.rows.length)}>
          {group.rows.map((row) => (
            <SessionItem
              key={row.session.id}
              row={row}
              now={now}
              showDetail={showDetail}
              webBase={data!.webBase}
              coordinatorUrl={data!.coordinatorUrl}
              onChanged={revalidate}
            >
              {toggleDetail}
            </SessionItem>
          ))}
        </List.Section>
      ))}
    </List>
  );
}

function SessionItem({
  row,
  now,
  showDetail,
  webBase,
  coordinatorUrl,
  onChanged,
  children,
}: {
  row: SessionRow;
  now: number;
  showDetail: boolean;
  webBase: string;
  coordinatorUrl: string;
  onChanged: () => void;
  children: React.ReactNode;
}) {
  const s = row.session;
  const tone = TONE_COLOR[RUNTIME_TONE[s.runtime]];
  const queue = queueCounts(s);

  return (
    <List.Item
      title={sessionTitle(row)}
      subtitle={showDetail ? undefined : (row.projectName ?? undefined)}
      icon={runtimeIcon(s.runtime)}
      keywords={sessionSearchKeywords(row)}
      accessories={
        showDetail
          ? []
          : [
              ...(row.branch ? [{ tag: row.branch }] : []),
              ...(row.hostName ? [{ text: row.hostName, icon: Icon.ComputerChip }] : []),
              { tag: { value: RUNTIME_LABEL[s.runtime], color: tone } },
              { text: relativeTime(s.lastActivityAt, now), tooltip: new Date(s.lastActivityAt).toLocaleString() },
            ]
      }
      detail={
        <List.Item.Detail
          markdown={sessionDetailMarkdown(row)}
          metadata={
            <List.Item.Detail.Metadata>
              <List.Item.Detail.Metadata.TagList title="Status">
                <List.Item.Detail.Metadata.TagList.Item text={RUNTIME_LABEL[s.runtime]} color={tone} />
                {row.needsInput && s.runtime !== "waiting_input" ? (
                  <List.Item.Detail.Metadata.TagList.Item text="Needs Attention" color={Color.Orange} />
                ) : null}
                {s.connectivity !== "connected" ? (
                  <List.Item.Detail.Metadata.TagList.Item text={CONNECTIVITY_LABEL[s.connectivity]} color={Color.Red} />
                ) : null}
              </List.Item.Detail.Metadata.TagList>
              {s.runtimeDetail ? <List.Item.Detail.Metadata.Label title="Detail" text={s.runtimeDetail} /> : null}
              <List.Item.Detail.Metadata.Separator />
              <List.Item.Detail.Metadata.Label title="Project" text={row.projectName ?? "None"} icon={Icon.Folder} />
              <List.Item.Detail.Metadata.Label title="Branch" text={row.branch ?? "None"} />
              <List.Item.Detail.Metadata.Label title="Host" text={row.hostName ?? s.hostId} icon={Icon.ComputerChip} />
              {row.workspace ? (
                <List.Item.Detail.Metadata.Label title="Worktree" text={worktreeSummary(row.workspace.git)} />
              ) : null}
              {row.scopeNames.length > 0 ? (
                <List.Item.Detail.Metadata.TagList title="Scopes">
                  {row.scopeNames.map((name) => (
                    <List.Item.Detail.Metadata.TagList.Item key={name} text={name} />
                  ))}
                </List.Item.Detail.Metadata.TagList>
              ) : null}
              <List.Item.Detail.Metadata.Separator />
              {s.model ? (
                <List.Item.Detail.Metadata.Label
                  title="Model"
                  text={s.model.name ?? `${s.model.provider}/${s.model.id}`}
                />
              ) : null}
              {s.thinking ? <List.Item.Detail.Metadata.Label title="Thinking" text={s.thinking} /> : null}
              <List.Item.Detail.Metadata.Label
                title="Queue"
                text={`${queue.steering} steering, ${queue.followUp} follow-up`}
              />
              <List.Item.Detail.Metadata.Label title="Last Activity" text={relativeTime(s.lastActivityAt, now)} />
              <List.Item.Detail.Metadata.Label
                title="Terminal"
                text={s.terminal === true ? "Attachable" : "Not available"}
              />
              <List.Item.Detail.Metadata.Label title="Session ID" text={s.id} />
            </List.Item.Detail.Metadata>
          }
        />
      }
      actions={
        <SessionActions row={row} webBase={webBase} coordinatorUrl={coordinatorUrl} onChanged={onChanged}>
          {children}
        </SessionActions>
      }
    />
  );
}

function worktreeSummary(git: { dirty: boolean; changedFiles: number; ahead: number; behind: number }): string {
  const parts = [git.dirty ? `${git.changedFiles} changed` : "clean"];
  if (git.ahead) parts.push(`${git.ahead} ahead`);
  if (git.behind) parts.push(`${git.behind} behind`);
  return parts.join(", ");
}
