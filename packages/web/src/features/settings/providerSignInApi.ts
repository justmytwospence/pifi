import { ProviderList, ProviderSignIn } from "@pifi/protocol";
import { apiDelete, apiGet, apiPost } from "../../sync/api";

const host = (id: string) => `/api/hosts/${encodeURIComponent(id)}`;
const flow = (hostId: string, flowId: string) =>
  `${host(hostId)}/provider-signin/${encodeURIComponent(flowId)}`;

/** Model providers on a host, and which of them are signed in. */
export async function listProviders(hostId: string, signal?: AbortSignal) {
  return ProviderList.parse(await apiGet(`${host(hostId)}/providers`, undefined, signal)).providers;
}

export async function startProviderSignIn(
  hostId: string,
  providerId: string,
  method: "oauth" | "api_key",
) {
  return ProviderSignIn.parse(
    await apiPost(`${host(hostId)}/provider-signin`, { providerId, method }),
  );
}

export async function providerSignInStatus(hostId: string, flowId: string) {
  return ProviderSignIn.parse(await apiGet(flow(hostId, flowId)));
}

export async function answerProviderSignIn(
  hostId: string,
  flowId: string,
  promptId: string,
  value: string,
) {
  return ProviderSignIn.parse(await apiPost(flow(hostId, flowId), { promptId, value }));
}

export async function cancelProviderSignIn(hostId: string, flowId: string) {
  return ProviderSignIn.parse(await apiDelete(flow(hostId, flowId)));
}
