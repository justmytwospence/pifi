import type { Session } from "@pifi/protocol";
import { ApiRequestError, type runRawTerminal } from "@pifi/terminal";
import type { ConnectionFlags } from "../config.js";
import { type Ctx, connect } from "../context.js";
import { recoverSession } from "./recover-session.js";

const LIVE = new Set(["starting", "idle", "running", "waiting_input"]);

export interface PaneHooks {
  /** Mark the pane as showing this session (so a restart can resume it). */
  claim(): Promise<void>;
  /** Undo `claim` once the session is left. */
  release(): Promise<void>;
  /** Close the tab or window. */
  closeContainer(): Promise<void>;
  noun: "tab" | "window";
  /**
   * A one-time view (Open once): the same terminal, without the mirror's lifecycle. It never
   * resumes the session, and closing it only closes the view.
   */
  viewOnly?: boolean;
}

export interface SessionPaneDeps {
  runRaw: typeof runRawTerminal;
  readKey: (signal?: AbortSignal) => Promise<string>;
}

/**
 * A mirrored tab's or window's pane: claims it for the session, then shows the session's Pi TUI
 * (reattach, resume and close menus between runs). `q` closes the container, which archives the
 * session. A one-time view offers no resume, and `q` only closes the view.
 */
export async function runSessionPane(
  ctx: Ctx,
  sessionId: string,
  flags: ConnectionFlags,
  hooks: PaneHooks,
  deps: SessionPaneDeps,
): Promise<void> {
  const { api, conn } = connect(ctx, flags);
  const noun = hooks.noun;
  const viewOnly = hooks.viewOnly === true;
  // What `q` does, as the menus say it.
  const close = viewOnly ? "q: close view" : `q: close ${noun}`;
  const closeArchives = viewOnly ? close : `${close} (archives it)`;
  await hooks.claim();

  const menu = async (line: string): Promise<"again" | "close"> => {
    ctx.err(line);
    for (;;) {
      const key = await deps.readKey();
      if (key === "\r" || key === "\n") return "again";
      if (key === "q" || key === "Q" || key === "\u0003") return "close";
    }
  };

  // Keep the pane claimed while detached. Returning to a shell would let the mirror
  // restart its own tab, and closing the tab can archive the session.
  const detachedMenu = (title = "session") =>
    menu(`Detached from ${title}. Enter: reattach   ${closeArchives}`);

  let announced = false;
  try {
    for (;;) {
      let session: Session | null;
      try {
        session = await recoverSession(
          (signal) =>
            api.get<Session>(`/api/sessions/${encodeURIComponent(sessionId)}`, { signal }),
          deps.readKey,
          ctx.err,
        );
      } catch (err) {
        if (err instanceof ApiRequestError && err.code === "not_found") {
          ctx.err("This session was archived.");
          break;
        }
        if ((await menu(`${(err as Error).message}. Enter: retry   ${close}`)) === "close") {
          break;
        }
        continue;
      }
      if (!session) {
        if ((await detachedMenu()) === "close") break;
        continue;
      }
      if (session.archivedAt !== null) {
        ctx.err("This session was archived.");
        break;
      }
      if (session.runtime === "starting") {
        // Wait until the host says whether it is a terminal session.
        if (!announced) ctx.err(`Starting ${session.title}…`);
        announced = true;
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      if (!LIVE.has(session.runtime)) {
        if (viewOnly) {
          // A view never wakes the session: wait for it to run again, or close the view.
          const choice = await menu(
            `${session.title} is ${session.runtime}. Enter: check again   ${close}`,
          );
          if (choice === "close") break;
          continue;
        }
        const choice = await menu(
          `${session.title} is ${session.runtime}. Enter: resume   q: close ${noun} (archives it)`,
        );
        if (choice === "close") break;
        try {
          await api.post(`/api/sessions/${encodeURIComponent(sessionId)}/resume`);
        } catch (err) {
          ctx.err(`Could not resume: ${(err as Error).message}`);
        }
        continue;
      }
      if (!session.terminal) {
        // Headless (RPC) sessions have no Pi terminal; the mirror closes their containers.
        const choice = await menu(
          `This session runs without a terminal. Open it in the web app: ${conn.url}/code/${sessionId}\nEnter: retry   ${close}`,
        );
        if (choice === "close") break;
        continue;
      }
      const r = await deps.runRaw({
        coordinatorUrl: conn.url,
        credential: conn.credential,
        sessionId,
      });
      if (r.reason === "closed") {
        let current: Session | null;
        try {
          current = await recoverSession(
            (signal) =>
              api.get<Session>(`/api/sessions/${encodeURIComponent(sessionId)}`, { signal }),
            deps.readKey,
            ctx.err,
          );
        } catch (err) {
          if (err instanceof ApiRequestError && err.code === "not_found") break;
          throw err;
        }
        if (!current) {
          if ((await detachedMenu(session.title)) === "close") break;
          continue;
        }
        if (current.archivedAt !== null) break;
        if (!LIVE.has(current.runtime)) continue;
        if ((await menu(`${r.message}. Enter: retry   ${close}`)) === "close") break;
        continue;
      }
      if ((await detachedMenu(session.title)) === "close") break;
    }
  } finally {
    await hooks.release();
  }
  await hooks.closeContainer();
}
