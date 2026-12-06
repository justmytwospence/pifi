import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RUNTIME_STATUS } from "../src/components/ui/StatusChip";
import { StatusPill } from "../src/components/ui/StatusPill";

describe("StatusPill", () => {
  it("hides its glyph so the label is read once", () => {
    const html = renderToStaticMarkup(<StatusPill status={RUNTIME_STATUS.waiting_input} />);
    expect(html.match(/Needs input/g)).toHaveLength(1);
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('role="img"');
  });
  it("does not spin while running", () => {
    const html = renderToStaticMarkup(<StatusPill status={RUNTIME_STATUS.running} />);
    expect(html).not.toContain("animate-spin");
  });
});
