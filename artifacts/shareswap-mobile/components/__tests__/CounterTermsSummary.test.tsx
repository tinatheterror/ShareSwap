import React, { act } from "react";
import renderer from "react-test-renderer";
import { CounterTermsSummary } from "../CounterTermsSummary";

const colors = { foreground: "#000", mutedForeground: "#666", muted: "#eee", border: "#ddd" };
const textOf = (n: renderer.ReactTestInstance): string => n.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");

async function render(metadata: Record<string, unknown>) {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<CounterTermsSummary metadata={metadata} colors={colors} />); });
  return tree;
}

const base = {
  origStartDate: "2026-12-03T00:00:00.000Z", origEndDate: "2026-12-06T00:00:00.000Z",
  startDate: "2026-12-03T00:00:00.000Z", endDate: "2026-12-07T00:00:00.000Z",
  origDepositMethod: "in_app", depositMethod: "in_person",
};

describe("CounterTermsSummary", () => {
  it("borrow: shows previous → proposed dates and deposit", async () => {
    const tree = await render({ ...base, requestType: "BORROW" });
    expect(textOf(tree.root.findByProps({ testID: "counter-terms-summary" })))
      .toBe("Dates: Dec 3–6 → Dec 3–7Deposit: Handle In-app → Exchange In Person");
  });

  it("rent: shows the dates but no deposit", async () => {
    const tree = await render({ ...base, requestType: "RENT" });
    expect(textOf(tree.root.findByProps({ testID: "counter-terms-summary" }))).toBe("Dates: Dec 3–6 → Dec 3–7");
  });

  it("swap: shows nothing, even when item names are saved", async () => {
    const tree = await render({ requestType: "SWAP", swapOwnerItemNames: ["Camera"], swapRequesterItemNames: ["Lens"], startDate: base.startDate, endDate: base.endDate });
    expect(tree.root.findAllByProps({ testID: "counter-terms-summary" })).toHaveLength(0);
    expect(tree.toJSON()).toBeNull();
  });
});
