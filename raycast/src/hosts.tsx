import { Action, ActionPanel, Color, Icon, List, Keyboard } from "@raycast/api";
import { showFailureToast, useCachedPromise } from "@raycast/utils";
import { describeError } from "./lib/client.ts";
import {
  CONNECTIVITY_LABEL,
  CONNECTIVITY_TONE,
  PLATFORM_LABEL,
  relativeTime,
  usageSummary,
  windowLabel,
} from "./lib/format.ts";
import { webLinks } from "./lib/links.ts";
import { loadHosts } from "./raycast/data.ts";
import { isQuietProblem, ProblemEmptyView } from "./raycast/problem.tsx";
import { connectivityIcon, TONE_COLOR } from "./raycast/ui.ts";

export default function Command() {
  const { data, isLoading, error, revalidate } = useCachedPromise(loadHosts, [], {
    keepPreviousData: true,
    onError: (err) => {
      if (!isQuietProblem(err))
        showFailureToast(err, { title: "Could Not Refresh Hosts", message: describeError(err) });
    },
  });
  const now = Date.now();
  const hosts = data?.hosts ?? [];

  return (
    <List isLoading={isLoading} isShowingDetail={hosts.length > 0} searchBarPlaceholder="Search hosts">
      {error && !data ? <ProblemEmptyView error={error} onRetry={revalidate} /> : null}
      {!error && data && hosts.length === 0 ? (
        <List.EmptyView
          icon={Icon.ComputerChip}
          title="No Hosts"
          description="Enroll a machine with pifi host enroll."
          actions={
            <ActionPanel>
              <Action.OpenInBrowser title="Open Hosts in PiFi" url={webLinks(data.webBase).hosts} />
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
            </ActionPanel>
          }
        />
      ) : null}
      {hosts.map((host) => {
        const links = webLinks(data!.webBase);
        const summary = usageSummary(host.usage);
        return (
          <List.Item
            key={host.id}
            title={host.name}
            subtitle={PLATFORM_LABEL[host.platform]}
            icon={connectivityIcon(host.connectivity)}
            keywords={[host.platform, host.connectivity, host.agentVersion]}
            detail={
              <List.Item.Detail
                metadata={
                  <List.Item.Detail.Metadata>
                    <List.Item.Detail.Metadata.TagList title="Connectivity">
                      <List.Item.Detail.Metadata.TagList.Item
                        text={CONNECTIVITY_LABEL[host.connectivity]}
                        color={TONE_COLOR[CONNECTIVITY_TONE[host.connectivity]]}
                      />
                    </List.Item.Detail.Metadata.TagList>
                    <List.Item.Detail.Metadata.Label title="Last Seen" text={relativeTime(host.lastSeenAt, now)} />
                    <List.Item.Detail.Metadata.Separator />
                    <List.Item.Detail.Metadata.Label title="Platform" text={PLATFORM_LABEL[host.platform]} />
                    <List.Item.Detail.Metadata.Label title="Agent Version" text={host.agentVersion} />
                    <List.Item.Detail.Metadata.Label title="Pi Version" text={host.piVersion ?? "Unknown"} />
                    {!host.piCompatible ? (
                      <List.Item.Detail.Metadata.TagList title="Compatibility">
                        <List.Item.Detail.Metadata.TagList.Item text="Pi Not Compatible" color={Color.Red} />
                      </List.Item.Detail.Metadata.TagList>
                    ) : null}
                    <List.Item.Detail.Metadata.Label title="Checkout Root" text={host.checkoutRoot ?? "Not set"} />
                    {host.usage && host.usage.length > 0 ? <List.Item.Detail.Metadata.Separator /> : null}
                    {host.usage?.flatMap((u) =>
                      u.status === "available" && u.windows.length > 0
                        ? u.windows.map((w) => (
                            <List.Item.Detail.Metadata.Label
                              key={`${u.provider}:${w.id}`}
                              title={`${u.provider} ${windowLabel(w.id)}`}
                              text={`${Math.round(w.usedPct)}% used${w.resetsAt ? `, resets ${relativeTime(w.resetsAt, now)}` : ""}`}
                            />
                          ))
                        : [
                            <List.Item.Detail.Metadata.Label
                              key={u.provider}
                              title={u.provider}
                              text={u.message ? `${u.status}: ${u.message}` : u.status}
                            />,
                          ],
                    )}
                    <List.Item.Detail.Metadata.Separator />
                    <List.Item.Detail.Metadata.Label title="Host ID" text={host.id} />
                  </List.Item.Detail.Metadata>
                }
              />
            }
            accessories={summary ? [{ text: summary }] : []}
            actions={
              <ActionPanel>
                <Action.OpenInBrowser title="Open Hosts in PiFi" url={links.hosts} />
                <Action.CopyToClipboard
                  title="Copy Host ID"
                  content={host.id}
                  shortcut={Keyboard.Shortcut.Common.Copy}
                />
                <Action
                  title="Refresh"
                  icon={Icon.ArrowClockwise}
                  shortcut={Keyboard.Shortcut.Common.Refresh}
                  onAction={revalidate}
                />
              </ActionPanel>
            }
          />
        );
      })}
    </List>
  );
}
