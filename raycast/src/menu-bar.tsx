import { Color, Icon, LaunchType, MenuBarExtra, launchCommand, open, openExtensionPreferences } from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { listAttention, listSessions, getMe } from "./lib/api.ts";
import { classifyProblem } from "./lib/auth.ts";
import { truncate } from "./lib/format.ts";
import { webBase, webLinks } from "./lib/links.ts";
import { attentionCount, buildAttentionRows } from "./lib/model.ts";
import { connect } from "./raycast/connection.ts";
import { launchSignIn } from "./raycast/problem.tsx";

const MAX_ITEMS = 10;

interface MenuItem {
  key: string;
  title: string;
  subtitle: string;
  url: string;
  severity: "info" | "warning" | "critical";
  acknowledged: boolean;
}

interface MenuData {
  count: number;
  items: MenuItem[];
  boardUrl: string;
}

async function loadMenu(): Promise<MenuData> {
  const { client, connection } = await connect();
  const [me, items, sessions] = await Promise.all([
    getMe(client),
    listAttention(client),
    listSessions(client, { limit: 200 }),
  ]);
  const links = webLinks(webBase(me.publicUrl, connection.coordinatorUrl));
  const rows = buildAttentionRows(items, { sessions, tasks: [], projects: [], workspaces: [] });
  return {
    count: attentionCount(items, sessions),
    boardUrl: links.board,
    items: rows.slice(0, MAX_ITEMS).map((row) => ({
      key: row.item?.id ?? `session:${row.session?.id}`,
      title: truncate(row.title, 60),
      subtitle: truncate(row.summary, 60),
      url: row.item ? links.path(row.item.deepLink) : row.session ? links.session(row.session.id) : links.attention,
      severity: row.severity,
      acknowledged: !!row.item?.acknowledgedAt,
    })),
  };
}

const launch = (name: "sessions" | "tasks" | "attention") => () =>
  launchCommand({ name, type: LaunchType.UserInitiated });

export default function Command() {
  const { data, isLoading, error, revalidate } = useCachedPromise(loadMenu, [], { keepPreviousData: true });

  if (error && !data) {
    const problem = classifyProblem(error);
    const needsSignIn = problem.kind === "not-signed-in" || problem.kind === "unauthorized";
    return (
      <MenuBarExtra icon={Icon.ExclamationMark} isLoading={isLoading} tooltip={`PiFi: ${problem.title}`}>
        <MenuBarExtra.Item title={problem.title} />
        <MenuBarExtra.Item title={truncate(problem.message, 90)} />
        <MenuBarExtra.Section>
          {needsSignIn ? <MenuBarExtra.Item title="Sign In" icon={Icon.Key} onAction={launchSignIn} /> : null}
          <MenuBarExtra.Item title="Retry" icon={Icon.ArrowClockwise} onAction={revalidate} />
          <MenuBarExtra.Item title="Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
        </MenuBarExtra.Section>
      </MenuBarExtra>
    );
  }

  const count = data?.count ?? 0;
  return (
    <MenuBarExtra
      icon={count > 0 ? { source: Icon.CircleFilled, tintColor: Color.Orange } : Icon.Circle}
      title={count > 0 ? String(count) : undefined}
      isLoading={isLoading}
      tooltip={count > 0 ? `PiFi: ${count} need your attention` : "PiFi: nothing needs you"}
    >
      {data && data.items.length > 0 ? (
        <MenuBarExtra.Section title="Needs Attention">
          {data.items.map((item) => (
            <MenuBarExtra.Item
              key={item.key}
              title={item.title}
              subtitle={item.subtitle}
              icon={
                item.severity === "critical"
                  ? { source: Icon.ExclamationMark, tintColor: Color.Red }
                  : item.severity === "warning"
                    ? { source: Icon.Warning, tintColor: Color.Orange }
                    : { source: Icon.Info, tintColor: Color.Blue }
              }
              onAction={() => open(item.url)}
            />
          ))}
        </MenuBarExtra.Section>
      ) : (
        <MenuBarExtra.Item title={isLoading ? "Loading…" : "Nothing Needs Your Attention"} />
      )}
      <MenuBarExtra.Section>
        <MenuBarExtra.Item title="Open Sessions" icon={Icon.Terminal} onAction={launch("sessions")} />
        <MenuBarExtra.Item title="Open Attention" icon={Icon.Bell} onAction={launch("attention")} />
        <MenuBarExtra.Item title="Open Tasks" icon={Icon.List} onAction={launch("tasks")} />
        {data ? (
          <MenuBarExtra.Item
            title="Open Board in PiFi"
            icon={Icon.AppWindowGrid3x3}
            onAction={() => open(data.boardUrl)}
          />
        ) : null}
      </MenuBarExtra.Section>
      <MenuBarExtra.Section>
        <MenuBarExtra.Item title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}
