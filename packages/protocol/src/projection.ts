import { trackerText } from "./contributions.js";
import type { Interaction, Panel, TranscriptItem } from "./entities.js";
import { downgradeUINode, downgradeV3UINode, type UINode } from "./ui.js";

/**
 * Host feature, negotiated in `welcome`: the coordinator reads tool views, the v2 UI nodes, the
 * tracker and badge placements and an interaction's kind and tool call. A host whose coordinator
 * did not echo it sends the same events in their earlier shape (`projectHostEvent`).
 */
export const ADAPTER_CONTRACT_FEATURE = "adapterContract.v2";
/** Host feature: the host answers `session.clearQueue`. */
export const QUEUE_CLEAR_FEATURE = "queueClear.v1";
/** Host feature: the host answers `session.mcp` and `session.mcpAction`. */
export const MCP_FEATURE = "mcp.v1";
/** Host feature: the host answers `session.mcpSignIn` (Sign in from PiFi in any session). */
export const MCP_SIGN_IN_FEATURE = "mcpSignIn.v1";
/** Host feature: the host answers `session.devicePrompt` and marks interactions that have one. */
export const DEVICE_PROMPT_FEATURE = "devicePrompt.v1";
/** Host feature: the host answers `host.providers` and `host.providerSignIn` (model provider sign-in from PiFi). */
export const PROVIDER_SIGN_IN_FEATURE = "providerSignIn.v1";
/** Host feature: the host answers `host.activity`. `hostActivity.v1` already means input idle time. */
export const HOST_QUEUE_ACTIVITY_FEATURE = "hostQueueActivity.v1";
/** Host feature: the host runs `session.start` with `role: "overseer"` (the Desk). */
export const OVERSEER_FEATURE = "overseer.v1";

/** Contract, host and client feature: a suggestion may carry `accept` or `submit` for Pi's terminal. */
export const SUGGESTION_HANDOFF_FEATURE = "composer.suggestions.v2";

/** What a reader of adapter-made UI understands. */
export interface UiReader {
  /** Typed contributions (`adapter.slots.v1`). */
  slots: boolean;
  /** Custom message cards (`timeline.cards.v1`). */
  cards: boolean;
  /** `ToolItemData.view` (`tool.views.v1`). */
  views: boolean;
  /** checklist, facts, rows, badge, `section.open` and URL refs (`ui.nodes.v2`). */
  nodes: boolean;
  /** `composer.tracker` and `session.badge` (`adapter.trackers.v1`). */
  trackers: boolean;
  /** `composer.suggestion` (`composer.suggestions.v1`). */
  suggestions: boolean;
  /** `suggestion.accept` and `suggestion.submit` (`composer.suggestions.v2`). */
  handoff: boolean;
  /** Footer roles, quick actions, and per-row actions (`composer.footer.v1`). */
  footer: boolean;
  /** Log nodes, action effects, composer actions and `tracker.detail` (`adapter.ui.v3`). */
  v3: boolean;
  /** Action outcomes and the `keyboard.shortcut` placement (`adapter.ui.v4`). */
  v4: boolean;
  /** `tracker.tone` and `tracker.icon` (`adapter.ui.v5`). */
  v5: boolean;
  /** `composer.editor` (`adapter.ui.v6`). */
  v6: boolean;
}

export const FULL_UI_READER: UiReader = {
  slots: true,
  cards: true,
  views: true,
  nodes: true,
  trackers: true,
  suggestions: true,
  handoff: true,
  footer: true,
  v3: true,
  v4: true,
  v5: true,
  v6: true,
};
/** A reader from before contract v2: typed contributions and cards, nothing newer. */
export const V1_UI_READER: UiReader = {
  slots: true,
  cards: true,
  views: false,
  nodes: false,
  trackers: false,
  suggestions: false,
  handoff: false,
  footer: false,
  v3: false,
  v4: false,
  v5: false,
  v6: false,
};

