import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Meter, PaneSection, PropRow } from "../src/components/ui/PropertyGrid";

describe("property grid", () => {
  it("names a section by its title and shows its meta", () => {
    const html = renderToStaticMarkup(
      <PaneSection title="Checks" meta="3 passed">
        body
      </PaneSection>,
    );
    expect(html).toMatch(/<section aria-labelledby="([^"]+)"/);
    expect(html).toContain("<h3");
    expect(html).toContain(">Checks<");
    expect(html).toContain("3 passed");
  });
  it("uses a narrower label column when compact", () => {
    const wide = renderToStaticMarkup(<PropRow label="A">x</PropRow>);
    const compact = renderToStaticMarkup(
      <PropRow label="A" compact>
        x
      </PropRow>,
    );
    expect(wide).toContain("8.5rem");
    expect(compact).toContain("6.5rem");
  });
  it("clamps a meter", () => {
    const html = renderToStaticMarkup(<Meter percent={140} tone="warning" label="Used" />);
    expect(html).toContain('aria-valuenow="100"');
    expect(html).toContain("width:100%");
  });
});
