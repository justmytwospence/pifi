import { getPreferenceValues, LocalStorage } from "@raycast/api";
import { existsSync } from "node:fs";
import {
  clientConfigPath,
  NotSignedInError,
  readClientConfig,
  resolveConnection,
  type ClientConfig,
  type Connection,
  type Resolution,
  type StoredCredential,
} from "../lib/auth.ts";
import { PifiClient } from "../lib/client.ts";

const STORED_KEY = "pifi.credential.v1";

export function readPreferences(): Preferences {
  return getPreferenceValues<Preferences>();
}

export async function loadStoredCredential(): Promise<StoredCredential | null> {
  const raw = await LocalStorage.getItem<string>(STORED_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredCredential>;
    if (typeof value.coordinatorUrl === "string" && typeof value.credential === "string") {
      return { coordinatorUrl: value.coordinatorUrl, credential: value.credential, deviceId: value.deviceId };
    }
  } catch {
    // fall through: a corrupt entry is treated as signed out
  }
  return null;
}

export async function saveStoredCredential(credential: StoredCredential): Promise<void> {
  await LocalStorage.setItem(STORED_KEY, JSON.stringify(credential));
}

export async function clearStoredCredential(): Promise<void> {
  await LocalStorage.removeItem(STORED_KEY);
}

export interface ClientJsonState {
  path: string;
  exists: boolean;
  config: ClientConfig | null;
  error: string | null;
}

export function readClientJson(prefs: Preferences = readPreferences()): ClientJsonState {
  const path = clientConfigPath(prefs.clientConfigPath);
  try {
    const config = readClientConfig(path);
    return { path, exists: existsSync(path), config, error: null };
  } catch (err) {
    return { path, exists: true, config: null, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface CredentialState {
  resolution: Resolution;
  stored: StoredCredential | null;
  clientJson: ClientJsonState;
  prefs: Preferences;
}

export async function loadCredentialState(): Promise<CredentialState> {
  const prefs = readPreferences();
  const stored = await loadStoredCredential();
  const clientJson = readClientJson(prefs);
  const resolution = resolveConnection({
    prefs: { coordinatorUrl: prefs.coordinatorUrl, token: prefs.token },
    stored,
    clientJson: clientJson.config,
  });
  return { resolution, stored, clientJson, prefs };
}

export interface PifiHandle {
  client: PifiClient;
  connection: Connection;
}

/** The authenticated client for the active credential. Throws NotSignedInError when there is none. */
export async function connect(): Promise<PifiHandle> {
  const { resolution } = await loadCredentialState();
  if (!resolution.ok) throw new NotSignedInError(resolution);
  const { connection } = resolution;
  return {
    connection,
    client: new PifiClient({ coordinatorUrl: connection.coordinatorUrl, credential: connection.credential }),
  };
}
