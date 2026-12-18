// @vitest-environment happy-dom
import type { OpenDestination, OpenEntry, OpenPreview, OpenResult } from "@pifi/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OpenInClientDialog,
  openInClient,
  useOpenInClient,
} from "../src/features/clients/OpenInClient";

const HERDR = "herdr:default@mac-pro";
const fetcher = vi.fn<typeof fetch>();

const dest = (patch: Partial<OpenDestination> = {}): OpenDestination => ({
  clientId: HERDR,
  kind: "herdr",
  name: "default",
  machine: "mac-pro",
  available: true,
  reason: null,
  layout: "Repository → worktree → tab",
  ...patch,
});

const entry = (n: number, patch: Partial<OpenEntry> = {}): OpenEntry => ({
  sessionId: `ses_${n}`,
  project: "uplft",
  branch: `fix-${n}`,
  title: `Fix ${n}`,
  status: "open",
  ...patch,
});

const preview = (patch: Partial<OpenPreview> = {}): OpenPreview => ({
  previewId: "prv_1",
  clientId: HERDR,
  expiresAt: "2026-12-15T10:01:00.000Z",
  entries: [1, 2, 3, 4, 5, 6].map((n) => entry(n)),
  notStarted: 2,
  layout: "Repository → worktree → tab",
  excluded: [],
  ...patch,
});

let destinations: OpenDestination[] = [];
let previews: (OpenPreview | { status: number; message: string })[] = [];
let receipts: OpenResult[] = [];
let confirm: Response | null = null;

const failure = (status: number, message: string) =>
  Response.json({ error: { code: "conflict", message } }, { status });

const calls = (method: string, part: string) =>
  fetcher.mock.calls.filter(
    ([u, init]) => String(u).includes(part) && (init?.method ?? "GET") === method,
  );

/** Confirmations: POST …/open, not the preview. */
const confirms = () => calls("POST", "").filter(([u]) => String(u).endsWith("/open"));

beforeEach(() => {
  destinations = [dest()];
  previews = [preview()];
  receipts = [];
  confirm = null;
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockImplementation(async (url, init) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    if (u === "/api/clients/open-destinations") return Response.json(destinations);
    if (u.endsWith("/open-preview")) {
      const next = previews.length > 1 ? previews.shift()! : previews[0]!;
      return "previewId" in next ? Response.json(next) : failure(next.status, next.message);
    }
    if (method === "POST" && u.endsWith("/open")) {
      return (
        confirm ??
        Response.json({ requestId: "req_1", state: "opening", entries: [] } satisfies OpenResult, {
          status: 202,
        })
      );
    }
    if (u.includes("/open/req_1")) {
      const next = receipts.length > 1 ? receipts.shift()! : receipts[0]!;
      return Response.json(next);
    }
    return Response.json({});
  });
});

afterEach(() => {
  cleanup();
  useOpenInClient.setState({ request: null });
  vi.unstubAllGlobals();
});

function mount() {
  return render(
    <MemoryRouter>
      <button type="button">Invoker</button>
      <OpenInClientDialog />
    </MemoryRouter>,
  );
}

function ask(label = "Weekday work", kind: "run" | "project" | "scope" | "session" = "run") {
  act(() => openInClient({ kind, id: "wki_1" }, label));
}