const node = (n: UINode, reader: UiReader): UINode => {
  const m = reader.v3 ? n : downgradeV3UINode(n);
  return reader.nodes ? m : downgradeUINode(m);
};

function stripRowActions(n: UINode): UINode {
  switch (n.t) {
    case "rows":
      return n.rows.some((r) => r.actions !== undefined)
        ? {
            t: "rows",
            rows: n.rows.map(({ actions: _a, ...rest }) => rest),
          }
        : n;
    case "section": {
      const children = n.children.map(stripRowActions);
      return children.some((c, i) => c !== n.children[i]) ? { ...n, children } : n;
    }
    case "list": {
      const items = n.items.map(stripRowActions);
      return items.some((c, i) => c !== n.items[i]) ? { ...n, items } : n;
    }
    case "tabs": {
      const tabs = n.tabs.map((tab) => {
        const children = tab.children.map(stripRowActions);
        return children.some((c, i) => c !== tab.children[i]) ? { ...tab, children } : tab;
      });
      return tabs.some((t, i) => t !== n.tabs[i]) ? { ...n, tabs } : n;
    }
    default:
      return n;
  }
}

/**
 * The panel without the subscription readings a tracker may carry (`quota.windows.v1`). They are
 * for the coordinator's forecasts alone: it takes them off before it stores or shows a panel, and
 * a host takes them off for a coordinator that does not know them.
 */
export function withoutQuota(panel: Panel): Panel {
  if (panel.contribution?.tracker?.quota === undefined) return panel;
  const { quota: _quota, ...tracker } = panel.contribution.tracker;
  return { ...panel, contribution: { ...panel.contribution, tracker } };
}

/**
 * The panel for a reader without `composer.suggestions.v2`, which would refuse the new fields. An
 * offer loses `accept` and can still be copied. One that is only left to submit is removed: Pi
 * withdrew it when it was accepted, and that is all such a reader was ever told.
 */
export function withoutHandoff(panel: Panel): Panel {
  const suggestion = panel.contribution?.suggestion;
  if (!panel.contribution || !suggestion) return panel;
  if (suggestion.submit !== undefined) {
    const { contribution: _c, state: _s, ...rest } = panel;
    return { ...rest, node: null, webRenderer: false };
  }
  if (suggestion.accept === undefined) return panel;
  const { accept: _a, ...offer } = suggestion;
  return { ...panel, contribution: { ...panel.contribution, suggestion: offer } };
}

