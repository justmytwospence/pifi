import { useEffect, useMemo, useRef, useState } from "react";
import { checkAuth, useAuth } from "../app/auth";
import { useAttentionBadgeCount } from "../app/NavBadge";
import { sessionsBadgeItems, useNavLayout } from "../app/navigation";
import { useInbox } from "../features/attention";
import { type AttentionLook, acknowledgeItem, normalizeShow } from "../features/attention/logic";
import { codeApi } from "../features/code/api";
import { NAV_GROUPINGS, NAV_SORTS, readNavFilter } from "../features/code/model";
import { clearNeedsInput } from "../features/code/rowActions";
import { dismissAttentionItem } from "../features/code/SessionActions";
import { useSessionListModel } from "../features/code/useSessionListModel";
import { feedAttention } from "../features/feeds/model";
import { useSessionFeeds } from "../features/feeds/store";
import { useFilter } from "../prefs";
import { ApiClientError } from "../sync/api";
import { useNoticeCounts } from "../sync/notices";
import { useSyncStore } from "../sync/store";
import {
  BRIDGE_VERSION,
  toAttention,
  toMe,
  toNav,
  toRoute,
  toSessionList,
  type WireAttention,
  type WireNav,
  type WireSessionList,
  withExternalAttention,
  withExternalNav,
  withExternalSessions,
} from "./bridge";
import { postNative } from "./native";

class BridgeError extends Error {
  code: string;
  constructor(code: string, message = code) {
    super(message);
    this.name = code;
    this.code = code;
  }
}

const bad = (what: string) => new BridgeError("bad_request", `Bad ${what}`);

async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof BridgeError) throw e;
    if (e instanceof ApiClientError)
      throw new BridgeError(e.status === 401 ? "unauthorized" : e.code || "failed", e.message);
    throw new BridgeError(navigator.onLine === false ? "offline" : "failed", String(e));
  }
}

/** A minute clock, for the rows' "5m". */
function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/**
 * `/native/bridge`: the hidden page the native app keeps open on this origin (docs/native-bridge.md).
 * It runs the web app's own stores and answers the app's calls with plain JSON, and pushes the
 * view models it has asked for whenever they change. It draws nothing.
 */
