import {
  Action,
  ActionPanel,
  Color,
  Form,
  Icon,
  List,
  Toast,
  open,
  openExtensionPreferences,
  showToast,
  useNavigation,
  Keyboard,
} from "@raycast/api";
import { showFailureToast, usePromise } from "@raycast/utils";
import { hostname } from "node:os";
import { useEffect, useState } from "react";
import { claimTerminalLogin, getHealth, getMe, startTerminalLogin } from "./lib/api.ts";
import { CREDENTIAL_SOURCE_LABEL, loginDeviceName, pollTerminalLogin, type Resolution } from "./lib/auth.ts";
import { describeError, normalizeCoordinatorUrl, PifiClient } from "./lib/client.ts";
import type { MeResponse, TerminalLoginStart } from "./lib/types.ts";
import { clearStoredCredential, loadCredentialState, saveStoredCredential } from "./raycast/connection.ts";
import { confirm } from "./raycast/mutations.ts";

interface Status {
  resolution: Resolution;
  hasStored: boolean;
  clientJsonPath: string;
  clientJsonPresent: boolean;
  clientJsonError: string | null;
  clientJsonCoordinator: string | null;
  health: { ok: boolean; message: string } | null;
  me: MeResponse | null;
  meError: string | null;
}

async function loadStatus(): Promise<Status> {
  const state = await loadCredentialState();
  const status: Status = {
    resolution: state.resolution,
    hasStored: state.stored !== null,
    clientJsonPath: state.clientJson.path,
    clientJsonPresent: state.clientJson.config !== null,
    clientJsonError: state.clientJson.error,
    clientJsonCoordinator: state.clientJson.config?.coordinatorUrl ?? null,
    health: null,
    me: null,
    meError: null,
  };
  const url = state.resolution.ok ? state.resolution.connection.coordinatorUrl : state.resolution.coordinatorUrl;
  if (url) {
    try {
      const ok = await getHealth(new PifiClient({ coordinatorUrl: url, timeoutMs: 8000 }));
      status.health = { ok, message: ok ? "Reachable" : "Unexpected response" };
    } catch (err) {
      status.health = { ok: false, message: describeError(err) };
    }
  }
  if (state.resolution.ok) {
    const { connection } = state.resolution;
    try {
      status.me = await getMe(
        new PifiClient({
          coordinatorUrl: connection.coordinatorUrl,
          credential: connection.credential,
          timeoutMs: 10_000,
        }),
      );
    } catch (err) {
      status.meError = describeError(err);
    }
  }
  return status;
}

type Flow =
  | { phase: "idle" }
  | { phase: "starting" }
  | { phase: "waiting"; coordinatorUrl: string; start: TerminalLoginStart }
  | { phase: "ended"; message: string };

