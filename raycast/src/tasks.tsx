import { Action, ActionPanel, Color, Icon, List, Keyboard } from "@raycast/api";
import { showFailureToast, useCachedPromise } from "@raycast/utils";
import { useMemo, useState } from "react";
import { cancelTask, moveTask, PRIORITY_LABELS, runTaskNow } from "./lib/api.ts";
import { describeError } from "./lib/client.ts";
import { relativeTime, TASK_STATE_LABEL } from "./lib/format.ts";
import { webLinks } from "./lib/links.ts";
import {
  canCancel,
  canRunNow,
  TASK_FILTER_LABEL,
  taskMoves,
  taskSections,
  type TaskFilter,
  type TaskRow,
} from "./lib/model.ts";
import { CreateTaskForm } from "./raycast/create-task-form.tsx";
import { connect } from "./raycast/connection.ts";
import { loadTasks } from "./raycast/data.ts";
import { confirm, runMutation } from "./raycast/mutations.ts";
import { isQuietProblem, ProblemEmptyView } from "./raycast/problem.tsx";
import { openSessionInTerminal } from "./raycast/terminal.ts";
import { PRIORITY_ICON, taskIcon } from "./raycast/ui.ts";

export default function Command() {
  const [filter, setFilter] = useState<TaskFilter>("open");
  const { data, isLoading, error, revalidate } = useCachedPromise(loadTasks, [], {
    keepPreviousData: true,
    onError: (err) => {
      if (!isQuietProblem(err))
        showFailureToast(err, { title: "Could Not Refresh Tasks", message: describeError(err) });
    },
  });
  const sections = useMemo(() => (data ? taskSections(data.rows, filter) : []), [data, filter]);
  const now = Date.now();

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={sections.length > 0}
      searchBarPlaceholder="Search tasks"
      searchBarAccessory={
        <List.Dropdown tooltip="Show" storeValue defaultValue="open" onChange={(v) => setFilter(v as TaskFilter)}>
          {(Object.keys(TASK_FILTER_LABEL) as TaskFilter[]).map((f) => (
            <List.Dropdown.Item key={f} value={f} title={TASK_FILTER_LABEL[f]} />
          ))}
        </List.Dropdown>
      }
    >
      {error && !data ? <ProblemEmptyView error={error} onRetry={revalidate} /> : null}
      {!error && data && sections.length === 0 ? (
        <List.EmptyView
          icon={Icon.List}
          title={filter === "now" ? "Nothing Running or Queued" : "No Tasks"}
          description={filter === "open" ? "Create a task to get an agent working on it." : undefined}
          actions={
            <ActionPanel>
              <Action.Push
                title="Create Task"
                icon={Icon.Plus}
                shortcut={Keyboard.Shortcut.Common.New}
                target={<CreateTaskForm onCreated={revalidate} />}
              />
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
            </ActionPanel>
          }
        />
      ) : null}
      {data?.now?.dispatchPaused ? (
        <List.Section title="Dispatch Paused">
          <List.Item
            title="Dispatch Is Paused"
            subtitle="Ready tasks will not start until it is resumed in PiFi"
            icon={{ source: Icon.PauseFilled, tintColor: Color.Orange }}
            actions={
              <ActionPanel>
                <Action.OpenInBrowser title="Open Queue in PiFi" url={webLinks(data.webBase).queue} />
              </ActionPanel>
            }
          />
        </List.Section>
      ) : null}
      {sections.map((section) => (
        <List.Section key={section.title} title={section.title} subtitle={String(section.rows.length)}>
          {section.rows.map((row) => (
            <TaskItem
              key={row.task.id}
              row={row}
              now={now}
              webBase={data!.webBase}
              coordinatorUrl={data!.coordinatorUrl}
              onChanged={revalidate}
            />
          ))}
        </List.Section>
      ))}
    </List>
  );
}

