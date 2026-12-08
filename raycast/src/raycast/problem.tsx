import {
  Action,
  ActionPanel,
  Icon,
  LaunchType,
  List,
  launchCommand,
  openExtensionPreferences,
  Keyboard,
} from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { classifyProblem } from "../lib/auth.ts";

export async function launchSignIn(): Promise<void> {
  try {
    await launchCommand({ name: "sign-in", type: LaunchType.UserInitiated });
  } catch (error) {
    await showFailureToast(error, { title: "Could Not Open Sign In" });
  }
}

/** Toast for a failed background refresh. Not-signed-in is explained by the empty view instead. */
export function isQuietProblem(error: unknown): boolean {
  return classifyProblem(error).kind === "not-signed-in";
}

/**
 * The empty view for a list whose load failed: not signed in, credential rejected, offline, or any
 * other error, each with the actions that fix it.
 */
export function ProblemEmptyView({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const problem = classifyProblem(error);
  const needsSignIn = problem.kind === "not-signed-in" || problem.kind === "unauthorized";
  const icon = needsSignIn ? Icon.Key : problem.kind === "offline" ? Icon.WifiDisabled : Icon.ExclamationMark;
  return (
    <List.EmptyView
      icon={icon}
      title={problem.title}
      description={problem.message}
      actions={
        <ActionPanel>
          {needsSignIn ? (
            <Action title="Sign in" icon={Icon.Key} onAction={launchSignIn} />
          ) : (
            <Action title="Retry" icon={Icon.ArrowClockwise} onAction={onRetry} />
          )}
          {needsSignIn ? (
            <Action
              title="Retry"
              icon={Icon.ArrowClockwise}
              shortcut={Keyboard.Shortcut.Common.Refresh}
              onAction={onRetry}
            />
          ) : (
            <Action title="Sign in" icon={Icon.Key} onAction={launchSignIn} />
          )}
          <Action
            title="Open Extension Preferences"
            icon={Icon.Gear}
            shortcut={{ modifiers: ["cmd", "shift"], key: "," }}
            onAction={openExtensionPreferences}
          />
          <Action.CopyToClipboard title="Copy Error" content={problem.message} />
        </ActionPanel>
      }
    />
  );
}
