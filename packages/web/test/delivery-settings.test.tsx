// @vitest-environment happy-dom
import {
  DELIVERY_CEILING_LABELS,
  DELIVERY_CEILINGS,
  Project,
  type ProjectDelivery,
  type Scope,
} from "@pifi/protocol";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DeliveryFields,
  deliveryDraft,
  deliveryFromDraft,
  deliveryProblems,
} from "../src/features/settings/DeliveryFields";
import { ProjectDetail } from "../src/features/settings/ProjectDetail";
import { ScopesSection } from "../src/features/settings/ScopesSection";
import { useSyncStore } from "../src/sync/store";

const now = "2026-11-02T10:00:00.000Z";
const alpha = Project.parse({
  id: "alpha",
  name: "alpha",
  repoIdentity: "https://github.com/acme/alpha",
  defaultProfileId: null,
  defaultHostId: null,
  maxConcurrentRuns: 1,
  automationEnabled: false,
  setupCommand: null,
  checks: [],
  workspaceSharing: "single_writer",
  createdAt: now,
  updatedAt: now,
});
const scope: Scope = {
  id: "board",
  name: "Board",
  mode: "all",
  sessionIds: [],
  hostIds: null,
  projectIds: [alpha.id],
  createdAt: now,
  updatedAt: now,
  source: {
    kind: "github",
    hostId: "source-host",
    owner: "acme",
    repositories: null,
    board: null,
    enabled: true,
    login: "me",
    lastSyncedAt: now,
    lastError: null,
    writeBack: false,
    moveShared: false,
  },
};

const fetcher = vi.fn<typeof fetch>();
const patches = () =>
  fetcher.mock.calls
    .filter(([, init]) => init?.method === "PATCH")
    .map(([url, init]) => ({ url: String(url), body: JSON.parse(String(init?.body)) }));

