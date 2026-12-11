import { describe, it, expect } from "vitest";
import { proPlanFeatures, freePlanFeatures, paidTierCards, showMostPopular, SUBSCRIPTION_FOOTER } from "./plan-display";

describe("plan screens with Pro hidden", () => {
  it("offers only Member while the server says Pro is not available (or says nothing)", () => {
    expect(paidTierCards("free", false)).toEqual(["member"]);
    expect(paidTierCards("free", undefined)).toEqual(["member"]);
  });
  it("offers Member and Pro once Pro is available, minus the plan the member is already on", () => {
    expect(paidTierCards("free", true)).toEqual(["member", "pro"]);
    expect(paidTierCards("member", true)).toEqual(["pro"]);
  });
  it("shows no card for a plan the member is already on, and never adds Pro for a Member", () => {
    expect(paidTierCards("member", false)).toEqual([]);
  });
  it("has the Most Popular badge only when there is more than one paid plan", () => {
    expect(showMostPopular(false)).toBe(false);
    expect(showMostPopular(undefined)).toBe(false);
    expect(showMostPopular(true)).toBe(true);
  });
  it("puts the server's rental fee line on the Free plan and nothing when the server has not said", () => {
    expect(freePlanFeatures("No rental fees until June 2027")).toEqual(["3 borrows per month", "Unlimited swaps & gifts & rentals", "No rental fees until June 2027"]);
    expect(freePlanFeatures(undefined)).toEqual(["3 borrows per month", "Unlimited swaps & gifts & rentals"]);
  });
  it("uses the shorter footer", () => {
    expect(SUBSCRIPTION_FOOTER).toBe("Subscriptions renew monthly · Cancel anytime");
  });
});

describe("Pro plan lines without courier", () => {
  it("leaves out the courier fee line while courier delivery is not available", () => {
    expect(proPlanFeatures()).toEqual(["Unlimited borrows", "4% rental service fee instead of 5%"]);
  });
  it("brings the courier line back with courier delivery", () => {
    expect(proPlanFeatures(true)).toEqual(["Unlimited borrows", "4% rental service fee instead of 5%", "$1.50 courier fee waived for 5 deliveries a month"]);
  });
});
