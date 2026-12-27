import type { Page } from "@playwright/test";
import { createSession, expect, test, viewportOf } from "./support";

/** The session's Tools list, from its header. */
async function openTools(page: Page) {
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  const tools = page.getByTestId("tools");
  await expect(tools).toBeVisible();
  return tools;
}

test("session-scoped slots, Tools, palette and namespaced form", async ({
  page,
  api,
  state,
  signIn,
}, info) => {
  await signIn();
  const id = await createSession(api, state, "Slots fixture", "Ready for slots");
  await api("POST", `/api/sessions/${id}/prompt`, { text: "/fixture-slots" });
  await page.goto(`/code/${encodeURIComponent(id)}`);
  const mobile = viewportOf(info) === "mobile";
  const inspector = page.getByTestId("inspector");
  /** Leave what is open for the chat, a page at a time on a phone. */
  const toChat = async () => {
    if (!mobile) {
      await page.getByRole("button", { name: "Close sidebar" }).click();
    } else {
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.getByRole("button", { name: /^Back to chat/ }).click();
    }
    await expect(inspector).toHaveCount(0);
  };
  if (!mobile) {
    await expect(page.getByLabel("Adapter header")).toContainText("Fixture slots active");
    await expect(page.getByLabel("Adapter footer")).toContainText("No action yet");
  }

  // Every width lists the extension's views in Tools, by the names it gave them.
  const tools = await openTools(page);
  const extensions = tools.getByRole("region", { name: "Extensions", exact: true });
  await expect(extensions.getByRole("button", { name: /^Slots details\b/ })).toBeVisible();
  await expect(extensions.getByRole("button", { name: /^Slots frame\b/ })).toBeVisible();
  await expect(extensions.getByRole("button", { name: /^Slots palette\b/ })).toBeVisible();
  // A tracker of work in progress is with the running work, saying how far it is.
  await expect(
    tools
      .getByRole("region", { name: "Running work", exact: true })
      .getByRole("button", { name: /^Slots tracker\b/ }),
  ).toContainText("1/2");
  await extensions.getByRole("button", { name: /^Slots details\b/ }).click();
  await inspector.getByLabel("Fixture note").fill("from panel");
  await inspector.getByRole("button", { name: "Save note" }).click();
  // The footer that repeats the saved note is in the list a phone does not show beside this.
  if (mobile) await expect(inspector.getByRole("alert")).toHaveCount(0);
  else await expect(page.getByLabel("Adapter footer")).toContainText("Saved note: from panel");
  await toChat();

  // The custom renderer is a sandboxed frame on wide layouts and its portable text on a phone;
  // both follow the session's state.
  await (await openTools(page)).getByRole("button", { name: /^Slots frame\b/ }).click();
  const frame = inspector.locator('iframe[title="Slots frame"]');
  const shows = async (value: string) => {
    if (mobile) await expect(inspector.getByText(`Portable frame: ${value}`)).toBeVisible();
    else await expect(frame.contentFrame().getByLabel("Renderer state")).toHaveText(value);
  };
  if (mobile) await expect(frame).toHaveCount(0);
  else await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  await shows("Fixture slots active");
  await api("POST", `/api/sessions/${id}/prompt`, { text: "/fixture-slots Changed state" });
  await shows("Changed state");
  await toChat();

  // Details does not repeat a view that has a place of its own.
  await (await openTools(page)).getByRole("button", { name: /^Details\b/ }).click();
  await expect(
    inspector.getByRole("region", { name: "Panels" }).getByText("Slots details"),
  ).toHaveCount(0);
  if (mobile) await toChat();
  else await page.getByRole("button", { name: "Close sidebar", exact: true }).click();

  // The composer keeps trackers behind one summary that says something is running.
  const trackers = page.getByLabel("Trackers");
  const activity = trackers.getByRole("button", { name: /^Activity/ });
  await expect(activity).toContainText("1 running");
  await expect(trackers).not.toContainText("Slots ready");
  await activity.click();
  await expect(trackers).toContainText("Slots ready");
  // Contract v2: a tracker with its count and step, opening a checklist.
  const tracker = trackers.getByRole("button", { name: /Slots tracker/ });
  await expect(tracker).toContainText("1/2");
  // A phone shows the short form: the name and its count, without the step in progress.
  if (mobile) await expect(tracker).not.toContainText("Second step");
  else await expect(tracker).toContainText("Second step");
  await tracker.click();
  const detail = page.getByRole("dialog", { name: "Slots tracker" });
  await expect(detail.getByText("First step")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  // /fixture-slots ran twice above, so there is a card per run: check the latest.
  await expect(page.getByTestId("notice-card").last()).toContainText("Slots custom card");
  await expect(page.getByText("Hidden slots fixture")).toHaveCount(0);
  const composer = page.getByTestId("composer");
  const draft = composer.getByRole("textbox", { name: "Message to Pi" });
  const suggestionChip = composer.getByTestId("suggestion-chip");
  await expect(suggestionChip).toContainText("Run the checks");
  await suggestionChip.click();
  await expect(draft).toHaveValue("Run the checks");
  await expect(suggestionChip).toHaveCount(0);
  await draft.fill("");
  await expect(suggestionChip).toBeVisible();
  await composer.getByRole("button", { name: "Dismiss suggestion" }).click();
  await expect(suggestionChip).toHaveCount(0);
  await draft.fill("/adapter:slots:note");
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  const command = page.getByRole("dialog", { name: "Slots command" });
  await expect(command).toBeVisible();
  await command.getByRole("button", { name: "Cancel" }).click();
  await expect(draft).toHaveValue("/adapter:slots:note");
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  await command.getByRole("textbox", { name: "Fixture note" }).fill("from slash");
  await command.getByRole("button", { name: "Save note" }).click();
  await expect(command).not.toBeVisible();
  await expect(draft).toHaveValue("");
  if (!mobile) {
    const footer = page.getByLabel("Adapter footer");
    await expect(footer).toContainText("Saved note: from slash");
    await expect(footer).not.toContainText("{");
    await api("POST", `/api/sessions/${id}/adapter-action`, {
      adapterId: "slots",
      actionId: "save",
      payload: { note: "from legacy action" },
    });
    await expect(footer).toContainText("Saved note: from legacy action");
  }

  // The same action from the palette and from Tools: each asks first, and Cancel runs nothing.
  const confirmation = page.getByRole("dialog", { name: "Slots palette" });
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox", { name: "Search" }).fill("Slots palette");
  await palette.getByText("Slots palette", { exact: true }).click();
  await expect(confirmation).toContainText("Confirm fixture action");
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmation).toHaveCount(0);
  await openTools(page);
  const search = page.getByRole("searchbox", { name: "Search tools" });
  await search.fill("fixture-slots");
  await page
    .getByTestId("tools")
    .getByRole("button", { name: /^Slots palette\b/ })
    .click();
  await expect(confirmation).toContainText("Confirm fixture action");
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmation).toHaveCount(0);
  if (!mobile)
    await expect(page.getByLabel("Adapter footer")).not.toContainText("Recorded fixture action");

  // What the extension withdraws leaves Tools and the composer without a reload.
  await search.fill("Slots");
  await api("POST", `/api/sessions/${id}/prompt`, { text: "/fixture-slots-clear" });
  for (const name of [/^Slots details\b/, /^Slots tracker\b/, /^Slots palette\b/, /^Slots frame\b/])
    await expect(page.getByTestId("tools").getByRole("button", { name })).toHaveCount(0);
  if (mobile) await page.getByRole("button", { name: /^Back to chat/ }).click();
  else await page.getByRole("button", { name: "Close sidebar", exact: true }).click();
  await expect(trackers.getByText("Slots ready")).toHaveCount(0);
  await expect(trackers.getByRole("button", { name: /Slots tracker/ })).toHaveCount(0);
});
