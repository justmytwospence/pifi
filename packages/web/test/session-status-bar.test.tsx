// @vitest-environment happy-dom
import type { Host, Session } from "@pifi/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "../src/components/ui/Toast";
import { codeApi } from "../src/features/code/api";
import type { SessionContext } from "../src/features/code/hooks";
import type { SessionActions } from "../src/features/code/SessionActions";
import { SessionStatusBar } from "../src/features/code/SessionStatusBar";
import { session } from "./fixtures";

vi.mock("../src/components/ui/Toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const actions = { canResume: false, busy: {} } as SessionActions;
const stale = (patch: Partial<Session> = {}) =>
  session("s", { nativeHandle: "native", connectorStale: true, piRefresh: "reload", ...patch });
const context = (s: Session, patch: Partial<SessionContext> = {}): SessionContext => ({
  session: s,
  host: { capabilities: { sessionControls: true } } as Host,
  hostName: "Host",
  link: "connected",
  project: undefined,
  workspace: undefined,
  run: null,
  task: undefined,
  control: "none",
  adapters: [],
  ...patch,
});
const view = (ctx: SessionContext) => (
  <MemoryRouter>
    <SessionStatusBar ctx={ctx} actions={actions} />
  </MemoryRouter>
);

beforeEach(() => vi.restoreAllMocks());
afterEach(cleanup);

describe("Pi refresh notice", () => {
  it("explains running and waiting, then offers reload when idle", () => {
    const { rerender } = render(view(context(stale({ runtime: "running" }))));
    expect(screen.getByTestId("pi-outdated").textContent).toContain(
      "Reload Pi when this turn finishes.",
    );
    expect(screen.queryByRole("button", { name: /Reload Pi/ })).toBeNull();
    rerender(view(context(stale({ runtime: "waiting_input" }))));
    expect(screen.getByTestId("pi-outdated").textContent).toContain(
      "Answer Pi first, then reload when the turn finishes.",
    );
    rerender(view(context(stale())));
    expect(screen.getByRole("button", { name: "Reload Pi" }).className).toContain("min-h-11");
  });

  it("suppresses only the outdated notice during an automatic update without calling the API", () => {
    const reload = vi.spyOn(codeApi, "reload");
    const restart = vi.spyOn(codeApi, "restart");
    const { rerender } = render(view(context(stale({ connectorUpdatePending: true }))));
    expect(screen.queryByTestId("pi-outdated")).toBeNull();
    expect(screen.getByTestId("policies-not-enforced")).toBeTruthy();
    rerender(view(context(stale({ connectorUpdatePending: true, external: { client: null } }))));
    expect(screen.queryByTestId("pi-outdated")).toBeNull();
    expect(screen.queryByTestId("policies-not-enforced")).toBeNull();
    rerender(view(context(stale({ connectorUpdatePending: false }))));
    expect(screen.getByRole("button", { name: "Reload Pi" })).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
  });

  it("keeps a pending mutation visible and disabled, reports errors, retries, and waits for synced staleness", async () => {
    let reject!: (error: Error) => void;
    const reload = vi
      .spyOn(codeApi, "reload")
      .mockImplementationOnce(
        () =>
          new Promise((_, r) => {
            reject = r;
          }),
      )
      .mockResolvedValueOnce(undefined as never);
    const { rerender } = render(view(context(stale())));
    fireEvent.click(screen.getByRole("button", { name: "Reload Pi" }));
    rerender(view(context(stale({ runtime: "running" }))));
    const pending = screen.getByRole("button", { name: "Reloading…" }) as HTMLButtonElement;
    expect(pending.disabled).toBe(true);
    fireEvent.click(pending);
    expect(reload).toHaveBeenCalledTimes(1);
    await act(async () => reject(new Error("Host failed")));
    expect(toast.error).toHaveBeenCalledWith("Host failed");
    rerender(view(context(stale())));
    fireEvent.click(screen.getByRole("button", { name: "Reload Pi" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Reload Pi" })).toBeTruthy());
    expect(screen.getByTestId("pi-outdated")).toBeTruthy();
    rerender(
      view(
        context(
          stale({
            connectorStale: false,
            bridge: { policyState: "enforced" } as Session["bridge"],
          }),
        ),
      ),
    );
    expect(screen.queryByTestId("pi-outdated")).toBeNull();
  });

  it("uses restart wording and dispatch for restart actions", () => {
    const restart = vi.spyOn(codeApi, "restart").mockResolvedValue(undefined as never);
    const { rerender } = render(
      view(context(stale({ piRefresh: "restart", runtime: "waiting_input" }))),
    );
    expect(screen.getByTestId("pi-outdated").textContent).toContain(
      "Answer Pi first, then restart when the turn finishes.",
    );
    rerender(view(context(stale({ piRefresh: "restart", runtime: "running" }))));
    expect(screen.getByTestId("pi-outdated").textContent).toContain(
      "Restart Pi when this turn finishes.",
    );
    rerender(view(context(stale({ piRefresh: "restart" }))));
    fireEvent.click(screen.getByRole("button", { name: "Restart Pi" }));
    expect(restart).toHaveBeenCalledWith("s");
  });

  it("does not offer an action or waiting hint when unavailable", () => {
    const cases = [
      context(stale({ piRefresh: "manual", runtime: "running" })),
      context(stale({ runtime: "running" }), { link: "unreachable" }),
      context(stale({ runtime: "running" }), { host: { capabilities: {} } as Host }),
      context(stale({ runtime: "running", nativeHandle: null })),
    ];
    const { rerender } = render(view(cases[0]));
    for (const ctx of cases) {
      rerender(view(ctx));
      const notice = screen.getByTestId("pi-outdated");
      expect(within(notice).queryByRole("button")).toBeNull();
      expect(notice.textContent).not.toContain("when this turn finishes");
    }
  });

  it("does not show a policy warning for an enrolled session", () => {
    const external = { client: null };
    const { rerender } = render(view(context(stale({ external, connectorStale: false }))));
    expect(screen.queryByTestId("policies-not-enforced")).toBeNull();
    rerender(
      view(
        context(
          stale({
            external,
            connectorStale: false,
            bridge: { policyState: "unsupported" } as Session["bridge"],
          }),
        ),
      ),
    );
    expect(screen.queryByTestId("policies-not-enforced")).toBeNull();
    rerender(view(context(stale({ external, piRefresh: "reload" }))));
    expect(screen.getByTestId("pi-outdated")).toBeTruthy();
  });

  it("offers refresh for absent policy support but not while initialization is pending", () => {
    const { rerender } = render(
      view(context(stale({ connectorStale: false, runtime: "running" }))),
    );
    expect(screen.getByTestId("policies-not-enforced").textContent).toContain(
      "Reload Pi when this turn finishes.",
    );
    rerender(
      view(
        context(
          stale({
            connectorStale: false,
            bridge: { policyState: "initializing" } as Session["bridge"],
          }),
        ),
      ),
    );
    const notice = screen.getByTestId("policies-not-enforced");
    expect(within(notice).queryByRole("button")).toBeNull();
    expect(notice.textContent).not.toContain("Reload Pi");
  });
});
