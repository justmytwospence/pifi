import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ListDensityContext } from "../src/app/fitDensity";
import { Reveal } from "../src/components/ui/Reveal";

describe("Reveal", () => {
  it("collapses and hides content the list's density does not show", () => {
    const html = renderToStaticMarkup(
      <ListDensityContext.Provider value="standard">
        <Reveal at={["comfortable"]}>more</Reveal>
        <Reveal at={["standard", "comfortable"]}>some</Reveal>
      </ListDensityContext.Provider>,
    );
    const [hidden, shown] = html.split("</div></div></div>");
    expect(hidden).toContain("inert");
    expect(hidden).toContain('aria-hidden="true"');
    expect(hidden).not.toContain("data-shown");
    expect(shown).toContain("data-shown");
    expect(shown).toContain('data-reveal="standard comfortable"');
  });
  it("shows what the device's setting shows outside a fitted list", () => {
    // Server rendering reads the store's initial state: no density set, so Standard.
    const html = renderToStaticMarkup(<Reveal at={["standard"]}>some</Reveal>);
    expect(html).toContain("data-shown");
  });
});
