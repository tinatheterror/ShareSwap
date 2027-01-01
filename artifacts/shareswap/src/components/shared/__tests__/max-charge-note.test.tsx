import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ESTIMATING_LABEL, LOW_CONFIDENCE_NOTE, MaxChargeNote } from "../max-charge-note";

afterEach(cleanup);

describe("MaxChargeNote (the owner's Borrow and Rental cards)", () => {
  it("shows the server's value as the maximum charge, with no low-confidence note for an AI value", () => {
    render(<MaxChargeNote maxCharge={450} valuationSource="ai" />);
    expect(screen.getByTestId("max-charge-note").textContent).toContain("Maximum charge if not returned:");
    expect(screen.getByTestId("max-charge-value").textContent).toContain("450");
    expect(screen.queryByTestId("max-charge-low-confidence")).toBeNull();
  });

  it("shows the low-confidence note under it while the value is the fallback", () => {
    render(<MaxChargeNote maxCharge={125} valuationSource="fallback" />);
    expect(screen.getByTestId("max-charge-low-confidence").textContent).toBe(LOW_CONFIDENCE_NOTE);
    expect(LOW_CONFIDENCE_NOTE).toBe(
      "Low-confidence estimate. Add brand, model, details or clearer photos to improve the estimate.",
    );
  });

  it("shows 'Still working out the value…' while an automatic re-estimate runs", () => {
    render(<MaxChargeNote maxCharge={125} valuationSource="fallback" updating />);
    expect(screen.getByTestId("max-charge-updating").textContent).toBe("Still working out the value…");
  });

  it("shows 'Still working out the value…' with a progress bar while the first estimate runs, without blocking anything", () => {
    render(<MaxChargeNote maxCharge={null} valuationSource={null} updating />);
    expect(ESTIMATING_LABEL).toBe("Still working out the value…");
    expect(screen.getByTestId("max-charge-estimating").textContent).toContain("Still working out the value…");
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.queryByTestId("max-charge-updating")).toBeNull();
  });

  it("says borrowing and renting wait when the AI is unavailable, and shows the $2,000 limit message", () => {
    const { rerender } = render(<MaxChargeNote maxCharge={null} valuationSource={null} unavailable />);
    expect(screen.getByTestId("max-charge-unavailable").textContent).toContain("turn on once it has been valued");
    rerender(<MaxChargeNote maxCharge={2500} valuationSource="ai" blockedMessage="Items valued over $2,000 can't be borrowed or rented yet." />);
    expect(screen.getByTestId("max-charge-blocked").textContent).toContain("can't be borrowed or rented");
  });

  it("shows why the value is missing with a 'Try again' button, and hides it while trying", () => {
    let tries = 0;
    const { rerender } = render(<MaxChargeNote maxCharge={null} valuationSource={null} failed="We couldn't get the value. Try again." onRetry={() => { tries += 1; }} />);
    screen.getByRole("button", { name: "Try again" }).click();
    expect(tries).toBe(1);
    rerender(<MaxChargeNote maxCharge={null} valuationSource={null} failed="We couldn't get the value. Try again." updating />);
    expect(screen.queryByTestId("max-charge-failed")).toBeNull();
  });
});
