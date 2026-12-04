import { expect, isMobile, test } from "./support";

test.describe("theme toggle", () => {
  test("click flips the appearance; right-click picks that appearance's theme", async ({
    page,
    signIn,
  }, info) => {
    test.skip(isMobile(info), "the navigation rail is desktop only");
    await signIn();
    await page.goto("/code");
    const html = page.locator("html");
    const toggle = page.getByTestId("theme-toggle");
    const before = await html.getAttribute("data-scheme");
    await toggle.click();
    await expect(html).not.toHaveAttribute("data-scheme", before ?? "");
    const scheme = (await html.getAttribute("data-scheme")) as "light" | "dark";

    await toggle.click({ button: "right" });
    const menu = page.getByRole("menu", {
      name: scheme === "dark" ? "Dark themes" : "Light themes",
    });
    await expect(menu).toBeVisible();
    const pick = scheme === "dark" ? "Nord" : "Solarized Light";
    await menu.getByRole("menuitemradio", { name: pick }).click();
    await expect(menu).toBeHidden();
    await expect(html).toHaveAttribute("data-scheme", scheme);
    await expect(html).toHaveAttribute(
      "data-theme",
      scheme === "dark" ? "nord" : "solarized-light",
    );
  });
});
