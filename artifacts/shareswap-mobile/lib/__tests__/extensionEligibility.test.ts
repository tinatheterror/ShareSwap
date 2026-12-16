import { rentalPastReturnDeadline } from "../extensionEligibility";

const now = Date.parse("2026-12-20T12:00:00Z");

describe("rentalPastReturnDeadline", () => {
  it("is false for a borrow, however late it is", () => {
    expect(rentalPastReturnDeadline({ requestType: "BORROW", endDate: "2026-12-01T00:00:00Z" }, now)).toBe(false);
  });
  it("is true for a rental once its end date has passed and there is no return deadline", () => {
    expect(rentalPastReturnDeadline({ requestType: "RENT", endDate: "2026-12-20T11:00:00Z" }, now)).toBe(true);
    expect(rentalPastReturnDeadline({ requestType: "RENT", endDate: "2026-12-21T00:00:00Z" }, now)).toBe(false);
  });
  it("uses the return deadline before the end date, as the web chat does", () => {
    expect(rentalPastReturnDeadline({ requestType: "RENT", endDate: "2026-12-19T00:00:00Z", returnDeadlineAt: "2026-12-21T00:00:00Z" }, now)).toBe(false);
    expect(rentalPastReturnDeadline({ requestType: "RENT", endDate: "2026-12-25T00:00:00Z", returnDeadlineAt: "2026-12-20T00:00:00Z" }, now)).toBe(true);
  });
  it("is false when there is no request or no date", () => {
    expect(rentalPastReturnDeadline(null, now)).toBe(false);
    expect(rentalPastReturnDeadline({ requestType: "RENT" }, now)).toBe(false);
  });
});
