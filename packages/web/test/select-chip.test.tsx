import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Select, selectedOptionText } from "../src/components/ui/Select";

const options = [
  <option key="all" value="">
    All
  </option>,
  <>
    {[
      <option key="a" value="a">
        Alpha
      </option>,
    ]}
  </>,
];

describe("chip Select", () => {
  it("finds the selected option inside fragments and arrays", () => {
    expect(selectedOptionText(options, "a")).toBe("Alpha");
    expect(selectedOptionText(options, "")).toBe("All");
    expect(selectedOptionText(options, "zzz")).toBe("");
  });
  it("shows its label and value over the native select", () => {
    const html = renderToStaticMarkup(
      <Select chip="Scope" value="a" onChange={() => {}}>
        {options}
      </Select>,
    );
    expect(html).toContain("Scope:");
    expect(html).toContain("Alpha");
    expect(html).toContain("<select");
    expect(html).toContain("opacity-0");
  });
});
