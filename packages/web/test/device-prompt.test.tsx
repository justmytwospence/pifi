// @vitest-environment happy-dom
import type { Interaction } from "@pifi/protocol";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DevicePromptView } from "../src/components/intent/DevicePromptView";

const CODE = "WXYZ-1234";
const prompt = {
  verificationUri: "https://login.example/device",
  userCode: CODE,
  expiresAt: "",
};
const interaction = {
  id: "int_d",
  sessionId: "ses_d",
  revision: 3,
  devicePrompt: true,
  state: "pending",
  title: "Sign in",
} as Interaction;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let reply: () => Response;
let fetched: ReturnType<typeof vi.fn>;
let visibility: DocumentVisibilityState;

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const show = (value: DocumentVisibilityState) => {
  visibility = value;
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
};

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  vi.stubGlobal("IntersectionObserver", undefined);
  prompt.expiresAt = new Date(Date.now() + 60_000).toISOString();
  reply = () => json(prompt);
  fetched = vi.fn(async () => reply());
  vi.stubGlobal("fetch", fetched);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reads the code on screen only, polls, and drops it in the background", async () => {
  const view = render(<DevicePromptView interaction={interaction} />);
  await settle();
  expect(screen.getByTestId("device-code").textContent).toBe(CODE);
  expect(screen.getByText("login.example")).toBeTruthy();
  const link = screen.getByRole("link", { name: /Open sign-in page/ });
  expect(link.getAttribute("href")).toBe(prompt.verificationUri);
  expect(link.getAttribute("rel")).toContain("noopener");
  expect(String(fetched.mock.calls[0]![0])).toBe(
    "/api/sessions/ses_d/interactions/int_d/device-prompt?revision=3",
  );
  await settle(2000);
  expect(fetched).toHaveBeenCalledTimes(2);

  show("hidden");
  expect(screen.queryByText(CODE)).toBeNull();
  await settle(10_000);
  expect(fetched).toHaveBeenCalledTimes(2);

  show("visible");
  await settle();
  expect(screen.getByText(CODE)).toBeTruthy();
  view.unmount();
  await settle(10_000);
  expect(fetched).toHaveBeenCalledTimes(3);
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(CODE);
});

it("stops at expiry and when the request is stale", async () => {
  render(<DevicePromptView interaction={interaction} />);
  await settle();
  await settle(60_000);
  expect(screen.queryByText(CODE)).toBeNull();
  expect(screen.getByText(/code expired/)).toBeTruthy();
  const calls = fetched.mock.calls.length;
  await settle(10_000);
  expect(fetched).toHaveBeenCalledTimes(calls);

  cleanup();
  reply = () => json({ error: { code: "conflict", message: "stale" } }, 409);
  render(<DevicePromptView interaction={interaction} />);
  await settle();
  expect(screen.getByText(/no longer waiting/)).toBeTruthy();
});

it("cancels through the ordinary answer and never links anything but https", async () => {
  reply = () => json({ ...prompt, verificationUri: "javascript:alert(1)" });
  render(<DevicePromptView interaction={interaction} />);
  await settle();
  expect(screen.queryByRole("link")).toBeNull();
  reply = () => json({ status: "answered" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await settle();
  const [url, init] = fetched.mock.calls.at(-1)!;
  expect(String(url)).toBe("/api/interactions/int_d/answer");
  expect(JSON.parse(String((init as RequestInit).body))).toEqual({
    revision: 3,
    response: { kind: "cancel" },
  });
});

it("reads nothing once the request is settled", async () => {
  render(<DevicePromptView interaction={{ ...interaction, state: "resolved" }} />);
  await settle(5000);
  expect(fetched).not.toHaveBeenCalled();
  expect(screen.queryByRole("button")).toBeNull();
});
