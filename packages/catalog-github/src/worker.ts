import { PiFiError } from "@pifi/protocol";
import { GitHubApp, RECONNECT_MESSAGE } from "./github-app.js";
import { GitHubApiError } from "./github-client.js";

/** Serve only the inherited IPC channel; no network listener or credential-bearing logs. */
export async function runCatalogWorker(dataDir: string): Promise<void> {
  if (!process.send || !process.connected)
    throw new Error("Catalog worker requires a private IPC channel");
  const app = new GitHubApp(dataDir);
  const methods = {
    beginAuth: app.beginAuth.bind(app),
    completeWebAuth: app.completeWebAuth.bind(app),
    beginDeviceAuth: app.beginDeviceAuth.bind(app),
    pollDeviceAuth: app.pollDeviceAuth.bind(app),
    connectPat: app.connectPat.bind(app),
    listAvailable: app.listAvailable.bind(app),
    listRepositories: app.listRepositories.bind(app),
    resolveRemote: app.resolveRemote.bind(app),
    issueCloneGrant: app.issueCloneGrant.bind(app),
    releaseGrant: app.releaseGrant.bind(app),
    disconnect: app.disconnect.bind(app),
    prView: app.prView.bind(app),
    prFailedLogs: app.prFailedLogs.bind(app),
    prMerge: app.prMerge.bind(app),
    repoIssuesPage: app.repoIssuesPage.bind(app),
    repoIssue: app.repoIssue.bind(app),
    describeIssue: app.describeIssue.bind(app),
    syncIssues: app.syncIssues.bind(app),
    setIssueStatus: app.setIssueStatus.bind(app),
    createLinkedBranch: app.createLinkedBranch.bind(app),
    createPullRequest: app.createPullRequest.bind(app),
    commitChecks: app.commitChecks.bind(app),
    branchHeads: app.branchHeads.bind(app),
    myOpenPullRequests: app.myOpenPullRequests.bind(app),
    retargetPullRequest: app.retargetPullRequest.bind(app),
  } as Record<string, (...args: any[]) => Promise<unknown>>;
  process.on("message", (message: any) => {
    if (
      !message ||
      !Number.isSafeInteger(message.id) ||
      typeof message.method !== "string" ||
      !Object.hasOwn(methods, message.method) ||
      !Array.isArray(message.args)
    )
      return;
    void methods[message.method]!(...message.args).then(
      (value) => {
        if (process.connected) process.send?.({ id: message.id, value });
      },
      (error: unknown) => {
        if (!process.connected) return;
        if (error instanceof PiFiError) {
          process.send?.({ id: message.id, error: error.message, code: error.code });
          return;
        }
        const safeMessage =
          error instanceof GitHubApiError || (error instanceof Error && error.constructor === Error)
            ? error.message
            : "Provider operation failed";
        process.send?.({
          id: message.id,
          error: safeMessage,
          code: safeMessage === RECONNECT_MESSAGE ? "provider_reconnect_required" : undefined,
        });
      },
    );
  });
  await new Promise<void>((resolve) => process.once("disconnect", resolve));
}