function TaskItem({
  row,
  now,
  webBase,
  coordinatorUrl,
  onChanged,
}: {
  row: TaskRow;
  now: number;
  webBase: string;
  coordinatorUrl: string;
  onChanged: () => void;
}) {
  const { task } = row;
  const links = webLinks(webBase);
  const url = links.task(task.id);

  const markdown = [
    `# ${task.title}`,
    row.waiting ? `> **Queued:** ${row.waiting}` : "",
    task.blocked ? `> **Blocked:** ${task.blocked.reason}` : "",
    task.objective.trim() ? `## Objective\n\n${task.objective.trim()}` : "_No objective._",
    task.acceptanceCriteria.length
      ? `## Acceptance Criteria\n\n${task.acceptanceCriteria.map((c) => `- ${c}`).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  async function move(to: "ready" | "backlog") {
    await runMutation(
      {
        title: "Moving",
        success: `Moved to ${TASK_STATE_LABEL[to]}`,
        failure: "Could Not Move Task",
        onSuccess: onChanged,
      },
      async () => moveTask((await connect()).client, task.id, to),
    );
  }

  async function runNow() {
    const ok = await confirm({
      title: "Run This Task Now?",
      message: `"${task.title}" starts immediately on an available host, ahead of the queue.`,
      primary: "Run Now",
    });
    if (!ok) return;
    await runMutation(
      { title: "Starting", success: "Task Started", failure: "Could Not Run Task", onSuccess: onChanged },
      async () => runTaskNow((await connect()).client, task.id),
    );
  }

  async function cancel(onRunning?: "pause" | "stop") {
    const message =
      onRunning === "stop"
        ? `"${task.title}" is canceled and its running session is stopped.`
        : onRunning === "pause"
          ? `"${task.title}" is canceled. Its running session stays open under your control.`
          : `"${task.title}" is canceled. You can move it back to Backlog later.`;
    const ok = await confirm({ title: "Cancel This Task?", message, primary: "Cancel Task", destructive: true });
    if (!ok) return;
    await runMutation(
      { title: "Canceling", success: "Task Canceled", failure: "Could Not Cancel Task", onSuccess: onChanged },
      async () => cancelTask((await connect()).client, task.id, onRunning),
    );
  }

  return (
    <List.Item
      title={task.title}
      icon={taskIcon(task.state)}
      keywords={[row.projectName ?? "", TASK_STATE_LABEL[task.state], PRIORITY_LABELS[task.priority]]}
      accessories={[
        { tag: { value: PRIORITY_LABELS[task.priority], color: task.priority === 0 ? Color.Red : undefined } },
      ]}
      detail={
        <List.Item.Detail
          markdown={markdown}
          metadata={
            <List.Item.Detail.Metadata>
              <List.Item.Detail.Metadata.Label
                title="State"
                text={TASK_STATE_LABEL[task.state]}
                icon={taskIcon(task.state)}
              />
              {row.running ? <List.Item.Detail.Metadata.Label title="Run" text="Running now" icon={Icon.Play} /> : null}
              {row.waiting ? (
                <List.Item.Detail.Metadata.Label title="Queue" text={row.waiting} icon={Icon.Hourglass} />
              ) : null}
              <List.Item.Detail.Metadata.Label
                title="Priority"
                text={PRIORITY_LABELS[task.priority]}
                icon={PRIORITY_ICON[task.priority]}
              />
              <List.Item.Detail.Metadata.Label
                title="Project"
                text={row.projectName ?? task.projectId}
                icon={Icon.Folder}
              />
              {task.githubIssue ? (
                <List.Item.Detail.Metadata.Link
                  title="GitHub Issue"
                  text={`${task.githubIssue.repository}#${task.githubIssue.number}`}
                  target={task.githubIssue.url}
                />
              ) : null}
              <List.Item.Detail.Metadata.Label title="Updated" text={relativeTime(task.updatedAt, now)} />
              <List.Item.Detail.Metadata.Label title="Task ID" text={task.id} />
            </List.Item.Detail.Metadata>
          }
        />
      }
      actions={
        <ActionPanel>
          <ActionPanel.Section>
            <Action.OpenInBrowser title="Open in PiFi" url={url} />
            {row.sessionId ? (
              <Action.OpenInBrowser
                title="Open Session in PiFi"
                url={links.session(row.sessionId)}
                icon={Icon.Window}
                shortcut={Keyboard.Shortcut.Common.Open}
              />
            ) : null}
            {row.sessionId ? (
              <Action
                title="Open Session in Terminal"
                icon={Icon.Terminal}
                shortcut={{ modifiers: ["cmd"], key: "t" }}
                onAction={() => openSessionInTerminal(row.sessionId!, coordinatorUrl)}
              />
            ) : null}
          </ActionPanel.Section>
          <ActionPanel.Section title="Task">
            {taskMoves(task.state).map((to) => (
              <Action
                key={to}
                title={`Move to ${TASK_STATE_LABEL[to]}`}
                icon={taskIcon(to)}
                shortcut={
                  to === "ready" ? { modifiers: ["cmd", "shift"], key: "r" } : { modifiers: ["cmd", "shift"], key: "b" }
                }
                onAction={() => move(to as "ready" | "backlog")}
              />
            ))}
            {canRunNow(task.state) ? (
              <Action
                title="Run Now"
                icon={Icon.Play}
                shortcut={{ modifiers: ["cmd", "shift"], key: "enter" }}
                onAction={runNow}
              />
            ) : null}
            {canCancel(task.state) && !row.running ? (
              <Action
                title="Cancel Task"
                icon={Icon.XMarkCircle}
                style={Action.Style.Destructive}
                shortcut={{ modifiers: ["ctrl"], key: "x" }}
                onAction={() => cancel()}
              />
            ) : null}
            {canCancel(task.state) && row.running ? (
              <>
                <Action
                  title="Cancel Task and Keep Session"
                  icon={Icon.XMarkCircle}
                  style={Action.Style.Destructive}
                  onAction={() => cancel("pause")}
                />
                <Action
                  title="Cancel Task and Stop Session"
                  icon={Icon.Stop}
                  style={Action.Style.Destructive}
                  onAction={() => cancel("stop")}
                />
              </>
            ) : null}
            <Action.Push
              title="Create Task"
              icon={Icon.Plus}
              shortcut={Keyboard.Shortcut.Common.New}
              target={<CreateTaskForm onCreated={onChanged} />}
            />
          </ActionPanel.Section>
          <ActionPanel.Section title="Copy">
            <Action.CopyToClipboard title="Copy Task Link" content={url} shortcut={Keyboard.Shortcut.Common.Copy} />
            <Action.CopyToClipboard title="Copy Task ID" content={task.id} />
          </ActionPanel.Section>
          <ActionPanel.Section>
            <Action.OpenInBrowser title="Open Board in PiFi" url={links.board} icon={Icon.AppWindowGrid3x3} />
            <Action
              title="Refresh"
              icon={Icon.ArrowClockwise}
              shortcut={Keyboard.Shortcut.Common.Refresh}
              onAction={onChanged}
            />
          </ActionPanel.Section>
        </ActionPanel>
      }
    />
  );
}