export function projectPanel(panel: Panel, reader: UiReader): Panel {
  let out = withoutQuota(panel);
  if (!reader.handoff) out = withoutHandoff(out);
  if (!reader.v4 && out.contribution?.placement === "keyboard.shortcut") {
    const { contribution: _c, state: _s, ...rest } = out;
    return { ...rest, node: null, webRenderer: false };
  }
  if (!reader.v6 && out.contribution?.placement === "composer.editor") {
    const { contribution: _c, state: _s, ...rest } = out;
    return { ...rest, node: null, webRenderer: false };
  }
  if (
    !reader.v5 &&
    out.contribution?.tracker &&
    (out.contribution.tracker.tone !== undefined || out.contribution.tracker.icon !== undefined)
  ) {
    const { tone: _t, icon: _i, ...tracker } = out.contribution.tracker;
    out = { ...out, contribution: { ...out.contribution, tracker } };
  }
  if (!reader.v3) {
    if (out.contribution?.placement === "composer.action") {
      // Nothing older can show a composer action: omit it for that reader.
      const { contribution: _c, state: _s, ...rest } = out;
      return { ...rest, node: null, webRenderer: false };
    }
    if (out.node !== null) {
      const n = downgradeV3UINode(out.node);
      if (n !== out.node) out = { ...out, node: n };
    }
    if (out.contribution?.tracker?.detail !== undefined) {
      const { detail: _d, ...tracker } = out.contribution.tracker;
      out = { ...out, contribution: { ...out.contribution, tracker } };
    }
  }
  if (out.node !== null && !reader.nodes) {
    const n = downgradeUINode(out.node);
    if (n !== out.node) out = { ...out, node: n };
  } else if (out.node !== null && !reader.footer) {
    const n = stripRowActions(out.node);
    if (n !== out.node) out = { ...out, node: n };
  }
  const placement = out.contribution?.placement;
  if (
    out.contribution?.tracker &&
    !reader.footer &&
    (out.contribution.tracker.role !== undefined ||
      out.contribution.tracker.quickAction !== undefined)
  ) {
    const { role: _r, quickAction: _q, ...tracker } = out.contribution.tracker;
    out = { ...out, contribution: { ...out.contribution, tracker } };
  }
  if (out.contribution && !reader.trackers && placement === "session.badge") {
    // Nothing older can show a badge: the panel is removed for that reader.
    const { contribution: _c, state: _s, ...rest } = out;
    return { ...rest, node: null, webRenderer: false };
  }
  if (out.contribution && !reader.suggestions && placement === "composer.suggestion") {
    // Nothing older can show a composer suggestion: omit it for that reader.
    const { contribution: _c, state: _s, ...rest } = out;
    return { ...rest, node: null, webRenderer: false };
  }
  if (out.contribution && !reader.trackers && placement === "composer.tracker") {
    const { tracker, actionId: _a, ...descriptor } = out.contribution;
    out = {
      ...out,
      contribution: { ...descriptor, placement: "composer.pill" },
      node:
        out.node === null
          ? null
          : { t: "text", text: trackerText(out.title, tracker).slice(0, 200) },
    };
  }
  if (reader.slots || !out.contribution) return out;
  const { contribution: _contribution, state: _state, ...legacy } = out;
  return {
    ...legacy,
    webRenderer: false,
    node: out.node === null ? null : { t: "text", text: out.mobileFallback ?? out.title },
  };
}

export function projectItem(item: TranscriptItem, reader: UiReader): TranscriptItem {
  if (item.kind === "tool") {
    let data = item.data;
    if (data.view !== undefined) {
      if (!reader.views) {
        const { view: _view, ...rest } = data;
        data = rest;
      } else if (data.view.detail !== undefined && !reader.nodes) {
        const detail = downgradeUINode(data.view.detail);
        if (detail !== data.view.detail) data = { ...data, view: { ...data.view, detail } };
      }
    }
    if (data.card !== null && !reader.nodes) {
      const card = downgradeUINode(data.card);
      if (card !== data.card) data = { ...data, card };
    }
    return data === item.data ? item : { ...item, data };
  }
  if (item.kind !== "notice") return item;
  if (!reader.cards) {
    const { customType: _customType, card: _card, adapterId: _adapterId, ...data } = item.data;
    return { ...item, data };
  }
  if (item.data.card && !reader.nodes) {
    const card = downgradeUINode(item.data.card);
    if (card !== item.data.card) return { ...item, data: { ...item.data, card } };
  }
  return item;
}

export function projectInteraction(interaction: Interaction, reader: UiReader): Interaction {
  if (reader.nodes) return interaction;
  const presentation = node(interaction.presentation, reader);
  return presentation === interaction.presentation ? interaction : { ...interaction, presentation };
}

/** A host event as a coordinator from before contract v2 reads it. */
export function projectHostEvent<E extends { type: string; data: unknown }>(event: E): E {
  switch (event.type) {
    case "panel.updated":
      return { ...event, data: projectPanel(event.data as Panel, V1_UI_READER) };
    case "transcript.item":
      return { ...event, data: projectItem(event.data as TranscriptItem, V1_UI_READER) };
    case "interaction.updated": {
      const {
        kind: _kind,
        display: _display,
        toolCallId: _toolCallId,
        devicePrompt: _devicePrompt,
        ...rest
      } = event.data as Interaction;
      return { ...event, data: projectInteraction(rest as Interaction, V1_UI_READER) };
    }
    default:
      return event;
  }
}
