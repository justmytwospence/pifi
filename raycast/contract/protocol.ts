/**
 * Compile-time contract between the extension's hand-written slice of the REST protocol
 * (src/lib/types.ts) and @pifi/protocol: every protocol type must still be assignable to the
 * extension's copy. Checked by `npm run contract` (CI's raycast job), never bundled: the
 * extension itself stays a standalone npm project without workspace dependencies.
 */
import type * as P from "../../packages/protocol/src/index.ts";
import type * as R from "../src/lib/types.ts";

type Assignable<From, To> = [From] extends [To] ? true : false;
type Expect<T extends true> = T;

export type Contract = [
  Expect<Assignable<P.Session, R.Session>>,
  Expect<Assignable<P.Host, R.Host>>,
  Expect<Assignable<P.Project, R.Project>>,
  Expect<Assignable<P.Workspace, R.Workspace>>,
  Expect<Assignable<P.Profile, R.Profile>>,
  Expect<Assignable<P.Scope, R.Scope>>,
  Expect<Assignable<P.AttentionItem, R.AttentionItem>>,
  Expect<Assignable<P.Task, R.Task>>,
  Expect<Assignable<P.TrackedIssue, R.TrackedIssue>>,
  Expect<Assignable<P.NowResponse, R.NowResponse>>,
  Expect<Assignable<P.MeResponse, R.MeResponse>>,
  Expect<Assignable<P.OpenBranchResult, R.OpenBranchResult>>,
  Expect<Assignable<P.TerminalLoginStartResponse, R.TerminalLoginStart>>,
  Expect<Assignable<P.TerminalLoginClaimResponse, R.TerminalLoginClaim>>,
];
