import { describe, expect, it } from "vitest";
import { acceptedPayButton } from "./accepted-pay-button";

describe("which payment button an accepted request shows", () => {
  it("a rental shows its own pay button, whatever its deposit method says, and never the trust deposit", () => {
    for (const depositMethod of ["in_app", "in_person", null, undefined]) {
      expect(acceptedPayButton({ requestType: "RENT", depositMethod })).toBe("rental");
    }
  });

  it("a borrow with an in-app deposit shows Pay deposit; an in-person one shows no payment", () => {
    expect(acceptedPayButton({ requestType: "BORROW", depositMethod: "in_app" })).toBe("trust-deposit");
    expect(acceptedPayButton({ requestType: "BORROW" })).toBe("trust-deposit");
    expect(acceptedPayButton({ requestType: "BORROW", depositMethod: "in_person" })).toBeNull();
  });

  it("a swap or gift has no payment step", () => {
    expect(acceptedPayButton({ requestType: "SWAP", depositMethod: "in_app" })).toBeNull();
    expect(acceptedPayButton({ requestType: "GIFT", depositMethod: "in_app" })).toBeNull();
  });
});