export default function BridgePage() {
  const auth = useAuth();
  const nav = useNavLayout();
  const attentionCount = useAttentionBadgeCount();
  const counts = useNoticeCounts();
  const model = useSessionListModel("sessionList", null);
  const [storedShow, setShow] = useFilter<string>("attentionShow", "open");
  const show = normalizeShow(storedShow);
  const inbox = useInbox(show);
  const now = useMinute();
  const projects = useSyncStore((s) => s.projects);
  const tasks = useSyncStore((s) => s.tasks);
  const sessions = useSyncStore((s) => s.sessions);
  const interactions = useSyncStore((s) => s.interactions);

  const wireNav = useMemo<WireNav>(
    () => toNav(nav, { attention: attentionCount, sessions: sessionsBadgeItems(counts, true) }),
    [nav, attentionCount, counts],
  );
  const wireSessions = useMemo<WireSessionList>(() => toSessionList(model, now), [model, now]);
  const wireAttention = useMemo<WireAttention>(() => {
    const look: AttentionLook = {
      project: (id) => (id ? projects[id] : undefined),
      task: (id) => (id ? tasks[id] : undefined),
      session: (id) => (id ? sessions[id] : undefined),
      interaction: (id) => (id ? interactions[id] : undefined),
    };
    return toAttention(inbox.inbox, show, inbox.openCount, inbox.dismissedCount, look);
  }, [inbox, show, projects, tasks, sessions, interactions]);

  // What the app has asked for starts being pushed; each is pushed only when it changes.
  const wanted = useRef(new Set<string>());
  const sent = useRef(new Map<string, string>());
  const push = (type: string, key: string, value: unknown) => {
    if (!wanted.current.has(type)) return;
    const json = JSON.stringify(value);
    if (sent.current.get(type) === json) return;
    sent.current.set(type, json);
    void postNative({ type, [key]: value });
  };
  // Other runtimes' sessions (session feeds) reach only an app that asked for them
  // (`includeExternal`): an older app keeps its managed-only lists and counts.
  const [external, setExternal] = useState(false);
  const feeds = useSessionFeeds();
  const feedHosts = useSyncStore((s) => s.hosts);
  const feedRows = useMemo(() => feedAttention(feeds, feedHosts), [feeds, feedHosts]);
  const extNav = useMemo(() => withExternalNav(wireNav, feedRows.length), [wireNav, feedRows]);
  const extSessions = useMemo(
    () => withExternalSessions(wireSessions, model.external, model.externalCounts),
    [wireSessions, model.external, model.externalCounts],
  );
  const extAttention = useMemo(
    () => withExternalAttention(wireAttention, feedRows),
    [wireAttention, feedRows],
  );
  useEffect(() => push("nav", "nav", external ? extNav : wireNav));
  useEffect(() => push("sessions", "list", external ? extSessions : wireSessions));
  useEffect(() => push("attention", "list", external ? extAttention : wireAttention));
  const me = auth.status === "authenticated" && auth.me ? toMe(auth.me) : null;
  const meJson = JSON.stringify(me);
  // biome-ignore lint/correctness/useExhaustiveDependencies: pushed when the account changes
  useEffect(() => {
    if (auth.status === "checking") return;
    void postNative({ type: "me", me });
  }, [meJson, auth.status]);

  const latest = useRef({
    wireNav,
    wireSessions,
    wireAttention,
    extNav,
    extSessions,
    extAttention,
    external,
    model,
    inbox,
    nav,
    setShow,
  });
  latest.current = {
    wireNav,
    wireSessions,
    wireAttention,
    extNav,
    extSessions,
    extAttention,
    external,
    model,
    inbox,
    nav,
    setShow,
  };

  useEffect(() => {
    const answer = (type: string, value: unknown) => {
      wanted.current.add(type);
      sent.current.set(type, JSON.stringify(value));
      return value;
    };
    const call = (name: string, args: Record<string, unknown> = {}): Promise<unknown> =>
      guard(async () => {
        const l = latest.current;
        // Asked once, remembered for every later answer and push of this page.
        const ext = l.external || args.includeExternal === true;
        if (ext && !l.external) setExternal(true);
        switch (name) {
          case "me": {
            const status = await checkAuth();
            if (status === "unauthenticated") return null;
            if (status === "error") throw new BridgeError("offline", "Couldn't reach PiFi");
            const m = useAuth.getState().me;
            return m ? toMe(m) : null;
          }
          case "nav":
            return answer("nav", ext ? l.extNav : l.wireNav);
          case "route": {
            if (typeof args.path !== "string") throw bad("path");
            return toRoute(args.path, l.nav);
          }
          case "sessions":
            return answer("sessions", ext ? l.extSessions : l.wireSessions);
          case "setSessionList": {
            const next = { ...l.model.prefs };
            if (args.filter !== undefined) {
              if (typeof args.filter !== "string" || readNavFilter(args.filter) !== args.filter)
                throw bad("filter");
              next.filter = readNavFilter(args.filter);
            }
            if (args.query !== undefined) {
              if (typeof args.query !== "string") throw bad("query");
              next.query = args.query;
            }
            if (args.groupBy !== undefined) {
              const g = NAV_GROUPINGS.find((x) => x.value === args.groupBy);
              if (!g) throw bad("groupBy");
              next.groupBy = g.value;
            }
            if (args.sort !== undefined) {
              const s = NAV_SORTS.find((x) => x.value === args.sort);
              if (!s) throw bad("sort");
              next.sort = s.value;
            }
            if (args.needsInputFirst !== undefined) next.needsInputFirst = !!args.needsInputFirst;
            if (args.showSubagents !== undefined) next.showSubagents = !!args.showSubagents;
            l.model.setPrefs(next);
            if (args.scopeId !== undefined) {
              if (args.scopeId !== null && typeof args.scopeId !== "string") throw bad("scopeId");
              l.model.setSelectedScopeId(args.scopeId);
            }
            return null;
          }
          case "sessionAction": {
            const id = args.id;
            if (typeof id !== "string") throw bad("id");
            switch (args.action) {
              case "stop":
                await codeApi.clearQueue(id);
                await codeApi.stop(id);
                return null;
              case "archive":
                await codeApi.archive(id);
                return null;
              case "unarchive":
                await codeApi.unarchive(id);
                return null;
              case "clear":
                await clearNeedsInput(id);
                return null;
              case "rename": {
                const title = typeof args.title === "string" ? args.title.trim() : "";
                if (!title) throw bad("title");
                await codeApi.rename(id, title);
                return null;
              }
              default:
                throw bad("action");
            }
          }
          case "attention":
            return answer("attention", ext ? l.extAttention : l.wireAttention);
          case "setAttentionShow": {
            if (args.show !== "open" && args.show !== "dismissed" && args.show !== "history")
              throw bad("show");
            l.setShow(args.show);
            return null;
          }
          case "attentionAction": {
            const row = l.inbox.inbox.ordered.find((r) => r.key === args.key);
            if (row?.kind !== "item") throw bad("key");
            if (args.action === "dismiss") await acknowledgeItem(row.item);
            else if (args.action === "clear") await dismissAttentionItem(row.item);
            else throw bad("action");
            return null;
          }
          default:
            throw new BridgeError("unknown_call", `Unknown call ${name}`);
        }
      });
    (window as unknown as { pifiBridge?: unknown }).pifiBridge = { call };
    void postNative({ type: "ready", version: BRIDGE_VERSION });
    return () => {
      delete (window as unknown as { pifiBridge?: unknown }).pifiBridge;
    };
  }, []);

  return null;
}
