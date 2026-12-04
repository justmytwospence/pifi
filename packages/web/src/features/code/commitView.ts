import { type GraphCommit, type GraphResult, parseRepoIdentity } from "@pifi/protocol";

export interface RefChip {
  label: string;
  kind: "head" | "branch" | "remote" | "tag";
  /** A local branch and its remote counterpart point at the same commit. */
  synced: boolean;
}

/**
 * Chips for one commit: the checked-out branch first; a local branch and `<remote>/<same name>`
 * at the same commit become one chip; then other branches, remotes and tags.
 */
export function refChips(sha: string, graph: GraphResult): RefChip[] {
  const here = graph.refs.filter((r) => r.sha === sha);
  const locals = here.filter((r) => r.kind === "branch");
  const remotes = here.filter((r) => r.kind === "remote");
  const consumed = new Set<string>();
  const chips: RefChip[] = [];
  const syncedWith = (name: string) =>
    remotes.find((r) => r.name.slice(r.name.indexOf("/") + 1) === name);
  const add = (name: string, kind: RefChip["kind"]) => {
    const twin = syncedWith(name);
    if (twin) consumed.add(twin.name);
    chips.push({ label: name, kind, synced: !!twin });
  };
  const head = graph.head.branch;
  if (head && graph.head.sha === sha) add(head, "head");
  for (const r of locals)
    if (!(head && graph.head.sha === sha && r.name === head)) add(r.name, "branch");
  for (const r of remotes)
    if (!consumed.has(r.name)) chips.push({ label: r.name, kind: "remote", synced: false });
  for (const r of here)
    if (r.kind === "tag") chips.push({ label: r.name, kind: "tag", synced: false });
  return chips;
}

/** The commit's page on the forge, from the project's canonical repository identity. */
export function commitUrl(
  repoIdentity: string | undefined,
  sha: string,
): { url: string; authority: string } | null {
  const id = repoIdentity ? parseRepoIdentity(repoIdentity) : null;
  if (!id) return null;
  return { url: `https://${id.authority}/${id.repository}/commit/${sha}`, authority: id.authority };
}

const mainline = (c: GraphCommit) => (c.parents.length > 1 ? " -m 1" : "");

export function revertPrompt(c: GraphCommit): string {
  return `Revert commit ${c.sha} ("${c.subject}") on this branch with \`git revert --no-edit${mainline(c)} ${c.sha}\`. If it conflicts, stop and tell me which files conflict.`;
}

export function cherryPickPrompt(c: GraphCommit): string {
  return `Cherry-pick commit ${c.sha} ("${c.subject}") onto this branch with \`git cherry-pick -x${mainline(c)} ${c.sha}\`. If it conflicts, stop and tell me which files conflict.`;
}

export function upstreamText(u: GraphResult["upstream"]): string {
  if (!u) return "No upstream";
  if (u.ahead === 0 && u.behind === 0) return `${u.name}, up to date`;
  const parts = [];
  if (u.ahead > 0) parts.push(`${u.ahead} ahead`);
  if (u.behind > 0) parts.push(`${u.behind} behind`);
  return `${u.name}, ${parts.join(", ")}`;
}
