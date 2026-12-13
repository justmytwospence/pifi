// @vitest-environment happy-dom
import type { Session } from "@pifi/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { PoliciesSection } from "../src/features/settings/PoliciesSection";
import { policiesApi } from "../src/features/settings/policiesApi";
import { useSyncStore } from "../src/sync/store";

vi.mock("../src/features/config/useConfigStatus", () => ({
  useConfigStatus: () => ({ status: null }),
  lockedReason: () => null,
}));
vi.mock("../src/features/settings/policiesApi", () => ({
  policiesApi: {
    list: vi.fn(async () => []),
    settings: vi.fn(async () => ({ revision: 1, modelClassifications: [] })),
    test: vi.fn(),
  },
}));

const managed: Session = {
  id: "managed",
  title: "Managed Pi",
  runtime: "idle",
  connectivity: "connected",
  archivedAt: null,
  nativeHandle: null,
  bridge: {
    version: 1,
    runtimeId: "bridge",
    nativeSessionId: "native",
    agentTools: true,
    messageDelivery: true,
    policyState: "active",
    policyPhases: ["tool_call", "request"],
  },
} as Session;
const external: Session = {
  ...managed,
  id: "external",
  title: "My terminal",
  external: { client: null },
  bridge: { ...managed.bridge!, policyState: "unsupported", policyPhases: [] },
};

afterEach(() => {
  cleanup();
  useSyncStore.setState({ sessions: {} });
  vi.clearAllMocks();
});

it("switches to a clean request sample and disables testing when the enrolled binding is lost", async () => {
  const testSample = vi.mocked(policiesApi.test).mockResolvedValue({
    verdict: "ASK",
    reason: "Request result",
    trace: [],
    proposedStateUpdates: {},
    enforcement: { phases: ["request"], modelRequest: false, explanation: "Policy test" },
  });
  useSyncStore.setState({ sessions: { managed, external } });
  await act(async () => {
    render(
      <MemoryRouter>
        <PoliciesSection />
      </MemoryRouter>,
    );
  });
  const session = screen.getByRole<HTMLSelectElement>("combobox", { name: "Session" });
  const phase = screen.getByRole<HTMLSelectElement>("combobox", { name: "Phase" });
  const test = screen.getByRole<HTMLButtonElement>("button", { name: "Test", exact: true });
  fireEvent.change(session, { target: { value: managed.id } });
  expect(phase.value).toBe("tool_call");
  fireEvent.change(screen.getByRole("textbox", { name: "Command" }), {
    target: { value: "echo must-not-carry-over" },
  });
  fireEvent.change(session, { target: { value: external.id } });
  expect(phase.value).toBe("request");
  expect(phase.querySelector<HTMLOptionElement>('option[value="tool_call"]')?.disabled).toBe(true);
  expect(screen.queryByRole("textbox", { name: "Command" })).toBeNull();
  fireEvent.click(test);
  await waitFor(() => expect(screen.getByText(/Request result/)).toBeTruthy());
  expect(testSample).toHaveBeenCalledExactlyOnceWith({
    sessionId: external.id,
    phase: "request",
    tool: null,
    request: { method: "task.create", args: {} },
  });
  act(() =>
    useSyncStore.setState({ sessions: { managed, external: { ...external, bridge: undefined } } }),
  );
  expect(test.disabled).toBe(true);
  expect(screen.queryByText(/Request result/)).toBeNull();
  expect(phase.value).toBe("request");
});
