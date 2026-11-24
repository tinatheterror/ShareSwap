import { describe, expect, it } from "vitest";
import { publishValuationStep, shouldStartValuation } from "./valuation-flow";

const ready = { wantsBorrowRent: true, name: "Blender", condition: "Good", originalValue: "$50–$199", hasPhotos: true };

describe("shouldStartValuation", () => {
  it("starts as soon as borrow or rent, name, condition, range and a photo are there (the description is not needed)", () => {
    expect(shouldStartValuation(ready)).toBe(true);
  });
  it("waits for each of them, and never runs for swap or gift", () => {
    expect(shouldStartValuation({ ...ready, wantsBorrowRent: false })).toBe(false);
    expect(shouldStartValuation({ ...ready, name: "  " })).toBe(false);
    expect(shouldStartValuation({ ...ready, condition: "" })).toBe(false);
    expect(shouldStartValuation({ ...ready, originalValue: null })).toBe(false);
    expect(shouldStartValuation({ ...ready, hasPhotos: false })).toBe(false);
  });
});

describe("publishValuationStep", () => {
  it("waits for an estimate that is still running instead of failing", () => {
    expect(publishValuationStep({ inFlight: true, hasToken: false, tokenMatchesForm: false })).toBe("wait");
    expect(publishValuationStep({ inFlight: true, hasToken: true, tokenMatchesForm: true })).toBe("wait");
  });
  it("uses the value that matches the form, and asks again when the details moved on or there is none", () => {
    expect(publishValuationStep({ inFlight: false, hasToken: true, tokenMatchesForm: true })).toBe("use");
    expect(publishValuationStep({ inFlight: false, hasToken: true, tokenMatchesForm: false })).toBe("request");
    expect(publishValuationStep({ inFlight: false, hasToken: false, tokenMatchesForm: false })).toBe("request");
  });
});
