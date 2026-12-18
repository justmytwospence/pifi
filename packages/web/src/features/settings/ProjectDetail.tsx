import {
  DEFAULT_WORKTREE_DIR,
  deliveryOf,
  type Host,
  type Profile,
  type Project,
} from "@pifi/protocol";
import { FolderGit2, Plus, RefreshCw, Save } from "lucide-react";
import { type FormEvent, useId, useMemo, useState } from "react";
import { useParams } from "react-router";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Field, fieldControlProps } from "../../components/ui/Field";
import { Dialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { SwitchRow } from "../../components/ui/Switch";
import { EmptyState, InlineError, LastKnownNote, LoadingState } from "../../components/ui/states";
import { TextArea, TextInput } from "../../components/ui/TextArea";
import { toast } from "../../components/ui/Toast";
import { repoLabel } from "../../lib/repo";
import { apiPatch, apiPost, errorMessage } from "../../sync/api";
import { isActiveProject, useHosts, useSyncStore } from "../../sync/store";
import { openInClient } from "../clients/OpenInClient";
import { ManagedNote } from "../config/ManagedNote";
import { lockedReason, useConfigStatus } from "../config/useConfigStatus";
import { CheckoutPrepare } from "./CheckoutPrepare";
import { DeliveryFields, deliveryDraft, deliveryPatch, deliveryProblems } from "./DeliveryFields";
import {
  followLabel,
  type LandedRule,
  landedRuleOf,
  landedRulePatch,
  useRemoveEverywhere,
} from "./landedWorktrees";
import { PiSettingsCard } from "./PiSettingsCard";
import { SectionPage, settingsPath, splitLines, useHydrated, validateAbsolutePath } from "./shared";
import { WorkspacesCard } from "./WorkspacesCard";
import { WORKTREE_DIR_HINT, worktreeDirProblem } from "./worktreeDir";

interface RefreshResponse {
  errors?: { checkoutId: string; code: string; message: string }[];
}

/** Settings › Projects › project: settings, checkouts and workspaces. */
export function ProjectDetail() {
  const { projectId = "" } = useParams();
  const hydrated = useHydrated();
  const project = useSyncStore((s) => s.projects[projectId]);
  const hostsById = useSyncStore((s) => s.hosts);
  const profilesById = useSyncStore((s) => s.profiles);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshErrors, setRefreshErrors] = useState<RefreshResponse["errors"]>([]);
  const hosts = useHosts();
  const profiles = useMemo(
    () => Object.values(profilesById).sort((a, b) => a.name.localeCompare(b.name)),
    [profilesById],
  );

  const back = { to: settingsPath("projects"), label: "Projects" };
  if (!hydrated)
    return (
      <SectionPage title="Project" back={back}>
        <LoadingState label="Loading project…" />
      </SectionPage>
    );
  if (!project)
    return (
      <SectionPage title="Project" back={back}>
        <EmptyState
          icon={<FolderGit2 className="size-8" />}
          title="Project not found"
          description="It may have been removed, or this link is from another coordinator."
          action={{ label: "Back to projects", to: settingsPath("projects") }}
        />
      </SectionPage>
    );

  const refresh = async () => {
    setRefreshing(true);
    try {
      const res = await apiPost<RefreshResponse>(
        `/api/projects/${encodeURIComponent(project.id)}/refresh`,
      );
      const errors = Array.isArray(res?.errors) ? res.errors : [];
      setRefreshErrors(errors);
      if (errors.length) toast.error(`Refreshed with ${errors.length} checkout error(s)`);
      else toast.success("Workspaces refreshed");
    } catch (e) {
      toast.error(`Refresh failed: ${errorMessage(e)}`);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <SectionPage
      title={project.name}
      description={
        <span className="break-all" title={project.repoIdentity}>
          {repoLabel(project.repoIdentity)}
        </span>
      }
      back={back}
      actions={
        <>
          {isActiveProject(project) && (
            <Button onClick={() => openInClient({ kind: "project", id: project.id }, project.name)}>
              Open in…
            </Button>
          )}
          <Button busy={refreshing} icon={<RefreshCw className="size-4" />} onClick={refresh}>
            Refresh
          </Button>
        </>
      }
    >
      <LastKnownNote />
      {!isActiveProject(project) && (
        <p className="text-sm text-muted">
          This previous project is not connected to the catalog. Its checkouts and history are kept,
          but new work is unavailable.
        </p>
      )}
      {refreshErrors && refreshErrors.length > 0 && (
        <div
          role="alert"
          className="rounded-md border border-border bg-danger-soft px-3 py-2 text-sm"
        >
          <p className="font-medium">Some checkouts could not be refreshed</p>
          <ul className="list-disc pl-5">
            {refreshErrors.map((e) => (
              <li key={e.checkoutId} className="break-words">
                {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      <ProjectForm key={project.id} project={project} hosts={hosts} profiles={profiles} />
      <DeliveryCard key={`${project.id}-delivery`} project={project} />
      <CheckoutsCard project={project} hosts={hosts} hostsById={hostsById} />
      <PiSettingsCard project={project} hostsById={hostsById} />
      <WorkspacesCard project={project} />
    </SectionPage>
  );
}

const PROJECT_FIELDS = [
  "setupCommand",
  "checks",
  "maxConcurrentRuns",
  "worktreeDir",
  "automationEnabled",
  "ensureSessions",
  "removeLanded",
  "keepLanded",
  "workspaceSharing",
  "defaultProfileId",
  "defaultHostId",
];

function ProjectForm({
  project,
  hosts,
  profiles,
}: {
  project: Project;
  hosts: Host[];
  profiles: Profile[];
}) {
  const ids = useId();
  const [name, setName] = useState(project.name);
  const [setupCommand, setSetupCommand] = useState(project.setupCommand ?? "");
  const [checks, setChecks] = useState(project.checks.join("\n"));
  const [maxRuns, setMaxRuns] = useState(String(project.maxConcurrentRuns));
  const [automationEnabled, setAutomationEnabled] = useState(project.automationEnabled);
  const [sharing, setSharing] = useState(project.workspaceSharing);
  const [ensureSessions, setEnsureSessions] = useState(project.ensureSessions ?? false);
  const [landed, setLanded] = useState<LandedRule>(landedRuleOf(project));
  const everywhere = useRemoveEverywhere();
  const [profileId, setProfileId] = useState(project.defaultProfileId ?? "");
  const [hostId, setHostId] = useState(project.defaultHostId ?? "");
  const [worktreeDir, setWorktreeDir] = useState(project.worktreeDir ?? DEFAULT_WORKTREE_DIR);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { status } = useConfigStatus();
  const off = (field: string) => !!lockedReason(status, "project", project.id, field);
  const anyLocked = PROJECT_FIELDS.some(off);

  const runs = Number(maxRuns);
  const nameError = name.trim() ? null : "Enter a project name.";
  const runsError =
    Number.isInteger(runs) && runs >= 1 && runs <= 32 ? null : "Use a whole number from 1 to 32.";

  const worktreeDirError = worktreeDirProblem(worktreeDir);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (nameError || runsError || worktreeDirError) return;
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        name: name.trim(),
        setupCommand: setupCommand.trim() || null,
        checks: splitLines(checks),
        maxConcurrentRuns: runs,
        automationEnabled,
        ensureSessions,
        ...landedRulePatch(landed),
        workspaceSharing: sharing,
        defaultProfileId: profileId || null,
        defaultHostId: hostId || null,
        worktreeDir: worktreeDir.trim(),
      };
      // Fields pifi.yaml sets are refused, so they are not sent.
      for (const f of PROJECT_FIELDS) if (off(f)) delete body[f];
      await apiPatch(`/api/projects/${encodeURIComponent(project.id)}`, body);
      toast.success("Project settings saved");
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  // Keep a removed/unknown default visible instead of silently changing it.
  const hostKnown = !hostId || hosts.some((h) => h.id === hostId);
  const profileKnown = !profileId || profiles.some((p) => p.id === profileId);

  return (
    <Card title="Project settings">
      <form className="flex min-w-0 flex-col gap-4" onSubmit={save} noValidate>
        {anyLocked && (
          <ManagedNote
            reason="Some of these settings are set in pifi.yaml and cannot be changed here."
            kind="project"
            id={project.id}
          />
        )}
        <Field id={`${ids}-name`} label="Name" error={nameError}>
          <TextInput
            id={`${ids}-name`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            {...fieldControlProps(`${ids}-name`, { error: nameError })}
          />
        </Field>
        <Field
          id={`${ids}-setup`}
          label="Setup command"
          hint="Runs in each new workspace before the first session, e.g. pnpm install. Leave empty for none."
        >
          <TextInput
            id={`${ids}-setup`}
            value={setupCommand}
            onChange={(e) => setSetupCommand(e.target.value)}
            disabled={off("setupCommand")}
            className="font-mono"
            spellCheck={false}
            autoCapitalize="off"
            {...fieldControlProps(`${ids}-setup`, { hint: true })}
          />
        </Field>
        <Field
          id={`${ids}-checks`}
          label="Checks"
          hint="One command per line. Runs must pass these before review."
        >
          <TextArea
            id={`${ids}-checks`}
            value={checks}
            minRows={3}
            onChange={(e) => setChecks(e.target.value)}
            disabled={off("checks")}
            className="font-mono"
            spellCheck={false}
            autoCapitalize="off"
            {...fieldControlProps(`${ids}-checks`, { hint: true })}
          />
        </Field>
        <Field
          id={`${ids}-runs`}
          label="Max concurrent runs"
          hint="Between 1 and 32."
          error={runsError}
        >
          <TextInput
            id={`${ids}-runs`}
            type="number"
            inputMode="numeric"
            min={1}
            max={32}
            step={1}
            value={maxRuns}
            onChange={(e) => setMaxRuns(e.target.value)}
            disabled={off("maxConcurrentRuns")}
            className="max-w-32"
            {...fieldControlProps(`${ids}-runs`, { hint: true, error: runsError })}
          />
        </Field>
        <Field
          id={`${ids}-worktree`}
          label="Worktree folder"
          hint={WORKTREE_DIR_HINT}
          error={worktreeDirError}
        >
          <TextInput
            id={`${ids}-worktree`}
            data-testid="project-worktree-dir"
            value={worktreeDir}
            onChange={(e) => setWorktreeDir(e.target.value)}
            disabled={off("worktreeDir")}
            placeholder={DEFAULT_WORKTREE_DIR}
            className="font-mono"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            {...fieldControlProps(`${ids}-worktree`, { hint: true, error: worktreeDirError })}
          />
        </Field>
        <SwitchRow
          label="Auto-start Ready tasks"
          description="When off, Ready tasks in this project wait instead of starting automatically."
          checked={automationEnabled}
          onChange={setAutomationEnabled}
          disabled={off("automationEnabled")}
        />
        <SwitchRow
          label="Keep a session in every worktree"
          description="When a worktree first appears without a session, start one. Closing that session does not bring it back."
          checked={ensureSessions}
          onChange={setEnsureSessions}
          disabled={off("ensureSessions")}
        />
        <Field
          id={`${ids}-landed`}
          label="Landed worktrees"
          hint="Ten minutes after a worktree's branch lands (its pull request is merged, or its commits are in the base branch on origin), archive its sessions and remove the worktree and local branch. Skipped while a session is running, a program other than a shell or PiFi's own idle sessions is working in it, or it has uncommitted changes."
        >
          <Select
            id={`${ids}-landed`}
            value={landed}
            onChange={(e) => setLanded(e.target.value as LandedRule)}
            disabled={off("removeLanded") || off("keepLanded")}
            {...fieldControlProps(`${ids}-landed`, { hint: true })}
          >
            <option value="follow">{followLabel(everywhere)}</option>
            <option value="remove">Always remove</option>
            <option value="keep">Never remove</option>
          </Select>
        </Field>
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">Workspace sharing</legend>
          {(
            [
              [
                "single_writer",
                "Single writer",
                "Automation runs wait while another session is live in the workspace. Safest.",
              ],
              [
                "shared",
                "Shared",
                "Several sessions may write in the same workspace at once. Their changes can interleave.",
              ],
            ] as const
          ).map(([value, label, help]) => (
            <div key={value} className="flex items-start gap-2">
              <input
                id={`${ids}-sharing-${value}`}
                type="radio"
                name={`${ids}-sharing`}
                value={value}
                checked={sharing === value}
                onChange={() => setSharing(value)}
                disabled={off("workspaceSharing")}
                aria-describedby={`${ids}-sharing-${value}-desc`}
                className="tap mt-0.5 size-5 shrink-0 accent-[var(--pifi-accent)]"
              />
              <label htmlFor={`${ids}-sharing-${value}`} className="min-w-0 text-sm">
                <span className="block font-medium">{label}</span>
                <span id={`${ids}-sharing-${value}-desc`} className="block text-muted">
                  {help}
                </span>
              </label>
            </div>
          ))}
        </fieldset>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <Field id={`${ids}-profile`} label="Default Pi profile">
            <Select
              id={`${ids}-profile`}
              value={profileId}
              onChange={(e) => setProfileId(e.target.value)}
              disabled={off("defaultProfileId")}
            >
              <option value="">None (use the coordinator default)</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              {!profileKnown && <option value={profileId}>Removed profile</option>}
            </Select>
          </Field>
          <Field
            id={`${ids}-host`}
            label="Default host"
            hint="Runs start here when the task does not choose a host."
          >
            <Select
              id={`${ids}-host`}
              value={hostId}
              onChange={(e) => setHostId(e.target.value)}
              disabled={off("defaultHostId")}
              {...fieldControlProps(`${ids}-host`, { hint: true })}
            >
              <option value="">None (any host with a checkout)</option>
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                  {h.connectivity === "connected" ? "" : ` (${h.connectivity})`}
                </option>
              ))}
              {!hostKnown && <option value={hostId}>Removed host</option>}
            </Select>
          </Field>
        </div>
        <InlineError error={error} />
        <div>
          <Button type="submit" variant="primary" busy={busy} icon={<Save className="size-4" />}>
            Save project
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** How far automations may go in this project, and how their work is delivered. */
function DeliveryCard({ project }: { project: Project }) {
  const [draft, setDraft] = useState(() => deliveryDraft(deliveryOf(project)));
  // What the form started from (or last saved): a save sends only what differs from it.
  const [saved, setSaved] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { status } = useConfigStatus();
  const invalid = Object.keys(deliveryProblems(draft)).length > 0;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid) return;
    setBusy(true);
    setError(null);
    try {
      await apiPatch(`/api/projects/${encodeURIComponent(project.id)}`, {
        delivery: deliveryPatch(saved, draft),
      });
      setSaved(draft);
      toast.success("Saved");
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Unattended work"
      description="How far automations may go in this project, and how their work is delivered"
      testId="project-delivery"
    >
      <form className="flex min-w-0 flex-col gap-4" onSubmit={save} noValidate>
        {(status.managed.projects[project.id] ?? []).some((f) => f.startsWith("delivery.")) && (
          <ManagedNote
            reason="Some of these settings are set in pifi.yaml and cannot be changed here."
            kind="project"
            id={project.id}
          />
        )}
        <DeliveryFields
          value={draft}
          onChange={setDraft}
          disabled={busy}
          isLocked={(f) => !!lockedReason(status, "project", project.id, `delivery.${f}`)}
        />
        <InlineError error={error} />
        <div>
          <Button type="submit" variant="primary" busy={busy} icon={<Save className="size-4" />}>
            Save
          </Button>
        </div>
      </form>
    </Card>
  );
}

function CheckoutsCard({
  project,
  hosts,
  hostsById,
}: {
  project: Project;
  hosts: Host[];
  hostsById: Record<string, Host>;
}) {
  const checkoutsById = useSyncStore((s) => s.checkouts);
  const checkouts = useMemo(
    () =>
      Object.values(checkoutsById)
        .filter((c) => c.projectId === project.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [checkoutsById, project.id],
  );
  const [adding, setAdding] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hostId, setHostId] = useState("");
  const id = useId();
  const active = isActiveProject(project);
  const selectedHost =
    hostsById[hostId] ??
    hosts.find((h) => h.connectivity === "connected" && h.checkoutProvision && h.checkoutRoot) ??
    hosts.find((h) => h.connectivity === "connected") ??
    hosts[0];
  return (
    <Card
      title="Checkouts"
      description="Prepare a checkout or attach an existing clone on a host where you want to work."
      actions={
        active && (
          <>
            {project.catalog && (
              <Button
                size="sm"
                aria-expanded={preparing}
                disabled={busy || adding}
                onClick={() => setPreparing(!preparing)}
              >
                {preparing ? "Close preparation" : "Prepare checkout"}
              </Button>
            )}
            <Button
              size="sm"
              icon={<Plus className="size-4" />}
              disabled={busy}
              onClick={() => setAdding(true)}
            >
              Attach existing checkout
            </Button>
          </>
        )
      }
    >
      {checkouts.length === 0 ? (
        !preparing && (
          <EmptyState
            className="py-4"
            title="No checkout yet"
            description="A checkout gives sessions and runs somewhere to work."
          />
        )
      ) : (
        <ul className="flex min-w-0 flex-col divide-y divide-border">
          {checkouts.map((c) => {
            const host = hostsById[c.hostId];
            return (
              <li key={c.id} className="min-w-0 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{host?.name ?? "Unknown host"}</span>
                  {host && host.connectivity !== "connected" && (
                    <span className="text-xs text-muted">({host.connectivity})</span>
                  )}
                </div>
                <div className="break-all font-mono text-xs">{c.path}</div>
                <div className="text-xs text-muted">Default branch: {c.defaultBranch}</div>
              </li>
            );
          })}
        </ul>
      )}
      {active && preparing && (
        <div className="space-y-3">
          {hosts.length > 0 && (
            <Field id={id} label="Checkout host">
              <Select
                id={id}
                value={selectedHost?.id ?? ""}
                disabled={busy}
                onChange={(e) => setHostId(e.target.value)}
              >
                {hosts.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                    {h.connectivity !== "connected" ? " (offline)" : ""}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <CheckoutPrepare
            key={selectedHost?.id}
            project={project}
            host={selectedHost}
            hasCheckout={checkouts.some((c) => c.hostId === selectedHost?.id)}
            onBusyChange={setBusy}
            onPrepared={() => setPreparing(false)}
          />
        </div>
      )}
      {active && (
        <AddCheckoutDialog
          open={adding}
          onClose={() => setAdding(false)}
          project={project}
          hosts={hosts}
        />
      )}
    </Card>
  );
}

function AddCheckoutDialog({
  open,
  onClose,
  project,
  hosts,
}: {
  open: boolean;
  onClose: () => void;
  project: Project;
  hosts: Host[];
}) {
  const ids = useId();
  const connected = hosts.filter((h) => h.connectivity === "connected");
  const [hostId, setHostId] = useState("");
  const [path, setPath] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const effectiveHost = hostId || connected[0]?.id || "";
  const pathError = submitted || path ? validateAbsolutePath(path) : null;

  const close = () => {
    if (busy) return;
    setSubmitted(false);
    setError(null);
    onClose();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!effectiveHost || validateAbsolutePath(path)) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost(`/api/projects/${encodeURIComponent(project.id)}/checkouts`, {
        hostId: effectiveHost,
        path: path.trim(),
      });
      toast.success("Checkout added");
      setPath("");
      setSubmitted(false);
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const formId = `${ids}-form`;
  return (
    <Dialog
      open={open}
      onClose={close}
      dismissOnBackdrop={!busy}
      title="Attach existing checkout"
      description={`Another clone of ${project.repoIdentity}.`}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            busy={busy}
            disabled={connected.length === 0}
          >
            Attach checkout
          </Button>
        </>
      }
    >
      <form id={formId} className="flex min-w-0 flex-col gap-4" onSubmit={submit} noValidate>
        {connected.length === 0 && (
          <p className="text-sm text-muted">
            No host is connected. The checkout is inspected on its host, so the host must be online.
          </p>
        )}
        <Field id={`${ids}-host`} label="Host" hint="Only connected hosts are listed.">
          <Select
            id={`${ids}-host`}
            value={effectiveHost}
            onChange={(e) => setHostId(e.target.value)}
            disabled={connected.length === 0}
            {...fieldControlProps(`${ids}-host`, { hint: true })}
          >
            {connected.length === 0 && <option value="">No connected hosts</option>}
            {connected.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          id={`${ids}-path`}
          label="Checkout path on the host"
          hint="Absolute path of an existing clone of this repository."
          error={pathError}
        >
          <TextInput
            id={`${ids}-path`}
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="/Users/me/src/app"
            className="font-mono"
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            {...fieldControlProps(`${ids}-path`, { hint: true, error: pathError })}
          />
        </Field>
        <InlineError error={error} />
      </form>
    </Dialog>
  );
}
