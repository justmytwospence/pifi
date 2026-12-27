import {
  issueBranchSet,
  issueBranchSetHas,
  issueLookup,
  issueUnstarted,
  newId,
  PI_SUPPORTED_RANGE,
  type Profile,
  primarySession,
  type Scope,
  type Session,
} from "@pifi/protocol";
import { ChevronDown, ChevronRight, GitBranch, TriangleAlert, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui/Button";
import { Checkbox } from "../../components/ui/Checkbox";
import { Field } from "../../components/ui/Field";
import { IconButton } from "../../components/ui/IconButton";
import { Dialog, Sheet } from "../../components/ui/Overlay";
import { Screen } from "../../components/ui/Screen";
import { Select } from "../../components/ui/Select";
import { ErrorState } from "../../components/ui/states";
import { TextArea, TextInput } from "../../components/ui/TextArea";
import { TextLink } from "../../components/ui/TextLink";
import { toast } from "../../components/ui/Toast";
import { loadDraft, setDraftNow } from "../../drafts";
import { cn } from "../../lib/cn";
import { useFilter, usePrefs } from "../../prefs";
import { errorMessage, isApiError } from "../../sync/api";
import type { EntityState } from "../../sync/reduce";
import { isActiveProject, useProjects, useSyncStore } from "../../sync/store";
import { InventoryEmpty, InventoryMore, InventoryStatus } from "../discovery/InventoryStatus";
import { IssueList } from "../discovery/IssueList";
import { IssuePreview } from "../discovery/IssuePreview";
import { issueAction } from "../discovery/issueAction";
import {
  discoveryContext,
  githubRepository,
  type IssueLocator,
  issueLocatorKey,
} from "../discovery/model";
import { ScopeRepository } from "../discovery/ScopeRepository";
import { rememberIssueSession, useIssueInventory } from "../discovery/useIssueInventory";
import { currentScopeId } from "../scopes/selection";
import { effectiveWhere, useSelectedWhere, whereLabel } from "../scopes/where";
import { CheckoutPrepare } from "../settings/CheckoutPrepare";
import { openIssue } from "../workboard/api";
import { type CreateSessionBody, codeApi } from "./api";
import {
  branchFromPrompt,
  branchProblem,
  compareWorkspaces,
  hostOnline,
  newSessionDefaults,
  newSessionProject,
  orderProjectsForScope,
  sessionHostIds,
  uniqueBranch,
  workspaceLabel,
  worktreePath,
} from "./model";
import { CHIP_SELECT, ProjectPicker } from "./ProjectPicker";
import { useSelectedScope } from "./scopes";
import { rememberInitialPrompt } from "./startingPrompts";

const NEW = "__new";

/** Where the unsent message of the launch sheet is kept until a session takes it. */
const LAUNCH_DRAFT = "new-session";

/** An explicit location the sheet was opened for. */
export interface LaunchTarget {
  hostId?: string | undefined;
  checkoutId?: string | undefined;
  workspaceId?: string | undefined;
}

export type LaunchRecovery = "connect" | "prepare" | "update" | "terminal";

export interface LaunchProblem {
  message: string;
  recovery: LaunchRecovery | null;
}

/**
 * The first precondition a launch fails, or null. Never picks another host or checkout.
 * `workspaceId` null is a new worktree (or an issue, whose worktree the server chooses), and
 * `branch` null skips the branch name.
 */
export function launchPrecondition(
  state: Pick<EntityState, "projects" | "hosts" | "checkouts" | "workspaces">,
  input: {
    projectId: string;
    hostId: string;
    checkoutId: string | null;
    workspaceId: string | null;
    branch: string | null;
  },
): LaunchProblem | null {
  const fail = (message: string, recovery: LaunchRecovery | null = null) => ({ message, recovery });
  const project = state.projects[input.projectId];
  if (!project || !isActiveProject(project)) return fail("Choose an active project.");
  const workspace = input.workspaceId ? state.workspaces[input.workspaceId] : undefined;
  if (
    input.workspaceId &&
    (!workspace ||
      workspace.archivedAt ||
      workspace.projectId !== project.id ||
      workspace.hostId !== input.hostId)
  ) {
    return fail("Worktree no longer available. Choose a working directory.");
  }
  const host = state.hosts[input.hostId];
  if (!host || host.revokedAt) {
    return project.catalog
      ? fail("Connect or select a host before starting.", "connect")
      : fail("Attach an existing checkout in Settings › Projects.", "prepare");
  }
  if (!hostOnline(host))
    return fail(`${host.name} is offline. Reconnect it or choose another host.`, "connect");
  if (!host.piCompatible) {
    return fail(
      host.piVersion
        ? `Pi ${host.piVersion} on ${host.name} is outside ${PI_SUPPORTED_RANGE}. If Pi is newer, update the PiFi host.`
        : `Install Pi on ${host.name} before starting a session.`,
      "update",
    );
  }
  if (host.capabilities?.terminal === undefined)
    return fail(`Update PiFi on ${host.name} to start terminal sessions.`, "update");
  if (!host.capabilities.terminal)
    return fail(`Terminal sessions are turned off on ${host.name}.`, "terminal");
  const checkoutId = workspace ? workspace.checkoutId : input.checkoutId;
  const checkout = checkoutId ? state.checkouts[checkoutId] : undefined;
  if (
    !checkout ||
    checkout.projectId !== project.id ||
    checkout.hostId !== host.id ||
    (!!project.catalog &&
      !Object.values(state.workspaces).some((w) => w.checkoutId === checkout.id && !w.archivedAt))
  ) {
    return fail("Prepare a checkout on this host before starting.", "prepare");
  }
  if (!workspace && input.branch !== null) {
    const problem = branchProblem(input.branch);
    if (problem) return fail(problem);
  }
  return null;
}

function useNewSessionForm(
  open: boolean,
  initialProjectId: string | null,
  scope: Scope | null,
  /** An explicit run location from the host filter. */
  preferHostId: string | null = null,
  target: LaunchTarget = {},
) {
  const allProjects = useProjects();
  const scopeProjectIds = scope && scope.mode === "all" ? scope.projectIds : null;
  const projects = useMemo(
    () => orderProjectsForScope(allProjects, scopeProjectIds),
    [allProjects, scopeProjectIds],
  );
  const issues = useSyncStore((s) => s.issues);
  const workspaces = useSyncStore((s) => s.workspaces);
  const sessions = useSyncStore((s) => s.sessions);
  const checkouts = useSyncStore((s) => s.checkouts);
  const profilesMap = useSyncStore((s) => s.profiles);
  const hosts = useSyncStore((s) => s.hosts);
  const projectsById = useSyncStore((s) => s.projects);
  const selectedProject = usePrefs((s) => s.selectedProjectId);
  const lastProject = usePrefs((s) => s.lastNewSessionProjectId);
  const profiles = useMemo(
    () => Object.values(profilesMap).sort((a, b) => a.name.localeCompare(b.name)),
    [profilesMap],
  );

  const [projectId, setProjectId] = useState("");
  const [chosenHostId, setHostId] = useState("");
  const [workspaceId, setWorkspaceId] = useState(NEW);
  const [checkoutId, setCheckoutId] = useState("");
  const [branch, setBranch] = useState("");
  const [branchTouched, setBranchTouched] = useState(false);
  const [base, setBase] = useState("");
  const [profileId, setProfileId] = useState("");
  const [prompt, setPromptState] = useState("");
  const [title, setTitle] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [another, setAnother] = useState(false);
  const setPrompt = (text: string) => {
    setPromptState(text);
    setDraftNow(LAUNCH_DRAFT, text);
  };

  const targeted = !!(target.hostId || target.checkoutId || target.workspaceId);
  const targetProjectId = targeted
    ? (initialProjectId ??
      workspaces[target.workspaceId ?? ""]?.projectId ??
      checkouts[target.checkoutId ?? ""]?.projectId ??
      null)
    : null;
  const targetKey = JSON.stringify([target.hostId, target.checkoutId, target.workspaceId]);
  const listed = projects.length > 0;

  // Defaults when the flow opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: initialize once per opening or request
  useEffect(() => {
    if (!open) return;
    setPromptState(loadDraft(LAUNCH_DRAFT));
    const initial = targeted ? targetProjectId : initialProjectId;
    const next = newSessionProject({
      initial,
      last: lastProject,
      selected: selectedProject,
      ordered: projects,
      scopeProjectIds,
    });
    // An explicit location never moves to another repository.
    setProjectId(targeted && next !== initial ? "" : next);
  }, [open, initialProjectId, targetKey, listed]);

  const project = projects.find((p) => p.id === projectId);
  const projectWorkspaces = useMemo(
    () => Object.values(workspaces).filter((w) => w.projectId === projectId && !w.archivedAt),
    [workspaces, projectId],
  );
  const projectCheckouts = useMemo(
    () =>
      Object.values(checkouts)
        .filter((c) => c.projectId === projectId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [checkouts, projectId],
  );
  const hostIds = useMemo(
    () => (project ? sessionHostIds(project, projectCheckouts, hosts) : []),
    [project, projectCheckouts, hosts],
  );
  const defaults = project
    ? newSessionDefaults(
        project,
        projectCheckouts,
        projectWorkspaces,
        hosts,
        preferHostId ?? undefined,
      )
    : null;
  const hostId = chosenHostId || defaults?.hostId || "";

  // Project-dependent defaults.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-default when the flow opens or the project changes
  useEffect(() => {
    if (!open || !project) return;
    if (targeted && project.id === targetProjectId) {
      const asked = target.workspaceId ? workspaces[target.workspaceId] : undefined;
      let checkout = target.checkoutId ?? asked?.checkoutId;
      const host =
        target.hostId ??
        asked?.hostId ??
        (checkout ? checkouts[checkout]?.hostId : undefined) ??
        defaults?.hostId ??
        "";
      const main = projectWorkspaces.find(
        (w) =>
          w.hostId === host && w.provenance === "main" && (!checkout || w.checkoutId === checkout),
      );
      checkout ??= main?.checkoutId ?? projectCheckouts.find((c) => c.hostId === host)?.id;
      setHostId(host);
      setWorkspaceId(target.workspaceId ?? main?.id ?? NEW);
      setCheckoutId(checkout ?? "");
    } else {
      setHostId(defaults?.hostId ?? "");
      setWorkspaceId(defaults?.workspaceId ?? NEW);
      setCheckoutId(defaults?.checkoutId ?? "");
    }
    setProfileId("");
    setBase("");
    setBranch("");
    setBranchTouched(false);
  }, [open, projectId, !!project, targetKey]);

  const changeHost = (id: string) => {
    if (!project) return;
    const d = newSessionDefaults(project, projectCheckouts, projectWorkspaces, hosts, id);
    setHostId(d.hostId);
    setWorkspaceId(d.workspaceId ?? NEW);
    setCheckoutId(d.checkoutId ?? "");
  };

  const hostWorkspaces = useMemo(
    () => projectWorkspaces.filter((w) => w.hostId === hostId).sort(compareWorkspaces),
    [projectWorkspaces, hostId],
  );
  const hostCheckouts = useMemo(
    () => projectCheckouts.filter((c) => c.hostId === hostId),
    [projectCheckouts, hostId],
  );
  const mode: "new" | "existing" = workspaceId === NEW ? "new" : "existing";
  const found = mode === "existing" ? workspaces[workspaceId] : undefined;
  const workspace =
    found && !found.archivedAt && found.projectId === projectId && found.hostId === hostId
      ? found
      : undefined;
  const issueOf = useMemo(() => issueLookup(Object.values(issues)), [issues]);
  /** The branch's primary session per workspace (only workspaces that have one). */
  const occupants = useMemo(() => {
    const by = new Map<string, Session[]>();
    for (const x of Object.values(sessions)) {
      if (x.archivedAt !== null || x.provenance === "subagent" || !x.workspaceId) continue;
      const list = by.get(x.workspaceId);
      if (list) list.push(x);
      else by.set(x.workspaceId, [x]);
    }
    const out = new Map<string, Session>();
    for (const [id, list] of by) {
      const p = primarySession(list);
      if (p) out.set(id, p);
    }
    return out;
  }, [sessions]);
  const occupant = workspace ? (occupants.get(workspace.id) ?? null) : null;
  // A new choice of workspace starts from opening its session again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the workspace changes
  useEffect(() => setAnother(false), [workspaceId]);
  const wantedCheckout = workspace?.checkoutId ?? checkoutId;
  const checkout = wantedCheckout
    ? hostCheckouts.find((c) => c.id === wantedCheckout)
    : hostCheckouts[0];
  const host = hosts[hostId];
  const suggested = useMemo(
    () =>
      uniqueBranch(
        branchFromPrompt(prompt),
        projectWorkspaces.map((w) => w.branch),
      ),
    [prompt, projectWorkspaces],
  );
  const effectiveBranch = branchTouched ? branch : suggested;

  const needsCheckout =
    !checkout || (!!project?.catalog && !hostWorkspaces.some((w) => w.checkoutId === checkout.id));
  const state = { projects: projectsById, hosts, checkouts, workspaces };
  const location = { projectId, hostId, checkoutId: checkout?.id ?? null };
  // Issue launches: the server chooses the worktree, so only the location is checked.
  const placement = launchPrecondition(state, { ...location, workspaceId: null, branch: null });
  const direct = launchPrecondition(state, {
    ...location,
    workspaceId: mode === "existing" ? workspaceId : null,
    branch: mode === "new" ? effectiveBranch : null,
  });

  let summary: { text: string; path: string } | null = null;
  if (workspace) {
    summary = {
      text: `${workspaceLabel(workspace)} on ${host?.name ?? "unknown host"}`,
      path: workspace.path,
    };
  } else if (mode === "new" && checkout) {
    summary = {
      text: `New worktree ${effectiveBranch.trim()} from ${base.trim() || checkout.defaultBranch} on ${host?.name ?? "unknown host"}`,
      path: worktreePath(checkout.path, effectiveBranch, project?.worktreeDir),
    };
  }

  return {
    projects,
    profiles,
    hosts,
    project,
    projectId,
    setProjectId,
    hostId,
    hostIds: hostId && project && !hostIds.includes(hostId) ? [...hostIds, hostId] : hostIds,
    changeHost,
    workspaceId,
    setWorkspaceId,
    hostWorkspaces,
    hostCheckouts,
    setCheckoutId,
    mode,
    workspace,
    issueOf,
    occupants,
    occupant,
    another,
    setAnother,
    checkout,
    host,
    branch,
    setBranch,
    branchTouched,
    setBranchTouched,
    base,
    setBase,
    profileId,
    setProfileId,
    prompt,
    setPrompt,
    title,
    setTitle,
    advancedOpen,
    setAdvancedOpen,
    suggested,
    effectiveBranch,
    needsCheckout,
    placement,
    direct,
    summary,
    reset: () => {
      setPrompt("");
      setTitle("");
      setBranch("");
      setBranchTouched(false);
      setBase("");
      setAdvancedOpen(false);
    },
  };
}

/** The model a profile resolves to; anything it leaves unset is the host's Pi setting. */
function modelSummary(profile: Profile | null): string {
  const model = profile?.model
    ? [profile.provider, profile.model].filter(Boolean).join("/")
    : "Pi's default model";
  return `Model: ${model}${profile?.thinking ? `, ${profile.thinking} thinking` : ""}`;
}

/**
 * New session: where (project, host, working directory), what (message or issue), start.
 * Everything else is under Options. A dialog on desktop, one full-height sheet on mobile.
 * Creating posts `/api/sessions` and opens the session at once; the session view
 * shows its starting progress until Pi is ready.
 */
const MODE_CHIP =
  "tap inline-flex h-8 items-center rounded-full px-3 text-subhead font-medium transition-colors disabled:opacity-55";

export function NewSessionFlow({
  open,
  onClose,
  onCreated,
  mobile,
  projectId = null,
  hostId,
  checkoutId,
  workspaceId,
  initialMode,
  initialIssue,
  browseRepository,
  pane,
  page,
  quiet,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (sessionId: string) => void;
  mobile: boolean;
  projectId?: string | null;
  /** An explicit location: the sheet starts there and never moves to another one by itself. */
  hostId?: string | undefined;
  checkoutId?: string | undefined;
  workspaceId?: string | undefined;
  initialMode?: "prompt" | "issue";
  initialIssue?: IssueLocator;
  browseRepository?: boolean;
  /** Desktop: fill the conversation's place instead of opening over it. */
  pane?: boolean;
  /** The native app: a screen of its own, under the app's bars. */
  page?: boolean;
  /** Shown without being asked for (the wide start screen): it takes no focus on its own. */
  quiet?: boolean;
}) {
  const id = useId();
  const [selectedScope] = useSelectedScope();
  const knownScopes = useSyncStore((st) => st.scopes);
  const issues = useSyncStore((st) => st.issues);
  const scope = (selectedScope ? knownScopes[selectedScope] : null) ?? null;
  const hostsById = useSyncStore((st) => st.hosts);
  const [storedWhere] = useSelectedWhere();
  const where = effectiveWhere(storedWhere, hostsById);
  const f = useNewSessionForm(open, projectId, scope, where?.kind === "host" ? where.id : null, {
    hostId,
    checkoutId,
    workspaceId,
  });
  const targeted = !!(hostId || checkoutId || workspaceId);
  /** A request that may or may not have reached the server. */
  const uncertain = useRef<{ checkoutId: string; branch: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [preparingCheckout, setPreparingCheckout] = useState(false);
  const inFlight = useRef(false);
  const submission = useRef<{ key: string; requestId: string } | null>(null);
  const promptProject = useRef<string | null>(null);
  const issueBack = useRef<HTMLButtonElement>(null);
  const issueOrigin = useRef<HTMLElement | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [storedMode, setStoredMode] = useFilter<"prompt" | "issue">("new-session-mode", "prompt");
  const [launchMode, setLaunchMode] = useState<"prompt" | "issue">("prompt");
  const [issueId, setIssueId] = useState<string | null>(null);
  const [repositoryId, setRepositoryId] = useState<string | null>(null);
  const [explicitProjectId, setExplicitProjectId] = useState<string | null>(null);
  const [trackedPreview, setTrackedPreview] = useState(false);
  const [query, setQuery] = useState("");
  const [subset, setSubset] = useState<"notStarted" | "all">("notStarted");
  const [sort, setSort] = useFilter<"number" | "priority">("discovery-sort", "number");
  const [instruction, setInstruction] = useState("");
  const [overrideDestination, setOverrideDestination] = useState(false);
  const projectsById = useSyncStore((s) => s.projects);
  const checkouts = useSyncStore((s) => s.checkouts);
  const hydrated = useSyncStore((s) => s.hydrated);
  const context = discoveryContext(scope, f.projects);
  const issueProjectId = explicitProjectId ?? repositoryId ?? context.fixedProjectId;
  const inventory = useIssueInventory({
    enabled: open && hydrated && launchMode === "issue",
    scope,
    projectId: repositoryId,
    entry: explicitProjectId ? { kind: "repository", projectId: explicitProjectId } : undefined,
    forceTracked: trackedPreview,
    query,
    subset,
    sort,
  });
  const selectedIssue = inventory.allItems.find((item) => item.id === issueId);
  const action = selectedIssue
    ? issueAction(selectedIssue, {
        instruction,
        hostId: f.hostId,
        profileId: f.profileId,
        hosts: hostsById,
        checkouts,
        scopes: knownScopes,
        projects: projectsById,
      })
    : null;
  const issueCollision =
    !!selectedIssue?.sessionId &&
    !!instruction.trim() &&
    !!loadDraft(selectedIssue.sessionId).trim();

  // Initialize only on opening or a new route request, not when preferences change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: opening is the boundary
  useEffect(() => {
    if (!open) return;
    promptProject.current = null;
    issueOrigin.current = null;
    setLaunchMode(initialMode ?? (targeted ? "prompt" : storedMode));
    setIssueId(initialIssue ? issueLocatorKey(initialIssue) : null);
    setTrackedPreview(initialIssue?.kind === "tracked");
    setRepositoryId(
      !initialIssue &&
        projectId &&
        (!scope ||
          (scope.mode !== "pinned" &&
            (scope.projectIds === null || scope.projectIds.includes(projectId))))
        ? projectId
        : null,
    );
    setExplicitProjectId(
      initialIssue?.kind === "repository"
        ? initialIssue.projectId
        : browseRepository
          ? projectId
          : null,
    );
    setQuery("");
    setSubset(initialIssue ? "all" : "notStarted");
    setInstruction("");
    setOverrideDestination(
      !!projectId && !!context.fixedProjectId && projectId !== context.fixedProjectId,
    );
  }, [
    open,
    initialMode,
    initialIssue,
    browseRepository,
    projectId,
    hostId,
    checkoutId,
    workspaceId,
    selectedScope,
  ]);

  useEffect(() => {
    if (!open) {
      setError(null);
      setSubmitting(false);
    }
  }, [open]);

  useEffect(() => {
    if (
      open &&
      launchMode === "issue" &&
      hydrated &&
      !inventory.loading &&
      issueId &&
      !selectedIssue
    ) {
      setIssueId(null);
      setTrackedPreview(false);
      setInstruction("");
      toast.error("That issue is no longer available in this scope.");
    }
  }, [open, launchMode, hydrated, inventory.loading, issueId, selectedIssue]);

  const inspectedId = selectedIssue?.id;
  useEffect(() => {
    if (!open || launchMode !== "issue") return;
    if (inspectedId) issueBack.current?.focus();
    else issueOrigin.current?.focus();
  }, [open, launchMode, inspectedId]);

  // A selected issue determines the launch destination, independently of workspace resets.
  useEffect(() => {
    if (
      open &&
      launchMode === "issue" &&
      selectedIssue &&
      f.projectId !== selectedIssue.projectId
    ) {
      if (!promptProject.current && f.projectId) promptProject.current = f.projectId;
      f.setProjectId(selectedIssue.projectId);
    }
  }, [open, launchMode, selectedIssue, f.projectId, f.setProjectId]);

  // The worktree of an unanswered request appeared: select it, so it is opened, not made twice.
  const arrived = f.hostWorkspaces.find(
    (w) => w.checkoutId === uncertain.current?.checkoutId && w.branch === uncertain.current?.branch,
  );
  useEffect(() => {
    if (!arrived || !uncertain.current) return;
    uncertain.current = null;
    f.setWorkspaceId(arrived.id);
  }, [arrived, f.setWorkspaceId]);

  const reuse = !!f.occupant && !f.another;
  const issueSet = useMemo(
    () => (scope ? issueBranchSet(scope, Object.values(issues)) : null),
    [scope, issues],
  );
  const linked =
    f.mode === "existing" &&
    !!f.workspace &&
    !!issueSet &&
    issueBranchSetHas(issueSet, f.workspace);
  const leaves =
    !!scope &&
    !!issueSet &&
    !reuse &&
    !linked &&
    (scope.projectIds === null || scope.projectIds.includes(f.projectId));
  const create = async () => {
    if (inFlight.current || preparingCheckout) return;
    if (launchMode === "issue") {
      const state = useSyncStore.getState();
      const freshScope = selectedScope ? state.scopes[selectedScope] : null;
      if (currentScopeId() !== selectedScope || (selectedScope && !freshScope) || !issueId) return;
      const fresh = inventory.currentItem(issueId, freshScope ?? null);
      if (!fresh) return;
      if (fresh.sessionId) {
        if (instruction.trim() && loadDraft(fresh.sessionId).trim()) return;
        if (instruction.trim()) setDraftNow(fresh.sessionId, instruction);
        setInstruction("");
        onCreated(fresh.sessionId);
        return;
      }
      if (issueProblem || f.projectId !== fresh.projectId) return;
      const freshAction = issueAction(fresh, {
        instruction,
        hostId: f.hostId,
        profileId: f.profileId,
        hosts: state.hosts,
        checkouts: state.checkouts,
        scopes: state.scopes,
        projects: state.projects,
      });
      if (freshAction.kind !== "start") return;
      inFlight.current = true;
      setSubmitting(true);
      setError(null);
      try {
        const result = await openIssue(freshAction.locator, freshAction.request);
        rememberIssueSession(fresh, result.session);
        if (result.created) rememberInitialPrompt(result.session.id, instruction);
        else if (instruction.trim()) {
          if (loadDraft(result.session.id).trim()) {
            setError(
              new Error(
                "An existing session has a draft. Copy or clear your instruction before opening it.",
              ),
            );
            return;
          }
          setDraftNow(result.session.id, instruction);
        }
        setInstruction("");
        onCreated(result.session.id);
      } catch (e) {
        setError(e);
        if (
          fresh.locator.kind === "repository" &&
          isApiError(e) &&
          (e.status === 409 || e.status === 404)
        ) {
          inventory.refresh?.();
        }
      } finally {
        inFlight.current = false;
        setSubmitting(false);
      }
      return;
    }
    if (reuse && f.occupant) {
      // The prompt waits in the existing session's composer instead of starting a new one.
      const id = f.occupant.id;
      const taken = !!loadDraft(id).trim();
      if (f.prompt.trim() && !taken) setDraftNow(id, f.prompt);
      // With a draft already there, keep this one for the next launch.
      if (!taken) f.reset();
      onCreated(id);
      return;
    }
    const newBranch = f.effectiveBranch.trim();
    const targetCheckout = f.checkout?.id ?? "";
    // Checked again against what is synced right now.
    const failed = launchPrecondition(useSyncStore.getState(), {
      projectId: f.projectId,
      hostId: f.hostId,
      checkoutId: f.checkout?.id ?? null,
      workspaceId: f.mode === "existing" ? f.workspaceId : null,
      branch: f.mode === "new" ? f.effectiveBranch : null,
    });
    if (failed) {
      setError(new Error(failed.message));
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const body: CreateSessionBody = {
        projectId: f.projectId,
        workspace:
          f.mode === "existing"
            ? { existingId: f.workspaceId }
            : {
                checkoutId: targetCheckout,
                newBranch,
                base: f.base.trim() || null,
              },
        profileId: f.profileId || null,
        prompt: f.prompt,
        ...(f.title.trim() ? { title: f.title.trim() } : {}),
      };
      const key = JSON.stringify(body);
      if (submission.current?.key !== key) submission.current = { key, requestId: newId("ses") };
      const s = await codeApi.createSession({ ...body, requestId: submission.current.requestId });
      submission.current = null;
      useSyncStore.getState().upsertSessionIfMissing(s);
      rememberInitialPrompt(s.id, f.prompt);
      usePrefs.getState().set("lastNewSessionProjectId", f.projectId);
      uncertain.current = null;
      f.reset();
      onCreated(s.id);
    } catch (e) {
      setError(e);
      if (f.mode === "new" && (!isApiError(e) || e.status === 0 || e.status >= 500)) {
        // Keep the submitted branch: a retry must not suggest a second one.
        uncertain.current = { checkoutId: targetCheckout, branch: newBranch };
        f.setBranch(newBranch);
        f.setBranchTouched(true);
      }
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void create();
    }
  };
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  const shortcut = mac ? "⌘ Enter" : "Ctrl+Enter";
  const defaultProfile = f.profiles.find((p) => p.id === f.project?.defaultProfileId);

  const errorBox =
    error !== null ? (
      <ErrorState
        compact
        title="Could not create the session"
        error={errorMessage(error)}
        {...(launchMode === "prompt" ? { onRetry: () => void create() } : {})}
      />
    ) : null;

  const promptBody =
    f.projects.length === 0 ? (
      <p className="text-sm text-muted">
        Connect GitHub in <TextLink to="/settings/projects">Settings › Projects</TextLink> to select
        repositories.
      </p>
    ) : (
      <form
        className="flex min-w-0 flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
        onKeyDown={onKeyDown}
      >
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would restyle the chip row */}
        <div role="group" aria-label="Where" className="flex min-w-0 flex-wrap items-center gap-2">
          {context.fixedProjectId && !overrideDestination ? (
            <>
              <span className="text-sm">
                {scope?.name}
                {scope && f.project && scope.name.toLowerCase() !== f.project.name.toLowerCase()
                  ? ` · ${f.project.name}`
                  : ""}
              </span>
              <button
                type="button"
                className="text-sm text-accent"
                disabled={preparingCheckout}
                onClick={() => setOverrideDestination(true)}
              >
                Choose a different repository
              </button>
            </>
          ) : (
            <ProjectPicker
              projects={f.projects}
              value={f.projectId}
              onChange={f.setProjectId}
              disabled={preparingCheckout}
            />
          )}
          {(f.hostIds.length > 1 || (!!f.project?.catalog && f.hostIds.length > 0)) && (
            <>
              <label htmlFor={`${id}-host`} className="sr-only">
                Host
              </label>
              <select
                id={`${id}-host`}
                className={CHIP_SELECT}
                value={f.hostId}
                disabled={preparingCheckout}
                onChange={(e) => f.changeHost(e.target.value)}
              >
                {f.hostIds.map((h) => (
                  <option key={h} value={h}>
                    {f.hosts[h]?.name ?? "Removed host"}
                    {hostOnline(f.hosts[h]) ? "" : " (offline)"}
                  </option>
                ))}
              </select>
            </>
          )}
          <label htmlFor={`${id}-ws`} className="sr-only">
            Workspace
          </label>
          <select
            id={`${id}-ws`}
            className={CHIP_SELECT}
            value={f.workspaceId}
            onChange={(e) => f.setWorkspaceId(e.target.value)}
          >
            {f.workspaceId !== NEW && !f.workspace && (
              <option value={f.workspaceId} disabled>
                Worktree no longer available
              </option>
            )}
            {f.hostWorkspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {workspaceLabel(w)}
                {w.provenance === "main" ? " (main checkout)" : ""}
                {f.occupants.has(w.id) ? " · has a session" : ""}
                {(() => {
                  const i = f.issueOf(w);
                  return i ? ` · #${i.number}` : "";
                })()}
              </option>
            ))}
            <option value={NEW} disabled={f.hostCheckouts.length === 0}>
              New worktree…
            </option>
          </select>
        </div>
        {f.summary && (
          <p
            data-testid="new-session-summary"
            className="flex min-w-0 items-center gap-1.5 text-xs text-muted"
            title={f.summary.path}
          >
            <GitBranch aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">
              {f.summary.text} · <span className="font-mono">{f.summary.path}</span>
            </span>
          </p>
        )}
        <label
          htmlFor={`${id}-prompt`}
          className={pane ? "text-xl font-semibold tracking-tight" : "text-base font-medium"}
        >
          What should Pi do? <span className="text-sm font-normal text-muted">(optional)</span>
        </label>
        <TextArea
          id={`${id}-prompt`}
          autoFocus={!quiet}
          minRows={mobile ? 6 : 5}
          maxHeight="40vh"
          value={f.prompt}
          onChange={(e) => f.setPrompt(e.target.value)}
          placeholder="Describe the task. Leave empty to start Pi without a prompt."
        />
        {f.occupant && (
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <p className="text-muted">
              This branch already has a session:{" "}
              <span className="text-text">{f.occupant.title}</span>.
            </p>
            <Checkbox
              data-testid="another-session"
              label="Start another session in this branch"
              checked={f.another}
              onChange={f.setAnother}
            />
          </div>
        )}
        {f.mode === "new" && (
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <Field
              label="Branch"
              id={`${id}-branch`}
              hint={
                <>
                  {branchProblem(f.effectiveBranch) ??
                    (f.branchTouched && f.branch !== f.suggested
                      ? "Custom branch name."
                      : "Suggested from the prompt.")}
                  {f.branchTouched && f.branch !== f.suggested && (
                    <>
                      {" "}
                      <button
                        type="button"
                        className="font-medium text-accent"
                        onClick={() => {
                          f.setBranch("");
                          f.setBranchTouched(false);
                        }}
                      >
                        Use suggested name
                      </button>
                    </>
                  )}
                </>
              }
            >
              <TextInput
                id={`${id}-branch`}
                value={f.effectiveBranch}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => {
                  f.setBranch(e.target.value);
                  f.setBranchTouched(true);
                }}
              />
            </Field>
            <Field
              label="Base branch"
              id={`${id}-base`}
              hint={`Defaults to ${f.checkout?.defaultBranch ?? "the default branch"}.`}
            >
              <TextInput
                id={`${id}-base`}
                value={f.base}
                placeholder={f.checkout?.defaultBranch ?? "main"}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => f.setBase(e.target.value)}
              />
            </Field>
          </div>
        )}
        <div>
          <button
            type="button"
            aria-expanded={f.advancedOpen}
            aria-controls={`${id}-adv`}
            onClick={() => f.setAdvancedOpen(!f.advancedOpen)}
            className="tap inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-text"
          >
            {f.advancedOpen ? (
              <ChevronDown aria-hidden className="size-4" />
            ) : (
              <ChevronRight aria-hidden className="size-4" />
            )}
            Options
          </button>
          {f.advancedOpen && (
            <div id={`${id}-adv`} className="mt-2 flex min-w-0 flex-col gap-3">
              {f.profiles.length > 0 && (
                <Field label="Pi profile" id={`${id}-profile`}>
                  <Select
                    id={`${id}-profile`}
                    disabled={reuse}
                    value={f.profileId}
                    onChange={(e) => f.setProfileId(e.target.value)}
                  >
                    <option value="">
                      {defaultProfile ? `${defaultProfile.name} (project default)` : "Pi defaults"}
                    </option>
                    {f.profiles
                      .filter((p) => p.id !== f.project?.defaultProfileId)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </Select>
                </Field>
              )}
              <p data-testid="new-session-model" className="text-xs text-muted">
                {modelSummary(
                  f.profiles.find((p) => p.id === f.profileId) ?? defaultProfile ?? null,
                )}
              </p>
              <Field label="Session title" optional id={`${id}-title`}>
                <TextInput
                  id={`${id}-title`}
                  disabled={reuse}
                  value={f.title}
                  placeholder="Named from the prompt"
                  onChange={(e) => f.setTitle(e.target.value)}
                />
              </Field>
              {f.mode === "new" && f.hostCheckouts.length > 1 && (
                <Field label="Checkout" id={`${id}-checkout`}>
                  <Select
                    id={`${id}-checkout`}
                    value={f.checkout?.id ?? ""}
                    onChange={(e) => f.setCheckoutId(e.target.value)}
                  >
                    {f.hostCheckouts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.path}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </div>
          )}
        </div>
        {where && f.hostId && (where.kind === "client" || where.id !== f.hostId) && (
          <p data-testid="new-session-where" className="text-xs text-muted">
            {where.kind === "client"
              ? `This new session won’t run in ${whereLabel(where, hostsById)}. Clear the run location filter to see it.`
              : `This new session won’t run on ${whereLabel(where, hostsById)}. Clear the run location filter to see it.`}
          </p>
        )}
        {leaves && scope && (
          <p data-testid="new-session-leaves" className="text-xs text-muted">
            This session has no issue: it leaves {scope.name} when it stops.{" "}
            {Object.values(issues).some(
              (item) =>
                item.scopeId === scope.id && item.projectId === f.projectId && issueUnstarted(item),
            )
              ? "To keep it, choose From an issue."
              : "Pin it from its menu to keep it."}
          </p>
        )}
        {errorBox}
      </form>
    );

  const issueProblem = !selectedIssue
    ? "Choose an issue."
    : selectedIssue.sessionId
      ? null
      : action?.kind === "none"
        ? action.label
        : selectedIssue.locator.kind === "repository" && inventory.loading
          ? "Refreshing repository issues…"
          : !f.project || f.projectId !== selectedIssue.projectId
            ? "Choose a project."
            : (f.placement?.message ?? null);
  const directProblem = reuse ? null : f.direct;
  const problem = launchMode === "issue" ? issueProblem : (directProblem?.message ?? null);
  const failing =
    launchMode === "issue"
      ? selectedIssue && !selectedIssue.sessionId && issueProblem === f.placement?.message
        ? f.placement
        : null
      : directProblem;
  // One way out per failed precondition. A catalog checkout is prepared right in the sheet.
  const recovery =
    failing?.recovery === "connect"
      ? { to: "/settings/hosts", label: "Connect host" }
      : failing?.recovery === "update"
        ? { to: "/settings/hosts", label: "Update PiFi host" }
        : failing?.recovery === "terminal"
          ? { to: "/settings/hosts", label: "Enable terminal sessions" }
          : failing?.recovery === "prepare" && f.project?.catalog?.state !== "listed"
            ? {
                to: `/settings/projects/${encodeURIComponent(f.projectId)}`,
                label: "Prepare checkout",
              }
            : null;
  const repoMode = inventory.kind === "repository";
  const searchLabel = repoMode ? "Search repository issues" : "Search tracked issues";
  const entryProject = projectsById[explicitProjectId ?? projectId ?? ""];
  const explicitBrowse = entryProject && githubRepository(entryProject);
  const close = () => {
    if (!inFlight.current && !preparingCheckout) onClose();
  };
  const changeMode = (mode: "prompt" | "issue") => {
    if (inFlight.current || preparingCheckout || mode === launchMode) return;
    if (mode === "issue") promptProject.current = f.projectId;
    else if (promptProject.current) f.setProjectId(promptProject.current);
    setLaunchMode(mode);
    setStoredMode(mode);
    setError(null);
  };
  const body = (
    <div className="space-y-4">
      <fieldset
        aria-label="New session mode"
        className="flex gap-1.5 phone:gap-0 phone:rounded-[18px] phone:bg-surface-2 phone:p-[3px]"
      >
        {(
          [
            ["prompt", "Write a prompt"],
            ["issue", "From an issue"],
          ] as const
        ).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            aria-pressed={launchMode === mode}
            disabled={preparingCheckout}
            onClick={() => changeMode(mode)}
            className={cn(
              MODE_CHIP,
              "phone:h-[1.875rem] phone:flex-1 phone:justify-center phone:rounded-[15px]",
              launchMode === mode
                ? "bg-text text-bg phone:bg-surface-3 phone:text-text"
                : "bg-surface-2 text-muted hover:text-text phone:bg-transparent phone:text-text",
            )}
          >
            {label}
          </button>
        ))}
      </fieldset>
      {launchMode === "prompt" ? (
        promptBody
      ) : (
        <form className="space-y-3" onSubmit={(e) => e.preventDefault()}>
          <div hidden={!!selectedIssue} className="space-y-3">
            {explicitProjectId ? (
              <div className="space-y-1 text-sm">
                <p>Repository: {entryProject?.name ?? "Unavailable project"}</p>
                <button
                  type="button"
                  className="text-accent"
                  onClick={() => {
                    setExplicitProjectId(null);
                    setIssueId(null);
                    setError(null);
                  }}
                >
                  {scope ? `Return to ${scope.name}` : "Choose another repository"}
                </button>
              </div>
            ) : null}
            {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would restyle the chip row */}
            <div
              role="group"
              aria-label="Issue filters"
              className="flex min-w-0 flex-wrap items-center gap-2"
            >
              {!explicitProjectId && (
                <ScopeRepository
                  scope={scope}
                  projects={f.projects}
                  projectId={repositoryId}
                  selectClassName={CHIP_SELECT}
                  onProjectChange={(value) => {
                    setRepositoryId(value);
                    setIssueId(null);
                    setInstruction("");
                  }}
                />
              )}
              <label htmlFor={`${id}-subset`} className="sr-only">
                Show
              </label>
              <select
                id={`${id}-subset`}
                className={CHIP_SELECT}
                value={subset}
                onChange={(e) => setSubset(e.target.value as "notStarted" | "all")}
              >
                <option value="notStarted">Not started</option>
                <option value="all">{repoMode ? "All open issues" : "All tracked issues"}</option>
              </select>
              {!repoMode && (
                <>
                  <label htmlFor={`${id}-sort`} className="sr-only">
                    Sort
                  </label>
                  <select
                    id={`${id}-sort`}
                    className={CHIP_SELECT}
                    value={sort}
                    onChange={(e) => setSort(e.target.value as "number" | "priority")}
                  >
                    <option value="number">By repository and number</option>
                    <option value="priority">By source priority</option>
                  </select>
                </>
              )}
            </div>
            {explicitBrowse && !explicitProjectId && !repoMode && (
              <button
                type="button"
                className="text-sm text-accent"
                onClick={() => {
                  setExplicitProjectId(entryProject.id);
                  setIssueId(null);
                  setTrackedPreview(false);
                  setError(null);
                }}
              >
                Browse repository issues
              </button>
            )}
            <TextInput
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <InventoryStatus inventory={inventory} />
            {inventory.items.length ? (
              <IssueList
                label={repoMode ? "Repository issues" : "Tracked issues"}
                items={inventory.items}
                selectedId={issueId}
                onInspect={(id) => {
                  issueOrigin.current =
                    document.activeElement instanceof HTMLElement ? document.activeElement : null;
                  setIssueId(id);
                  setInstruction("");
                  setError(null);
                }}
                showRepo={!issueProjectId}
              />
            ) : (
              <InventoryEmpty
                inventory={inventory}
                filtered={
                  !!query.trim() || (subset === "notStarted" && inventory.allItems.length > 0)
                }
                onNavigate={close}
              />
            )}
            <InventoryMore inventory={inventory} />
          </div>
          {selectedIssue && (
            <>
              <Button
                ref={issueBack}
                type="button"
                size="sm"
                variant="ghost"
                disabled={submitting || preparingCheckout}
                onClick={() => {
                  setIssueId(null);
                  setTrackedPreview(false);
                  setInstruction("");
                  setError(null);
                }}
              >
                Back to issues
              </Button>
              {repoMode && inventory.error != null && <InventoryStatus inventory={inventory} />}
              <IssuePreview
                locator={selectedIssue.locator}
                issue={selectedIssue.issue}
                branchName={selectedIssue.branchName}
                sessionId={selectedIssue.sessionId}
              />
              <p className="text-xs text-muted">{action?.consequences.join(" · ")}</p>
              <label className="block text-sm" htmlFor={`${id}-instruction`}>
                Optional instruction{" "}
                <TextArea
                  id={`${id}-instruction`}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  minRows={3}
                />
              </label>
              {issueCollision && (
                <p role="alert" className="text-sm text-warning">
                  This session already has a draft. Copy or clear your instruction before opening
                  it.
                </p>
              )}
              {!selectedIssue.sessionId && (
                <div className="flex flex-wrap gap-2">
                  {(f.hostIds.length > 1 || (!!f.project?.catalog && f.hostIds.length > 0)) && (
                    <label className="text-sm" htmlFor={`${id}-issue-host`}>
                      Host{" "}
                      <Select
                        id={`${id}-issue-host`}
                        value={f.hostId}
                        disabled={preparingCheckout}
                        onChange={(e) => f.changeHost(e.target.value)}
                      >
                        {f.hostIds.map((host) => (
                          <option key={host} value={host}>
                            {f.hosts[host]?.name ?? "Removed host"}
                            {hostOnline(f.hosts[host]) ? "" : " (offline)"}
                          </option>
                        ))}
                      </Select>
                    </label>
                  )}
                  {f.profiles.length > 0 && (
                    <label className="text-sm" htmlFor={`${id}-issue-profile`}>
                      Pi profile{" "}
                      <Select
                        id={`${id}-issue-profile`}
                        value={f.profileId}
                        onChange={(e) => f.setProfileId(e.target.value)}
                      >
                        <option value="">Project default</option>
                        {f.profiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </Select>
                    </label>
                  )}
                </div>
              )}
            </>
          )}
          {errorBox}
        </form>
      )}
      {f.project?.catalog?.state === "listed" &&
        (f.needsCheckout || preparingCheckout) &&
        (launchMode === "prompt" ||
          (!!selectedIssue &&
            selectedIssue.projectId === f.projectId &&
            !selectedIssue.sessionId &&
            !selectedIssue.merged)) && (
          <CheckoutPrepare
            key={JSON.stringify([f.project.id, f.hostId])}
            project={f.project}
            host={f.host}
            hasCheckout={!!f.checkout}
            attachFallback
            onBusyChange={setPreparingCheckout}
          />
        )}
    </div>
  );

  const footer = (
    <>
      {problem ? (
        <p
          role="status"
          aria-live="polite"
          className="mr-auto flex min-w-0 flex-1 basis-full items-start gap-1 text-xs text-muted sm:basis-auto"
        >
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
          <span>
            {problem}
            {recovery && (
              <>
                {" "}
                <TextLink to={recovery.to} target="_blank" rel="noreferrer">
                  {recovery.label}
                </TextLink>
              </>
            )}
          </span>
        </p>
      ) : !mobile && launchMode === "prompt" ? (
        <span className="mr-auto text-xs text-subtle">
          {shortcut} to {reuse ? "open" : "start"}
        </span>
      ) : null}
      <Button onClick={close} disabled={submitting || preparingCheckout}>
        Cancel
      </Button>
      <Button
        variant="primary"
        busy={submitting}
        disabled={!!problem || preparingCheckout || (launchMode === "issue" && issueCollision)}
        onClick={() => void create()}
      >
        {launchMode === "issue"
          ? action?.kind === "open" || action?.kind === "start"
            ? action.label
            : "Start session"
          : reuse
            ? "Open session"
            : "Start session"}
      </Button>
    </>
  );

  if (!mobile && pane) {
    const busy = submitting || preparingCheckout;
    // A new session is a conversation that has not started: it takes the conversation's place,
    // with the list still beside it, instead of a window over the work.
    return (
      <section
        // Shown unasked (the start screen), it is the page's content, not a dialog over it.
        {...(quiet ? { role: "region" } : { role: "dialog", "aria-modal": false })}
        aria-label="New session"
        className="pifi-fade-in absolute inset-0 z-10 flex min-w-0 flex-col bg-bg"
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.defaultPrevented || busy) return;
          e.stopPropagation();
          close();
        }}
      >
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold">New session</h1>
          <IconButton
            label="Close"
            icon={<X className="size-4" />}
            disabled={busy}
            onClick={close}
          />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto w-full max-w-[80ch] px-6 pt-6 pb-6">
            {body}
            {/* The actions end the form, where the eye already is, not the far edge of the pane. */}
            <div className="mt-5 flex flex-wrap items-center justify-end gap-2">{footer}</div>
          </div>
        </div>
      </section>
    );
  }
  if (page) {
    return (
      <Screen
        title="New session"
        bottomBar={
          <div className="flex flex-wrap items-center justify-end gap-2 px-screen py-2">
            {footer}
          </div>
        }
      >
        <div className="px-screen py-3">{body}</div>
      </Screen>
    );
  }
  if (!mobile) {
    return (
      <Dialog
        open={open}
        onClose={close}
        title="New session"
        dismissOnBackdrop={!submitting && !preparingCheckout}
        className="max-w-xl"
        footer={footer}
      >
        {body}
      </Dialog>
    );
  }
  return (
    <Sheet
      fullHeight
      open={open}
      onClose={close}
      title="New session"
      dismissOnBackdrop={!submitting && !preparingCheckout}
      footer={footer}
    >
      {body}
    </Sheet>
  );
}
