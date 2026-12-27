import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { E2EState } from "./state";
import { type Api, createSession, expect, isMobile, poll, test, uid } from "./support";

/**
 * Finding a session, and working on its worktree from the browser: files, search, editing and the
 * host's named commands, against the real host agent. Every file is in a worktree of its own.
 */

/** A session on a new branch, with its worktree's path and id. */
async function branchSession(api: Api, state: E2EState, branch: string) {
  const checkout = await poll("checkout", async () => {
    const p = await api("GET", `/api/projects/${state.projectId}`);
    return p.checkouts?.find((c: { hostId: string }) => c.hostId === state.hostId)?.id as
      | string
      | undefined;
  });
  const created = await api("POST", "/api/sessions", {
    projectId: state.projectId,
    workspace: { checkoutId: checkout, newBranch: branch },
    title: `Tools ${branch}`,
    prompt: "hello",
  });
  const session = await poll("idle session", async () => {
    const s = await api("GET", `/api/sessions/${created.id}`);
    return s.workspaceId && s.runtime === "idle" ? s : null;
  });
  const workspace = await api("GET", `/api/workspaces/${session.workspaceId}`);
  return {
    id: created.id as string,
    path: workspace.path as string,
    workspaceId: workspace.id as string,
  };
}

/** One of the session's views, from the header's Tools list. */
async function openTool(page: Page, name: string) {
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page
    .getByTestId("tools")
    .getByRole("button", { name: new RegExp(`^${name}\\b`) })
    .click();
}

const editor = (page: Page, file: string) =>
  page.getByRole("textbox", { name: `Contents of ${file}` });

test("previews sessions without reading them, and hides their names @smoke", async ({
  page,
  state,
  api,
  signIn,
}, info) => {
  await signIn();
  const mobile = isMobile(info);
  const title = `Preview ${uid(info)}`;
  await page.goto(`/code/${state.sessions.long}`);
  const id = await createSession(api, state, title, "hello");
  await poll("unread reply", async () => (await api("GET", `/api/sessions/${id}`)).unreadSince);

  const menuItem = async (name: string) => {
    await page.getByRole("button", { name: "Session menu" }).click();
    return page.getByRole("menuitem", { name });
  };
  if (mobile) await (await menuItem("Go to session…")).click();
  else await page.keyboard.press("Alt+g");
  const dialog = page.getByRole("dialog", { name: "Go to session" });
  await dialog.getByRole("combobox").fill(title);
  const row = dialog.getByRole("option").filter({ hasText: title });
  await expect(row).toHaveCount(1);
  if (mobile) await row.click();
  const preview = dialog.getByTestId("session-preview");
  await expect(preview).toContainText("Finished");
  await expect(preview).not.toContainText("No preview yet");
  expect((await api("GET", `/api/sessions/${id}`)).unreadSince).toBeTruthy();
  await expect(page).toHaveURL(new RegExp(state.sessions.long));

  await dialog.getByRole("button", { name: "Hide names" }).click();
  const shared = page.getByTestId("shared-sessions");
  await expect(shared).toContainText("Session ");
  await expect(shared).not.toContainText(title);
  await expect(shared).not.toContainText(state.projectName);
  await expect(shared).not.toContainText(state.hostName);
  await shared.getByRole("button", { name: "Show names" }).click();
  await expect(shared).toHaveCount(0);

  if (mobile) await (await menuItem("Go to session…")).click();
  else await page.keyboard.press("Alt+g");
  await dialog.getByRole("combobox").fill(title);
  if (mobile) {
    await row.click();
    await preview.getByRole("button", { name: "Open" }).click();
  } else await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(id));
  await poll("read reply", async () => {
    const s = await api("GET", `/api/sessions/${id}`);
    return !s.unreadSince;
  });
  if (!mobile) {
    await (await menuItem("Back to the previous session")).click();
    await expect(page).toHaveURL(new RegExp(state.sessions.long));
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(id));
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(state.sessions.long));
    // The browser's own steps moved the same history: this is its first entry again.
    const forward = await menuItem("Forward to the next session");
    await expect(forward).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Back to the previous session" })).toHaveCount(
      0,
    );
    await page.keyboard.press("Escape");
    await expect(forward).toHaveCount(0);
    await page.keyboard.press("Alt+Shift+k");
    await expect(page).toHaveURL(new RegExp(id));
  }
});

