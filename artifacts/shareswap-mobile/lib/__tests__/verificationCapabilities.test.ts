import {
  EMAIL_FIRST_TITLE,
  emailFirstMessage,
  isLocked,
  needsEmailVerification,
  promptFor,
  readCapabilities,
  type CapabilityFlag,
} from "../verificationCapabilities";

const ALL: CapabilityFlag[] = ["canSwap", "canClaimGift", "canList", "canBorrow", "canRent"];

const unverified = { canSwap: false, canClaimGift: false, canList: false, canBorrow: false, canRent: false, missing: ["email", "id", "card"] };
const account = { canSwap: true, canClaimGift: true, canList: true, canBorrow: false, canRent: false, missing: ["id", "card"] };
const idOnlyAccount = { ...account, missing: ["card"] };
const full = { canSwap: true, canClaimGift: true, canList: true, canBorrow: true, canRent: true, missing: [] };

describe("verification capabilities from the server", () => {
  it("unverified: everything is locked and the prompt asks for the email first", () => {
    for (const flag of ALL) {
      expect(isLocked(unverified, flag)).toBe(true);
      expect(promptFor(unverified, flag)).toEqual({ kind: "email" });
    }
    expect(needsEmailVerification(unverified)).toBe(true);
  });

  it("verified account: swap, claim and list are open; borrow and rent ask for ID and card", () => {
    for (const flag of ["canSwap", "canClaimGift", "canList"] as const) {
      expect(isLocked(account, flag)).toBe(false);
      expect(promptFor(account, flag)).toBeNull();
    }
    for (const flag of ["canBorrow", "canRent"] as const) {
      expect(isLocked(account, flag)).toBe(true);
      expect(promptFor(account, flag)).toEqual({
        kind: "id-and-card",
        missing: { idVerified: false, paymentVerified: false },
      });
    }
    expect(needsEmailVerification(account)).toBe(false);
  });

  it("only lists what is still missing for the gate modal", () => {
    expect(promptFor(idOnlyAccount, "canBorrow")).toEqual({
      kind: "id-and-card",
      missing: { idVerified: true, paymentVerified: false },
    });
  });

  it("fully verified: nothing is locked", () => {
    for (const flag of ALL) {
      expect(isLocked(full, flag)).toBe(false);
      expect(promptFor(full, flag)).toBeNull();
    }
    expect(readCapabilities(full)?.missing).toEqual([]);
  });

  it("does not guess when the server sent no flags: nothing is locked and the server decides", () => {
    expect(readCapabilities({ id: 1 })).toBeNull();
    expect(isLocked({ id: 1 }, "canBorrow")).toBe(false);
    expect(promptFor(null, "canBorrow")).toBeNull();
    expect(needsEmailVerification(undefined)).toBe(false);
  });
});

describe("the unverified-email message", () => {
  test("the title is the same for every action", () => {
    expect(EMAIL_FIRST_TITLE).toBe("Verify your email first");
  });

  test("borrow and rent name the email and the account (ID and payment card)", () => {
    expect(emailFirstMessage("canBorrow")).toBe("To borrow, you'll need to verify your email and your ShareSwap account (ID and payment card).");
    expect(emailFirstMessage("canRent")).toBe("To rent, you'll need to verify your email and your ShareSwap account (ID and payment card).");
  });

  test("swap, claim gift and list item keep the current message", () => {
    for (const flag of ["canSwap", "canClaimGift", "canList"] as const) {
      expect(emailFirstMessage(flag)).toBe("Please verify your email address to swap, claim gifts or list items.");
    }
  });

  test("an unverified member is sent to the email prompt for every action; a verified one gets the ID-and-card prompt for borrow and rent", () => {
    for (const flag of ALL) expect(promptFor(unverified, flag)).toEqual({ kind: "email" });
    expect(promptFor(account, "canBorrow")).toMatchObject({ kind: "id-and-card" });
    expect(promptFor(account, "canRent")).toMatchObject({ kind: "id-and-card" });
  });
});
