import { describe, expect, it } from "vitest";
import { formatPhotoTime, otherPhotosHeading } from "./condition-photos";

describe("otherPhotosHeading", () => {
  it("names the owner, the renter of a rental and the borrower of a borrow", () => {
    expect(otherPhotosHeading("owner", "RENT")).toBe("Owner's photos");
    expect(otherPhotosHeading("owner", "BORROW")).toBe("Owner's photos");
    expect(otherPhotosHeading("requester", "RENT")).toBe("Renter's photos");
    expect(otherPhotosHeading("requester", "BORROW")).toBe("Borrower's photos");
    expect(otherPhotosHeading("requester", undefined)).toBe("Borrower's photos");
  });
});

describe("formatPhotoTime", () => {
  it("gives the date and the time", () => {
    const out = formatPhotoTime("2026-12-15T18:30:00.000Z");
    expect(out).toMatch(/^[A-Z][a-z]{2} \d{1,2}/);
    expect(out).toMatch(/\d{1,2}:\d{2}/);
  });
  it("is null when there is no usable time", () => {
    expect(formatPhotoTime(null)).toBeNull();
    expect(formatPhotoTime(undefined)).toBeNull();
    expect(formatPhotoTime("not a date")).toBeNull();
  });
});