test("finds, edits and saves a file in its worktree", async ({
  page,
  state,
  api,
  signIn,
}, info) => {
  test.setTimeout(120_000);
  await signIn();
  const branch = `tools-${uid(info)}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const s = await branchSession(api, state, branch);
  const file = "power-notes.txt";
  const disk = join(s.path, file);
  const lines = Array.from({ length: 80 }, (_, i) => `row ${i + 1}`);
  lines[59] = "the needle is here";
  writeFileSync(disk, `${lines.join("\n")}\n`);

  await page.goto(`/code/${s.id}`);
  await openTool(page, "Files");
  await page.getByRole("radio", { name: "Contents", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search file contents" }).fill("NEEDLE is");
  await page.getByRole("button", { name: /^Line 60: / }).click();
  const viewer = page.getByTestId("document-view");
  await expect(viewer.locator("[aria-current=location]")).toContainText("the needle is here");
  await expect(viewer.locator("[aria-current=location]")).toBeInViewport();

  // A draft waits through a restart, and nothing is on disk until Save.
  await viewer.getByRole("button", { name: "Edit", exact: true }).click();
  await editor(page, file).fill("first draft\n");
  await expect(viewer.getByText("Draft saved on this device")).toBeVisible();
  expect(readFileSync(disk, "utf8")).toContain("needle");
  await page.reload();
  await openTool(page, "Files");
  await page.getByRole("region", { name: "Unsaved drafts" }).getByText(file).click();
  await viewer.getByRole("button", { name: "Resume draft" }).click();
  await expect(editor(page, file)).toHaveValue("first draft\n");
  await editor(page, file).press("ControlOrMeta+s");
  await expect(viewer.getByText("No unsaved changes")).toBeVisible();
  expect(readFileSync(disk, "utf8")).toBe("first draft\n");

  // Something else writes the file: Save leaves it alone and shows both.
  await editor(page, file).fill("mine\n");
  writeFileSync(disk, "theirs\n");
  await viewer.getByRole("button", { name: "Save", exact: true }).click();
  await expect(viewer.getByText("File changed on host.")).toBeVisible();
  await expect(viewer.getByLabel("File contents")).toContainText("theirs");
  await expect(editor(page, file)).toHaveValue("mine\n");
  expect(readFileSync(disk, "utf8")).toBe("theirs\n");
  await viewer.getByRole("button", { name: "Reload from disk" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard draft" }).click();
  await expect(viewer.getByLabel("File contents")).toContainText("theirs");

  // Back and forward through what the workspace showed.
  await page.getByRole("button", { name: "Back in workspace" }).click();
  await expect(viewer).toBeHidden();
  await expect(page.getByTestId("inspector")).toHaveAttribute("data-view", "files");
  if (isMobile(info)) {
    // A phone's list has no Forward beside it: Tools leads back to what is open.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page
      .getByTestId("tools")
      .getByRole("button", { name: /^Open files\b/ })
      .click();
  } else await page.getByRole("button", { name: "Forward in workspace" }).click();
  await expect(viewer.getByLabel("File contents")).toContainText("theirs");
});

test("runs a command the host's owner named, after it is confirmed", async ({
  page,
  state,
  api,
  signIn,
}, info) => {
  await signIn();
  const branch = `run-${uid(info)}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const s = await branchSession(api, state, branch);
  writeFileSync(join(s.path, "untracked-by-e2e.txt"), "x\n");
  await page.goto(`/code/${s.id}`);
  // Named by what it does: Tools finds it without knowing where it is.
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  const tools = page.getByTestId("tools");
  await tools.getByRole("searchbox", { name: "Search tools" }).fill("scripts");
  await expect(tools.getByRole("button", { name: /^Files\b/ })).toHaveCount(0);
  await tools.getByRole("button", { name: "Quick Actions" }).click();
  await page.getByRole("button", { name: "Run Git status" }).click();
  const dialog = page.getByRole("dialog", { name: "Run Git status?" });
  await expect(dialog).toContainText("git status --short");
  await expect(dialog).toContainText(s.path);
  await expect(dialog).toContainText(branch);
  await dialog.getByRole("button", { name: "Run", exact: true }).click();
  const run = page.getByRole("region", { name: "Last run" });
  await expect(run.getByRole("status")).toHaveText("Succeeded · exit 0", { timeout: 20_000 });
  await expect(run.getByRole("region", { name: "Output" })).toContainText(
    "?? untracked-by-e2e.txt",
  );
  // A token, which a session on a host could read, runs nothing.
  await expect(api("GET", `/api/workspaces/${s.workspaceId}/actions`)).rejects.toThrow(/403/);
  expect(existsSync(s.path)).toBe(true);
});
