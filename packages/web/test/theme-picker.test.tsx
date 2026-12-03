// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThemePicker } from "../src/components/ui/ThemePicker";

afterEach(cleanup);

describe("ThemePicker", () => {
  it("lists the scheme's themes, marks the value and reports changes", () => {
    const onChange = vi.fn();
    const { container } = render(
      <ThemePicker legend="Light theme" scheme="light" value="pifi-light" onChange={onChange} />,
    );
    expect(screen.getAllByRole("radio")).toHaveLength(6);
    expect((screen.getByLabelText(/PiFi Light/) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText(/Solarized Light/));
    expect(onChange).toHaveBeenCalledWith("solarized-light");
    const previews = [...container.querySelectorAll("[data-theme]")].map((e) =>
      e.getAttribute("data-theme"),
    );
    expect(previews).toContain("solarized-light");
  });
});
