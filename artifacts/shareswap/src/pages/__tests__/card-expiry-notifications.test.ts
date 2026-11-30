import { describe, expect, it, vi } from "vitest";

vi.mock("wouter", () => ({ useLocation: () => ["/", vi.fn()], Link: ({ children }: any) => children }));
vi.mock("@/components/shared/navbar", () => ({ Navbar: () => null }));

import { getNotificationRoute } from "../activity-page";

describe("card expiry notifications", () => {
  it("both the 30-day warning and the expired notice lead to Payment Methods, where Update payment method is", () => {
    for (const type of ["card_expiring", "card_expired"]) {
      expect(getNotificationRoute({ type, requestId: null } as any)).toEqual({ type: "url", url: "/payment-methods" });
    }
  });
});
