// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";

const overseer = vi.hoisted(() => ({ enabled: false }));
vi.mock("../src/features/desk/api", () => ({
  getOverseer: async () => ({ settings: { enabled: overseer.enabled } }),
}));
vi.mock("../src/features/settings/NotificationsSection", () => ({
  NotificationEntry: () => <div>Notifications entry</div>,
}));
vi.mock("../src/app/NavBadge", () => ({ NavBadge: () => null }));

const { default: MoreView } = await import("../src/features/more");

afterEach(cleanup);

const view = () =>
  render(
    <MemoryRouter>
      <MoreView />
    </MemoryRouter>,
  );

it("groups the secondary pages, with no navigation editor or assistant", () => {
  overseer.enabled = false;
  view();
  for (const group of ["Activity & review", "Automation", "Manage"])
    expect(screen.getByRole("heading", { name: group })).toBeTruthy();
  expect(screen.getByRole("link", { name: /^Activity/ }).getAttribute("href")).toBe("/attention");
  expect(screen.getByText("Notifications entry")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(screen.queryByText("Ask PiFi")).toBeNull();
});

it("keeps a link to the settings of an enabled assistant", async () => {
  overseer.enabled = true;
  view();
  expect((await screen.findByRole("link", { name: /Ask PiFi/ })).getAttribute("href")).toBe(
    "/settings/ask",
  );
});