export default function Command() {
  const { data: status, isLoading, revalidate } = usePromise(loadStatus);
  const [flow, setFlow] = useState<Flow>({ phase: "idle" });

  // While waiting for the browser approval, poll the coordinator until it is decided.
  useEffect(() => {
    if (flow.phase !== "waiting") return;
    const { coordinatorUrl, start } = flow;
    const controller = new AbortController();
    const anon = new PifiClient({ coordinatorUrl });
    pollTerminalLogin({ claim: (code, token) => claimTerminalLogin(anon, code, token, controller.signal) }, start, {
      signal: controller.signal,
    })
      .then(async (outcome) => {
        if (outcome.status === "cancelled") return;
        if (outcome.status === "done") {
          await saveStoredCredential({ coordinatorUrl, credential: outcome.credential, deviceId: outcome.deviceId });
          setFlow({ phase: "idle" });
          await showToast({ style: Toast.Style.Success, title: "Signed In", message: coordinatorUrl });
          revalidate();
          return;
        }
        setFlow({
          phase: "ended",
          message:
            outcome.status === "denied"
              ? "The sign-in was denied in the browser."
              : "The sign-in request expired. Start again.",
        });
      })
      .catch((err) => {
        setFlow({ phase: "ended", message: describeError(err) });
      });
    return () => controller.abort();
  }, [flow.phase === "waiting" ? flow.start.userCode : null]);

  async function beginSignIn(coordinatorUrl: string) {
    setFlow({ phase: "starting" });
    try {
      const start = await startTerminalLogin(new PifiClient({ coordinatorUrl }), loginDeviceName(hostname()));
      setFlow({ phase: "waiting", coordinatorUrl, start });
      await open(start.verifyUrl);
    } catch (err) {
      setFlow({ phase: "ended", message: describeError(err) });
      await showFailureToast(err, { title: "Could Not Start Sign-In" });
    }
  }

  async function signOut() {
    const ok = await confirm({
      title: "Sign Out of Raycast Sign-In?",
      message:
        "Removes the credential this extension stored. The device stays registered on the coordinator; revoke it in PiFi's settings to invalidate it.",
      primary: "Sign Out",
      destructive: true,
    });
    if (!ok) return;
    await clearStoredCredential();
    await showToast({ style: Toast.Style.Success, title: "Signed Out" });
    revalidate();
  }

  const resolved = status?.resolution.ok ? status.resolution.connection : null;
  const knownUrl = status
    ? status.resolution.ok
      ? status.resolution.connection.coordinatorUrl
      : status.resolution.coordinatorUrl
    : undefined;
  const signInAction = knownUrl ? (
    <Action title="Sign in with Browser Approval" icon={Icon.Key} onAction={() => beginSignIn(knownUrl)} />
  ) : (
    <Action.Push title="Sign in…" icon={Icon.Key} target={<CoordinatorForm onSubmit={beginSignIn} />} />
  );

  return (
    <List isLoading={isLoading || flow.phase === "starting"} navigationTitle="PiFi Sign In">
      {flow.phase === "waiting" ? (
        <List.Section title="Approve in Your Browser">
          <List.Item
            title={flow.start.userCode}
            subtitle="Check this code matches the one in your browser, then approve"
            icon={{ source: Icon.Hourglass, tintColor: Color.Orange }}
            accessories={[{ text: `Expires ${new Date(flow.start.expiresAt).toLocaleTimeString()}` }]}
            actions={
              <ActionPanel>
                <Action title="Open Approval Page" icon={Icon.Globe} onAction={() => open(flow.start.verifyUrl)} />
                <Action.CopyToClipboard title="Copy Code" content={flow.start.userCode} />
                <Action.CopyToClipboard title="Copy Approval Link" content={flow.start.verifyUrl} />
                <Action title="Cancel Sign-In" icon={Icon.XMarkCircle} onAction={() => setFlow({ phase: "idle" })} />
              </ActionPanel>
            }
          />
        </List.Section>
      ) : null}
      {flow.phase === "ended" ? (
        <List.Section title="Sign-In">
          <List.Item
            title="Sign-In Did Not Complete"
            subtitle={flow.message}
            icon={{ source: Icon.ExclamationMark, tintColor: Color.Red }}
            actions={<ActionPanel>{signInAction}</ActionPanel>}
          />
        </List.Section>
      ) : null}

      <List.Section title="Status">
        <List.Item
          title="Credential"
          subtitle={resolved ? CREDENTIAL_SOURCE_LABEL[resolved.source] : "None"}
          icon={
            resolved
              ? { source: Icon.CheckCircle, tintColor: Color.Green }
              : { source: Icon.XMarkCircle, tintColor: Color.Red }
          }
          accessories={[
            ...(status?.hasStored && resolved?.source !== "raycast" ? [{ tag: "Raycast sign-in is overridden" }] : []),
          ]}
          actions={
            <ActionPanel>
              {flow.phase === "idle" || flow.phase === "ended" ? signInAction : null}
              <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
              <Action
                title="Refresh"
                icon={Icon.ArrowClockwise}
                shortcut={Keyboard.Shortcut.Common.Refresh}
                onAction={revalidate}
              />
            </ActionPanel>
          }
        />
        <List.Item
          title="Coordinator"
          subtitle={knownUrl ?? "Not set"}
          icon={Icon.Globe}
          accessories={
            status?.health
              ? [{ tag: { value: status.health.message, color: status.health.ok ? Color.Green : Color.Red } }]
              : []
          }
          actions={
            <ActionPanel>
              {knownUrl ? <Action.CopyToClipboard title="Copy Coordinator URL" content={knownUrl} /> : null}
              <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel>
          }
        />
        {resolved ? (
          <List.Item
            title="Device"
            subtitle={status?.me?.device.name ?? status?.meError ?? "Checking…"}
            icon={Icon.Mobile}
            accessories={[
              ...(status?.me?.admin ? [{ tag: { value: "Admin", color: Color.Purple } }] : []),
              ...(status?.meError ? [{ tag: { value: "Rejected", color: Color.Red } }] : []),
              ...(status?.me ? [{ text: status.me.device.kind }] : []),
            ]}
          />
        ) : null}
        <List.Item
          title="pifi CLI (client.json)"
          subtitle={
            status?.clientJsonError
              ? status.clientJsonError
              : status?.clientJsonPresent
                ? (status.clientJsonCoordinator ?? "")
                : `Not found at ${status?.clientJsonPath ?? "~/.config/pifi/client.json"}`
          }
          icon={Icon.Terminal}
          accessories={[{ tag: status?.clientJsonPresent ? "Signed In" : "Not Signed In" }]}
          actions={
            <ActionPanel>
              {status ? <Action.CopyToClipboard title="Copy Path" content={status.clientJsonPath} /> : null}
            </ActionPanel>
          }
        />
      </List.Section>

      {status?.hasStored ? (
        <List.Section title="Raycast Sign-In">
          <List.Item
            title="Sign Out"
            subtitle="Remove the credential stored by this extension"
            icon={Icon.Logout}
            actions={
              <ActionPanel>
                <Action title="Sign out" icon={Icon.Logout} style={Action.Style.Destructive} onAction={signOut} />
              </ActionPanel>
            }
          />
        </List.Section>
      ) : null}
    </List>
  );
}

function CoordinatorForm({ onSubmit }: { onSubmit: (coordinatorUrl: string) => void }) {
  const { pop } = useNavigation();
  const [error, setError] = useState<string | undefined>();
  return (
    <Form
      navigationTitle="Coordinator URL"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Sign in"
            icon={Icon.Key}
            onSubmit={(values: { url: string }) => {
              try {
                const url = normalizeCoordinatorUrl(values.url);
                pop();
                onSubmit(url);
              } catch (err) {
                setError((err as Error).message);
              }
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="url"
        title="Coordinator URL"
        placeholder="https://pifi.example.com"
        error={error}
        onChange={() => setError(undefined)}
      />
      <Form.Description text="You can also set the Coordinator URL in the extension preferences." />
    </Form>
  );
}
