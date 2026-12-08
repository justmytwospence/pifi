import { Action, ActionPanel, Color, Icon, List, Keyboard } from "@raycast/api";
import { showFailureToast, useCachedPromise } from "@raycast/utils";
import { acknowledgeAttention, dismissAttention } from "./lib/api.ts";
import { describeError } from "./lib/client.ts";
import { relativeTime, truncate } from "./lib/format.ts";
import { webLinks } from "./lib/links.ts";
import type { AttentionRow } from "./lib/model.ts";
import { connect } from "./raycast/connection.ts";
import { loadAttention } from "./raycast/data.ts";
import { confirm, runMutation } from "./raycast/mutations.ts";
import { isQuietProblem, ProblemEmptyView } from "./raycast/problem.tsx";
import { openSessionInTerminal } from "./raycast/terminal.ts";
import { severityIcon } from "./raycast/ui.ts";

const REASON_LABEL: Record<AttentionRow["reason"], string> = {
  needs_input: "Needs Input",
  failed: "Failed",
  ready_for_review: "Ready for Review",
  unsupported_interaction: "Answer in Terminal",
  host_unreachable: "Host Unreachable",
  cache_expiring: "Cache Expiring",
};

export default function Command() {
  const { data, isLoading, error, revalidate } = useCachedPromise(loadAttention, [], {
    keepPreviousData: true,
    onError: (err) => {
      if (!isQuietProblem(err))
        showFailureToast(err, { title: "Could Not Refresh Attention", message: describeError(err) });
    },
  });
  const now = Date.now();

  return (
    <List isLoading={isLoading} searchBarPlaceholder="Search attention items">
      {error && !data ? <ProblemEmptyView error={error} onRetry={revalidate} /> : null}
      {!error && data && data.rows.length === 0 ? (
        <List.EmptyView
          icon={Icon.CheckCircle}
          title="All Clear"
          description="Nothing is waiting for you."
          actions={
            <ActionPanel>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
            </ActionPanel>
          }
        />
      ) : null}
      {data?.rows.map((row) => {
        const links = webLinks(data.webBase);
        const url = row.item
          ? links.path(row.item.deepLink)
          : row.session
            ? links.session(row.session.id)
            : links.attention;
        const place = [row.projectName, row.branch].filter(Boolean).join(" · ");
        const acknowledged = !!row.item?.acknowledgedAt;
        const key = row.item?.id ?? `session:${row.session?.id}`;
        return (
          <List.Item
            key={key}
            title={truncate(row.title, 80)}
            subtitle={truncate(row.summary, 80)}
            keywords={[row.reason, row.projectName ?? "", row.branch ?? ""]}
            icon={severityIcon(row.severity)}
            accessories={[
              ...(place ? [{ text: place }] : []),
              { tag: { value: REASON_LABEL[row.reason], color: acknowledged ? Color.SecondaryText : undefined } },
              ...(acknowledged ? [{ icon: Icon.Check, tooltip: "Acknowledged" }] : []),
              { text: relativeTime(row.createdAt, now), tooltip: new Date(row.createdAt).toLocaleString() },
            ]}
            actions={
              <ActionPanel>
                <ActionPanel.Section>
                  <Action.OpenInBrowser title="Open in PiFi" url={url} />
                  {row.session?.terminal === true ? (
                    <Action
                      title="Open in Terminal"
                      icon={Icon.Terminal}
                      shortcut={{ modifiers: ["cmd"], key: "t" }}
                      onAction={() => openSessionInTerminal(row.session!.id, data.coordinatorUrl)}
                    />
                  ) : null}
                </ActionPanel.Section>
                {row.item ? (
                  <ActionPanel.Section title="Item">
                    {!acknowledged ? (
                      <Action
                        title="Acknowledge"
                        icon={Icon.Check}
                        shortcut={{ modifiers: ["cmd", "shift"], key: "a" }}
                        onAction={() =>
                          runMutation(
                            {
                              title: "Acknowledging",
                              success: "Acknowledged",
                              failure: "Could Not Acknowledge",
                              onSuccess: revalidate,
                            },
                            async () => acknowledgeAttention((await connect()).client, row.item!.id),
                          )
                        }
                      />
                    ) : null}
                    <Action
                      title="Dismiss"
                      icon={Icon.XMarkCircle}
                      style={Action.Style.Destructive}
                      shortcut={{ modifiers: ["ctrl"], key: "x" }}
                      onAction={async () => {
                        const ok = await confirm({
                          title: "Dismiss This Item?",
                          message: "It stops flagging its session. A question that is still pending stays pending.",
                          primary: "Dismiss",
                          destructive: true,
                        });
                        if (!ok) return;
                        await runMutation(
                          {
                            title: "Dismissing",
                            success: "Dismissed",
                            failure: "Could Not Dismiss",
                            onSuccess: revalidate,
                          },
                          async () => dismissAttention((await connect()).client, row.item!.id),
                        );
                      }}
                    />
                  </ActionPanel.Section>
                ) : null}
                <ActionPanel.Section title="Copy">
                  <Action.CopyToClipboard title="Copy Link" content={url} shortcut={Keyboard.Shortcut.Common.Copy} />
                  {row.session ? <Action.CopyToClipboard title="Copy Session ID" content={row.session.id} /> : null}
                </ActionPanel.Section>
                <ActionPanel.Section>
                  <Action.OpenInBrowser title="Open Attention in PiFi" url={links.attention} icon={Icon.Bell} />
                  <Action
                    title="Refresh"
                    icon={Icon.ArrowClockwise}
                    shortcut={Keyboard.Shortcut.Common.Refresh}
                    onAction={revalidate}
                  />
                </ActionPanel.Section>
              </ActionPanel>
            }
          />
        );
      })}
    </List>
  );
}
