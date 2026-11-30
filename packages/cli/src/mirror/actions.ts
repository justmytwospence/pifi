import { type ApiClient, ApiRequestError } from "@switchyard/terminal";

export type ReleaseResult = { ok: true; archived: boolean } | { ok: false; notice: string | null };

/**
 * Let a session go after its tab, window or pane was closed. The coordinator archives it unless
 * its branch keeps it (a worktree branch's primary). A notice says why it was kept.
 */
export async function releaseSession(
  api: ApiClient,
  sessionId: string,
  title: string,
): Promise<ReleaseResult> {
  try {
    const res = await api.post<{ archivedAt?: string | null }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/release`,
    );
    return { ok: true, archived: !!res?.archivedAt };
  } catch (err) {
    const code = err instanceof ApiRequestError ? err.code : null;
    if (code === "conflict") {
      return { ok: false, notice: `${title} is still running: stop it before closing its tab` };
    }
    if (code === "host_unreachable") {
      return { ok: false, notice: `${title}'s host is offline: it was not closed` };
    }
    throw err;
  }
}

export async function renameSession(api: ApiClient, sessionId: string, title: string) {
  await api.post(`/api/sessions/${encodeURIComponent(sessionId)}/rename`, { title });
}
