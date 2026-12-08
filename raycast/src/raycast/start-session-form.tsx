import {
  Action,
  ActionPanel,
  Form,
  Icon,
  open,
  popToRoot,
  showToast,
  Toast,
  useNavigation,
  Keyboard,
} from "@raycast/api";
import { FormValidation, useCachedPromise, useForm, useLocalStorage } from "@raycast/utils";
import { useEffect, useMemo, useState } from "react";
import { openBranch, waitForTerminal } from "../lib/api.ts";
import { classifyProblem } from "../lib/auth.ts";
import { webLinks } from "../lib/links.ts";
import { branchSuggestions } from "../lib/model.ts";
import { connect } from "./connection.ts";
import { loadFormData } from "./data.ts";
import { runMutation } from "./mutations.ts";
import { launchSignIn } from "./problem.tsx";
import { openSessionInTerminal } from "./terminal.ts";

const DEFAULT = "__default";
const NONE = "__none";

interface Values {
  projectId: string;
  branch: string;
  base: string;
  hostId: string;
  profileId: string;
  scopeId: string;
  prompt: string;
  openInPifi: boolean;
  openInTerminal: boolean;
}

export function StartSessionForm({ standalone = false }: { standalone?: boolean }) {
  const { pop } = useNavigation();
  const { data, isLoading, error, revalidate } = useCachedPromise(loadFormData, [], { keepPreviousData: true });
  const lastProject = useLocalStorage<string>("start-session.project");
  const [existing, setExisting] = useState(NONE);

  const { handleSubmit, itemProps, setValue, values } = useForm<Values>({
    initialValues: {
      projectId: "",
      branch: "",
      base: "",
      hostId: DEFAULT,
      profileId: DEFAULT,
      scopeId: NONE,
      prompt: "",
      openInPifi: true,
      openInTerminal: false,
    },
    validation: {
      projectId: FormValidation.Required,
      branch: (v) =>
        !v || !v.trim()
          ? "Enter a branch name."
          : /\s/.test(v.trim())
            ? "Branch names cannot contain spaces."
            : undefined,
    },
    async onSubmit(v) {
      if (!data) return;
      const { client, connection } = await connect();
      const links = webLinks(data.webBase);
      const branch = v.branch.trim();
      const ok = await runMutation(
        {
          title: "Starting Session",
          success: (r) => (r.created ? "Session Started" : "Opened Existing Session"),
          failure: "Could Not Start Session",
          primaryAction: (r) => ({ title: "Open in PiFi", onAction: () => open(links.session(r.session.id)) }),
          async onSuccess(r) {
            if (!r.created) {
              await showToast({
                style: Toast.Style.Success,
                title: "Opened Existing Session",
                message: v.prompt.trim()
                  ? `${branch} already has a primary session. Your prompt was not sent; use Send Prompt.`
                  : `${branch} already has a primary session.`,
                primaryAction: { title: "Open in PiFi", onAction: () => open(links.session(r.session.id)) },
              });
            }
            if (v.openInPifi) await open(links.session(r.session.id));
            if (v.openInTerminal) {
              const ready = r.session.terminal === true || (await waitForTerminal(client, r.session.id));
              if (ready) await openSessionInTerminal(r.session.id, connection.coordinatorUrl);
              else {
                await showToast({
                  style: Toast.Style.Failure,
                  title: "No Terminal Available",
                  message: "This session has no attachable terminal. Open it in PiFi instead.",
                });
              }
            }
          },
        },
        async () =>
          openBranch(client, {
            projectId: v.projectId,
            branch,
            base: v.base,
            hostId: v.hostId === DEFAULT ? undefined : v.hostId,
            profileId: v.profileId === DEFAULT ? undefined : v.profileId,
            scopeId: v.scopeId === NONE ? undefined : v.scopeId,
            prompt: v.prompt,
          }),
      );
      if (!ok) return;
      await lastProject.setValue(v.projectId);
      if (standalone) await popToRoot({ clearSearchBar: true });
      else pop();
    },
  });

  useEffect(() => {
    if (!data || lastProject.isLoading || values.projectId) return;
    const pick = data.projects.find((p) => p.id === lastProject.value) ?? data.projects[0];
    if (pick) setValue("projectId", pick.id);
  }, [data, lastProject.isLoading]);

  const suggestions = useMemo(
    () => branchSuggestions(data?.workspaces ?? [], values.projectId),
    [data, values.projectId],
  );
  const isNewBranch = values.branch.trim() && !suggestions.includes(values.branch.trim());

  if (error && !data) {
    const problem = classifyProblem(error);
    const needsSignIn = problem.kind === "not-signed-in" || problem.kind === "unauthorized";
    return (
      <Form
        navigationTitle="Start Session"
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
      navigationTitle="Start Session"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Start Session" icon={Icon.Play} onSubmit={handleSubmit} />
          <Action
            title="Refresh Projects"
            icon={Icon.ArrowClockwise}
            shortcut={Keyboard.Shortcut.Common.Refresh}
            onAction={revalidate}
          />
        </ActionPanel>
      }
    >
      <Form.Dropdown
        title="Project"
        placeholder="Choose a project"
        {...itemProps.projectId}
        onChange={(value) => {
          itemProps.projectId.onChange?.(value);
          setExisting(NONE);
        }}
      >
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
        title="Branch"
        placeholder="feature/login-retry"
        info="Opens the branch's session if it has one, otherwise creates the branch and a worktree for it."
        {...itemProps.branch}
      />
      {suggestions.length > 0 ? (
        <Form.Dropdown
          id="existing"
          title="Existing Branches"
          info="Branches that already have a worktree for this project."
          value={existing}
          onChange={(value) => {
            setExisting(value);
            if (value !== NONE) setValue("branch", value);
          }}
        >
          <Form.Dropdown.Item value={NONE} title="Pick to Fill Branch" />
          {suggestions.map((b) => (
            <Form.Dropdown.Item key={b} value={b} title={b} />
          ))}
        </Form.Dropdown>
      ) : null}
      {isNewBranch ? (
        <Form.TextField
          title="Base"
          placeholder="Default branch"
          info="The commit-ish a new branch starts from. Ignored when the branch already exists."
          {...itemProps.base}
        />
      ) : null}
      <Form.Separator />
      <Form.Dropdown
        title="Host"
        info="Default lets the coordinator choose: where the branch already runs, else the project's default host."
        {...itemProps.hostId}
      >
        <Form.Dropdown.Item value={DEFAULT} title="Let PiFi Choose" />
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
      <Form.Dropdown title="Scope" info="Pin the new session to a scope." {...itemProps.scopeId}>
        <Form.Dropdown.Item value={NONE} title="None" />
        {(data?.scopes ?? []).map((s) => (
          <Form.Dropdown.Item key={s.id} value={s.id} title={s.name} />
        ))}
      </Form.Dropdown>
      <Form.Separator />
      <Form.TextArea
        title="Prompt"
        placeholder="Optional first message for the agent"
        info="Sent only when a new session starts. An existing session on the branch is opened as is."
        {...itemProps.prompt}
      />
      <Form.Checkbox label="Open in PiFi" {...itemProps.openInPifi} />
      <Form.Checkbox label="Open in Terminal (pifi tui)" {...itemProps.openInTerminal} />
    </Form>
  );
}
