import { describe, expect, it } from "vitest";
import { notReceivedPrompt } from "./not-received-prompt";

describe("notReceivedPrompt", () => {
  it("says renter for a rental", () => {
    expect(notReceivedPrompt("RENT").message).toBe("The renter will be told you haven't received it, and the request goes back to in progress.");
  });
  it("says borrower for a borrow and for anything else", () => {
    const text = "The borrower will be told you haven't received it, and the request goes back to in progress.";
    expect(notReceivedPrompt("BORROW").message).toBe(text);
    expect(notReceivedPrompt(undefined).message).toBe(text);
  });
  it("keeps the title", () => {
    expect(notReceivedPrompt("RENT").title).toBe("Item not received?");
  });
});
