import { ApiRequestError } from "@pifi/terminal";

/** Retry temporary coordinator read failures without turning recovery into a resume. */
export async function recoverSession<T>(
  fetchSession: (signal: AbortSignal) => Promise<T>,
  readKey: (signal?: AbortSignal) => Promise<string>,
  report: (line: string) => void,
  onRetry?: () => void,
): Promise<T | null> {
  const controller = new AbortController();
  const { signal } = controller;
  const recover = async (): Promise<T> => {
    let attempt = 0;
    for (;;) {
      try {
        return await fetchSession(signal);
      } catch (err) {
        if (signal.aborted) throw err;
        const retryable =
          err instanceof ApiRequestError
            ? err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500
            : err instanceof TypeError ||
              (err instanceof Error &&
                /^(ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/.test(
                  (err as NodeJS.ErrnoException).code ?? "",
                ));
        if (!retryable) throw err;
        if (attempt === 0) {
          report("Reconnecting to session… (Ctrl+] to detach)");
          onRetry?.();
        }
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason);
          };
          const timer = setTimeout(
            () => {
              signal.removeEventListener("abort", onAbort);
              resolve();
            },
            Math.min(500 * 2 ** attempt, 5000),
          );
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) onAbort();
        });
        attempt++;
      }
    }
  };
  const detach = async (): Promise<null> => {
    while (!signal.aborted) {
      if ((await readKey(signal)).includes("\u001d")) return null;
    }
    return null;
  };
  try {
    return await Promise.race([recover(), detach()]);
  } finally {
    controller.abort();
  }
}
