import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TrustScoreIcon } from "../trust-score-icon";

describe("TrustScoreIcon", () => {
  it("is a speedometer: three filled arc segments and a needle pointing to the upper right, drawn in the current colour", () => {
    const { container } = render(<TrustScoreIcon className="h-5 w-5 text-teal-600" />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("fill")).toBe("currentColor");
    expect(svg.getAttribute("class")).toBe("h-5 w-5 text-teal-600");
    expect(svg.querySelectorAll("path")).toHaveLength(3);
    const needle = svg.querySelector("line")!;
    expect(Number(needle.getAttribute("x2"))).toBeGreaterThan(Number(needle.getAttribute("x1")));
    expect(Number(needle.getAttribute("y2"))).toBeLessThan(Number(needle.getAttribute("y1")));
    expect(needle.getAttribute("stroke")).toBe("currentColor");
  });
});