describe("Open in…", () => {
  it("lists clients as kind · name · machine and says why one cannot be chosen", async () => {
    destinations = [
      dest(),
      dest({
        clientId: "tmux:main@nuc",
        kind: "tmux",
        name: "main",
        machine: "nuc",
        available: false,
        reason: "Not connected",
      }),
      dest({
        clientId: "herdr:old@mac",
        name: "old",
        machine: "mac",
        available: false,
        reason: "Client update required",
      }),
    ];
    // Two or more clients, one ready: it is preselected, nothing is confirmed.
    mount();
    ask();
    await screen.findByTestId("open-preview");
    const picker = screen.getByRole("group", { name: "Open in…" });
    expect(within(picker).getByRole("radio", { name: /herdr · default · mac-pro/ })).toHaveProperty(
      "checked",
      true,
    );
    const off = within(picker).getByRole("radio", { name: /tmux · main · nuc/ });
    expect(off).toHaveProperty("disabled", true);
    expect(picker.textContent).toContain("Not connected");
    expect(picker.textContent).toContain("Client update required");
    // Capable clients first.
    expect(within(picker).getAllByRole("radio")[0]).toHaveProperty("disabled", false);
    expect(confirms()).toHaveLength(0);
  });

  it("does not preselect when several clients are ready, and previews the one chosen", async () => {
    destinations = [dest(), dest({ clientId: "herdr:other@mac", name: "other", machine: "mac" })];
    mount();
    ask();
    const radio = await screen.findByRole("radio", { name: /other · mac/ });
    expect(calls("POST", "open-preview")).toHaveLength(0);
    fireEvent.click(radio);
    await screen.findByTestId("open-preview");
    expect(String(calls("POST", "open-preview")[0]![0])).toBe(
      `/api/clients/${encodeURIComponent("herdr:other@mac")}/open-preview`,
    );
  });

  it("says No client available with a link to Settings › Clients", async () => {
    destinations = [dest({ available: false, reason: "Offline" })];
    mount();
    ask();
    const none = await screen.findByTestId("open-no-client");
    expect(none.textContent).toContain("No client available");
    expect(
      within(none)
        .getByRole("link", { name: /Settings › Clients/ })
        .getAttribute("href"),
    ).toBe("/settings/clients");
    expect(calls("POST", "open-preview")).toHaveLength(0);
  });

  it("previews six to open and two not started, and asks nothing of the client before confirming", async () => {
    mount();
    ask();
    const body = await screen.findByTestId("open-preview");
    expect(within(body).getByTestId("open-counts").textContent).toBe(
      "To open 6Already open 0Unavailable 0Not started yet 2",
    );
    expect(body.textContent).toContain("Layout: Repository → worktree → tab");
    expect(body.textContent).toContain("Opens once. Your mirror won’t change.");
    expect(within(body).getByRole("region", { name: "uplft · fix-1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open 6 sessions" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(JSON.parse(String(calls("POST", "open-preview")[0]![1]!.body))).toEqual({
      target: { kind: "run", id: "wki_1" },
    });
    expect(confirms()).toHaveLength(0);
  });

  it("shows Already open and Unavailable rows, with reasons, and does not offer them", async () => {
    previews = [
      preview({
        entries: [
          entry(1),
          entry(2, { status: "already" }),
          entry(3, { status: "unavailable", reason: "Its host is offline" }),
        ],
        notStarted: 0,
        excluded: [{ reason: "Stopped sessions", count: 4 }],
      }),
    ];
    mount();
    ask();
    const body = await screen.findByTestId("open-preview");
    expect(within(body).getByTestId("open-counts").textContent).toBe(
      "To open 1Already open 1Unavailable 1Not started yet 0",
    );
    expect(body.textContent).toContain("Fix 3 · Unavailable (Its host is offline)");
    expect(body.textContent).toContain("4 left out: Stopped sessions");
    expect(within(body).getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Open 1 session" })).toBeTruthy();
  });

  it("opens only the checked sessions and disables the button at zero", async () => {
    mount();
    ask();
    await screen.findByTestId("open-preview");
    fireEvent.click(screen.getByRole("checkbox", { name: "Fix 5" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Fix 6" }));
    expect(screen.getByRole("button", { name: "Open 4 sessions" })).toBeTruthy();
    for (const n of [1, 2, 3, 4])
      fireEvent.click(screen.getByRole("checkbox", { name: `Fix ${n}` }));
    expect(screen.getByRole("button", { name: "Open 0 sessions" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Fix 2" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Fix 3" }));
    fireEvent.click(screen.getByRole("button", { name: "Open 2 sessions" }));
    await screen.findByTestId("open-receipt");
    const sent = confirms();
    expect(sent).toHaveLength(1);
    expect(String(sent[0]![0])).toBe(`/api/clients/${encodeURIComponent(HERDR)}/open`);
    expect(JSON.parse(String(sent[0]![1]!.body))).toEqual({
      previewId: "prv_1",
      sessionIds: ["ses_2", "ses_3"],
    });
  });

  it("follows the receipt every second and keeps what failed", async () => {
    const rows = (status: OpenEntry["status"], reason?: string): OpenEntry[] =>
      [1, 2].map((n) =>
        entry(n, n === 2 ? { status, ...(reason ? { reason } : {}) } : { status: "opened" }),
      );
    receipts = [
      { requestId: "req_1", state: "opening", entries: [] },
      { requestId: "req_1", state: "complete", entries: rows("failed", "No matching checkout") },
    ];
    previews = [preview({ entries: [entry(1), entry(2)], notStarted: 0 })];
    mount();
    ask();
    await screen.findByTestId("open-preview");
    fireEvent.click(screen.getByRole("button", { name: "Open 2 sessions" }));
    expect((await screen.findByTestId("open-receipt")).textContent).toContain("Opening…");
    await waitFor(
      () => expect(screen.getByTestId("open-receipt").textContent).toContain("Opened 1 of 2"),
      {
        timeout: 4000,
      },
    );
    expect(screen.getByTestId("open-receipt").textContent).toContain(
      "Fix 2 · Failed (No matching checkout)",
    );
    expect(screen.getByRole("button", { name: "Refresh preview" })).toBeTruthy();
    expect(confirms()).toHaveLength(1);
  });

  it("tells you to refresh when the client never confirmed", async () => {
    receipts = [
      {
        requestId: "req_1",
        state: "unknown",
        entries: [entry(1, { status: "unconfirmed" }), entry(2, { status: "opened" })],
      },
    ];
    previews = [preview({ entries: [entry(1), entry(2)], notStarted: 0 })];
    mount();
    ask();
    await screen.findByTestId("open-preview");
    fireEvent.click(screen.getByRole("button", { name: "Open 2 sessions" }));
    await waitFor(
      () => expect(screen.getByTestId("open-receipt").textContent).toContain("Couldn’t confirm"),
      {
        timeout: 4000,
      },
    );
    expect(screen.getByTestId("open-receipt").textContent).toContain("Fix 1 · Not confirmed");
    // A new preview, never an automatic resend.
    previews = [preview({ previewId: "prv_2", entries: [entry(1)], notStarted: 0 })];
    fireEvent.click(screen.getByRole("button", { name: "Refresh preview" }));
    await screen.findByRole("button", { name: "Open 1 session" });
    expect(confirms()).toHaveLength(1);
  });

  it("offers Refresh preview when the preview is stale, and asks again", async () => {
    previews = [
      { status: 409, message: "The client is offline." },
      preview({ entries: [entry(1)], notStarted: 0 }),
    ];
    mount();
    ask();
    expect((await screen.findByRole("alert")).textContent).toContain("The client is offline.");
    expect(screen.queryByRole("button", { name: /^Open \d/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh preview" }));
    await screen.findByRole("button", { name: "Open 1 session" });
    expect(calls("POST", "open-preview")).toHaveLength(2);
  });

  it("refreshes after a stale confirmation instead of resending it", async () => {
    confirm = failure(409, "Preview expired. Refresh preview.");
    previews = [preview({ entries: [entry(1)], notStarted: 0 })];
    mount();
    ask();
    await screen.findByTestId("open-preview");
    fireEvent.click(screen.getByRole("button", { name: "Open 1 session" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Preview expired");
    expect(
      screen.queryByRole("button", { name: "Open 1 session" })?.hasAttribute("disabled"),
    ).not.toBe(false);
    confirm = null;
    fireEvent.click(screen.getByRole("button", { name: "Refresh preview" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open 1 session" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(confirms()).toHaveLength(1);
  });

  it("ignores a late preview for a target the dialog has moved off", async () => {
    let release: (r: Response) => void = () => {};
    fetcher.mockImplementation(async (url, init) => {
      const u = String(url);
      if (u === "/api/clients/open-destinations") return Response.json(destinations);
      if (u.endsWith("/open-preview")) {
        const target = JSON.parse(String(init?.body)).target;
        if (target.kind === "run") {
          return new Promise<Response>((res, rej) => {
            release = res;
            init?.signal?.addEventListener("abort", () => rej(new DOMException("x", "AbortError")));
          });
        }
        return Response.json(preview({ entries: [entry(9, { title: "Second" })], notStarted: 0 }));
      }
      return Response.json({});
    });
    mount();
    ask("First", "run");
    await waitFor(() => expect(calls("POST", "open-preview")).toHaveLength(1));
    ask("Second", "project");
    await screen.findByRole("checkbox", { name: "Second" });
    release(Response.json(preview({ entries: [entry(1, { title: "First" })] })));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("checkbox", { name: "First" })).toBeNull();
  });

  it("closes without sending anything and gives focus back", async () => {
    mount();
    const invoker = screen.getByRole("button", { name: "Invoker" });
    invoker.focus();
    ask();
    await screen.findByTestId("open-preview");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("open-in-client")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(invoker));
    expect(confirms()).toHaveLength(0);
  });
});
