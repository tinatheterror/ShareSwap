import { ownerWaitingForRenterToPay, renterFirstName } from "../ownerWaiting";

describe("the owner's waiting line on an accepted, unpaid rental", () => {
  it("names the renter by first name", () => {
    expect(ownerWaitingForRenterToPay("Tina")).toBe("Waiting for Tina to pay.");
  });

  it("says the renter until the name is known", () => {
    expect(ownerWaitingForRenterToPay(null)).toBe("Waiting for the renter to pay.");
  });

  it("takes the first word of the display name, else the username", () => {
    expect(renterFirstName("Tina Lee", "tina_lee")).toBe("Tina");
    expect(renterFirstName("  Tina   Lee ", null)).toBe("Tina");
    expect(renterFirstName(null, "tinalee")).toBe("tinalee");
    expect(renterFirstName("", "tinalee")).toBe("tinalee");
    expect(renterFirstName(null, null)).toBeNull();
    expect(renterFirstName("   ", undefined)).toBeNull();
  });
});
