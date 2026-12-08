import { Action, ActionPanel, Form, Icon, open, popToRoot, useNavigation, Keyboard } from "@raycast/api";
import { FormValidation, useCachedPromise, useForm, useLocalStorage } from "@raycast/utils";
import { useEffect } from "react";
import {
  createTask,
  normalizeGithubIssueUrl,
  PRIORITY_LABELS,
  validateCreateTask,
  type CreateTaskErrors,
} from "../lib/api.ts";
import { classifyProblem } from "../lib/auth.ts";
import { webLinks } from "../lib/links.ts";
import type { Priority } from "../lib/types.ts";
import { connect } from "./connection.ts";
import { loadFormData } from "./data.ts";
import { runMutation } from "./mutations.ts";
import { launchSignIn } from "./problem.tsx";

const DEFAULT = "__default";

interface Values {
  projectId: string;
  title: string;
  githubIssueUrl: string;
  objective: string;
  criteria: string;
  priority: string;
  state: string;
  hostId: string;
  profileId: string;
}

const FIELD_FOR: Record<keyof CreateTaskErrors, keyof Values> = {
  projectId: "projectId",
  title: "title",
  githubIssueUrl: "githubIssueUrl",
  objective: "objective",
  acceptanceCriteria: "criteria",
};

export function CreateTaskForm({ onCreated, standalone = false }: { onCreated?: () => void; standalone?: boolean }) {
  const { pop } = useNavigation();
  const { data, isLoading, error, revalidate } = useCachedPromise(loadFormData, [], { keepPreviousData: true });
  const lastProject = useLocalStorage<string>("create-task.project");

  const { handleSubmit, itemProps, setValue, setValidationError, values } = useForm<Values>({
    initialValues: {
      projectId: "",
      title: "",
      githubIssueUrl: "",
      objective: "",
      criteria: "",
      priority: "2",
      state: "backlog",
      hostId: DEFAULT,
      profileId: DEFAULT,
    },
    validation: {
      projectId: FormValidation.Required,
      title: (v) => (v && v.length > 300 ? "Titles are limited to 300 characters." : undefined),
      githubIssueUrl: (v) =>
        v && !normalizeGithubIssueUrl(v) ? "Use a link like https://github.com/owner/repo/issues/123." : undefined,
    },
    async onSubmit(v) {
      const input = {
        projectId: v.projectId,
        title: v.title,
        githubIssueUrl: v.githubIssueUrl,
        objective: v.objective,
        acceptanceCriteria: v.criteria,
        priority: Number(v.priority) as Priority,
        state: v.state as "backlog" | "ready",
        hostId: v.hostId === DEFAULT ? undefined : v.hostId,
        profileId: v.profileId === DEFAULT ? undefined : v.profileId,
      };
      // Cross-field rules (an issue excludes objective and criteria) are checked here.
      const errors = validateCreateTask(input);
      const fields = Object.keys(errors) as (keyof CreateTaskErrors)[];
      if (fields.length > 0) {
        for (const f of fields) setValidationError(FIELD_FOR[f], errors[f]!);
        return;
      }
      const webBase = data?.webBase;
      const created = await runMutation(
        {
          title: "Creating Task",
          success: (task) => `Created "${task.title}"`,
          failure: "Could Not Create Task",
          primaryAction: (task) =>
            webBase ? { title: "Open Task in PiFi", onAction: () => open(webLinks(webBase).task(task.id)) } : undefined,
        },
        async () => createTask((await connect()).client, input),
      );
      if (!created) return;
      await lastProject.setValue(v.projectId);
      onCreated?.();
      if (standalone) await popToRoot({ clearSearchBar: true });
      else pop();
    },
  });

  // Start on the project used last time.
  useEffect(() => {
    if (!data || lastProject.isLoading || values.projectId) return;
    const pick = data.projects.find((p) => p.id === lastProject.value) ?? data.projects[0];
    if (pick) setValue("projectId", pick.id);
  }, [data, lastProject.isLoading]);

  const hasIssue = values.githubIssueUrl.trim().length > 0;

  if (error && !data) {
    const problem = classifyProblem(error);
    const needsSignIn = problem.kind === "not-signed-in" || problem.kind === "unauthorized";
    return (
      <Form
        navigationTitle="Create Task"
        actions={
          <ActionPanel>
            {needsSignIn ? <Action title="Sign in" icon={Icon.Key} onAction={launchSignIn} /> : null}
            <Action title="Retry" icon={Icon.ArrowClockwise} onAction={revalidate} />
          </ActionPanel>
        }
      >
        <Form.Description title={problem.title} text={problem.message} />
      </Form>
    );
  }

  return (
    <Form
      isLoading={isLoading}
      navigationTitle="Create Task"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Create Task" icon={Icon.Plus} onSubmit={handleSubmit} />
          <Action
            title="Refresh Projects"
            icon={Icon.ArrowClockwise}
            shortcut={Keyboard.Shortcut.Common.Refresh}
            onAction={revalidate}
          />
        </ActionPanel>
      }
    >
      <Form.Dropdown title="Project" placeholder="Choose a project" {...itemProps.projectId}>
        {(data?.projects ?? []).map((p) => (
          <Form.Dropdown.Item
            key={p.id}
            value={p.id}
            title={p.name}
            keywords={p.catalog?.fullName ? [p.catalog.fullName] : undefined}
          />
        ))}
      </Form.Dropdown>

      <Form.TextField
        title="Title"
        placeholder={hasIssue ? "Optional: the issue title is used" : "What should the agent do?"}
        {...itemProps.title}
      />
      <Form.TextField
        title="GitHub Issue"
        placeholder="https://github.com/owner/repo/issues/123"
        info="Import a GitHub issue instead of writing an objective. The issue becomes the objective, so Objective and Acceptance Criteria stay empty."
        {...itemProps.githubIssueUrl}
      />
      <Form.Separator />
      <Form.TextArea
        title="Objective"
        placeholder={hasIssue ? "Read from the GitHub issue" : "Describe the outcome you want"}
        enableMarkdown
        {...itemProps.objective}
      />
      <Form.TextArea
        title="Acceptance Criteria"
        placeholder={hasIssue ? "Read from the GitHub issue" : "One criterion per line"}
        {...itemProps.criteria}
      />
      <Form.Separator />
      <Form.Dropdown title="Priority" {...itemProps.priority}>
        {PRIORITY_LABELS.map((label, i) => (
          <Form.Dropdown.Item key={label} value={String(i)} title={label} />
        ))}
      </Form.Dropdown>
      <Form.Dropdown
        title="State"
        info="Ready tasks are picked up by the dispatcher; Backlog tasks wait."
        {...itemProps.state}
      >
        <Form.Dropdown.Item value="backlog" title="Backlog" />
        <Form.Dropdown.Item value="ready" title="Ready" />
      </Form.Dropdown>
      <Form.Dropdown
        title="Host"
        info="Where the task runs. Project Default lets the coordinator choose."
        {...itemProps.hostId}
      >
        <Form.Dropdown.Item value={DEFAULT} title="Project Default" />
        {(data?.hosts ?? []).map((h) => (
          <Form.Dropdown.Item
            key={h.id}
            value={h.id}
            title={h.connectivity === "connected" ? h.name : `${h.name} (${h.connectivity})`}
          />
        ))}
      </Form.Dropdown>
      <Form.Dropdown title="Profile" {...itemProps.profileId}>
        <Form.Dropdown.Item value={DEFAULT} title="Project Default" />
        {(data?.profiles ?? []).map((p) => (
          <Form.Dropdown.Item key={p.id} value={p.id} title={p.name} />
        ))}
      </Form.Dropdown>
    </Form>
  );
}