beforeEach(() => {
  fetcher.mockReset();
  fetcher.mockImplementation(async (_url, init) => {
    if (init?.method === "PATCH") return Response.json({});
    if (String(_url) === "/api/scopes") return Response.json([]);
    return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  useSyncStore.setState({ projects: { alpha }, scopes: { board: scope }, hydrated: true });
});
afterEach(() => {
  cleanup();
  useSyncStore.getState().reset();
  vi.unstubAllGlobals();
});

const profile = (patch: Partial<ProjectDelivery> = {}): ProjectDelivery => ({
  ceiling: "commit",
  base: null,
  branchTemplate: "{number}-{slug}",
  draft: true,
  previewUrl: null,
  protectedPaths: [],
  refreshEveryHours: 6,
  ...patch,
});

function Harness({ initial = profile() }: { initial?: ProjectDelivery }) {
  const [draft, setDraft] = useState(deliveryDraft(initial));
  return <DeliveryFields value={draft} onChange={setDraft} />;
}

describe("DeliveryFields", () => {
  it("renders the four ceilings and the other fields by their labels", () => {
    render(<Harness />);
    const select = screen.getByLabelText("Unattended work may") as HTMLSelectElement;
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual(
      DELIVERY_CEILINGS.map((c) => [c, DELIVERY_CEILING_LABELS[c]]),
    );
    expect(DELIVERY_CEILINGS).toHaveLength(4);
    expect(select.value).toBe("commit");
    expect(screen.getByLabelText(/Base branch/)).toBeTruthy();
    expect((screen.getByLabelText(/Branch name for issues/) as HTMLInputElement).value).toBe(
      "{number}-{slug}",
    );
    expect(screen.getByLabelText(/Preview URL/)).toBeTruthy();
    expect(screen.getByLabelText(/Never publish changes to/)).toBeTruthy();
    expect(screen.getByText(/Open pull requests as drafts/)).toBeTruthy();
  });

  it("shows the friendly messages for a bad branch name and preview URL", () => {
    render(<Harness initial={profile({ branchTemplate: "work", previewUrl: "ftp://x" })} />);
    expect(screen.getByText("Use {number} or {slug} in the branch name.")).toBeTruthy();
    expect(screen.getByText("Start the preview URL with https:// or http://.")).toBeTruthy();
  });

  it("asks how often to update from the base unless the project only plans", () => {
    render(<Harness />);
    const hours = screen.getByLabelText(/Update from the base at most every/) as HTMLInputElement;
    expect(hours.value).toBe("6");
    expect(hours.min).toBe("1");
    expect(hours.max).toBe("168");
    expect(screen.getByText("Sooner when a conflict is predicted.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Unattended work may"), { target: { value: "plan" } });
    expect(screen.queryByLabelText(/Update from the base at most every/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Unattended work may"), { target: { value: "pr" } });
    expect(screen.getByLabelText(/Update from the base at most every/)).toBeTruthy();
  });

  it.each(["0", "169", "", "2.5"])("flags %j hours between updates", (hours) => {
    const draft = { ...deliveryDraft(profile()), refreshEveryHours: hours };
    expect(deliveryProblems(draft).refreshEveryHours).toBe(
      "Use a whole number of hours from 1 to 168.",
    );
    expect(deliveryProblems({ ...draft, ceiling: "plan" })).toEqual({});
  });

  it("converts a draft back to a profile", () => {
    const draft = deliveryDraft(
      profile({
        base: "main",
        previewUrl: "https://{slug}.example.com",
        protectedPaths: ["a/", "b"],
      }),
    );
    expect(deliveryProblems(draft)).toEqual({});
    expect(
      deliveryFromDraft({
        ...draft,
        base: " ",
        branchTemplate: " {slug} ",
        protectedPaths: "x\n\n y ",
        refreshEveryHours: " 12 ",
      }),
    ).toEqual(
      profile({
        base: null,
        branchTemplate: "{slug}",
        previewUrl: "https://{slug}.example.com",
        protectedPaths: ["x", "y"],
        refreshEveryHours: 12,
      }),
    );
  });
});

describe("Settings › project: Unattended work", () => {
  const mount = () =>
    render(
      <MemoryRouter initialEntries={["/projects/alpha"]}>
        <Routes>
          <Route path="/projects/:projectId" element={<ProjectDetail />} />
        </Routes>
      </MemoryRouter>,
    );

  it("saves the delivery profile with PATCH /api/projects/<id>", async () => {
    mount();
    const card = within(await screen.findByTestId("project-delivery"));
    expect(card.getByText("Unattended work")).toBeTruthy();
    fireEvent.change(card.getByLabelText("Unattended work may"), { target: { value: "push" } });
    fireEvent.change(card.getByLabelText(/Base branch/), { target: { value: "develop" } });
    fireEvent.click(card.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]).toEqual({
      url: "/api/projects/alpha",
      body: { delivery: { ceiling: "push", base: "develop" } },
    });
  });

  it("sends only the fields changed in the card, not values changed elsewhere", async () => {
    mount();
    const card = within(await screen.findByTestId("project-delivery"));
    // Meanwhile the ceiling and the preview URL change elsewhere (the Scopes card, the CLI).
    useSyncStore.setState({
      projects: {
        alpha: { ...alpha, delivery: profile({ ceiling: "pr", previewUrl: "https://x.example" }) },
      },
    });
    fireEvent.change(card.getByLabelText(/Base branch/), { target: { value: "develop" } });
    fireEvent.click(card.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]!.body).toEqual({ delivery: { base: "develop" } });
    // A second save sends what changed since the first.
    fireEvent.click(card.getByRole("switch", { name: /draft/i }));
    fireEvent.click(card.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patches()).toHaveLength(2));
    expect(patches()[1]!.body).toEqual({ delivery: { draft: false } });
  });

  it("saves how often a branch is updated from its base", async () => {
    mount();
    const card = within(await screen.findByTestId("project-delivery"));
    fireEvent.change(card.getByLabelText(/Update from the base at most every/), {
      target: { value: "24" },
    });
    fireEvent.click(card.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]!.body).toEqual({ delivery: { refreshEveryHours: 24 } });
  });

  it("does not send a profile with hours out of range", () => {
    mount();
    const card = within(screen.getByTestId("project-delivery"));
    fireEvent.change(card.getByLabelText(/Update from the base at most every/), {
      target: { value: "500" },
    });
    fireEvent.click(card.getByRole("button", { name: "Save" }));
    expect(patches()).toEqual([]);
  });

  it("does not send a profile with a bad branch name", () => {
    mount();
    const card = within(screen.getByTestId("project-delivery"));
    fireEvent.change(card.getByLabelText(/Branch name for issues/), { target: { value: "work" } });
    fireEvent.click(card.getByRole("button", { name: "Save" }));
    expect(patches()).toEqual([]);
  });
});

describe("Settings › scopes: project rules", () => {
  it("sends the ceiling of the Unattended select as { delivery: { ceiling } }", async () => {
    render(
      <MemoryRouter>
        <ScopesSection />
      </MemoryRouter>,
    );
    const select = (await screen.findByLabelText("Unattended work in alpha")) as HTMLSelectElement;
    expect(select.value).toBe("commit");
    expect([...select.options].map((o) => o.textContent)).toEqual(
      DELIVERY_CEILINGS.map((c) => `Unattended: ${DELIVERY_CEILING_LABELS[c]}`),
    );
    fireEvent.change(select, { target: { value: "pr" } });
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]).toEqual({
      url: "/api/projects/alpha",
      body: { delivery: { ceiling: "pr" } },
    });
  });
});
