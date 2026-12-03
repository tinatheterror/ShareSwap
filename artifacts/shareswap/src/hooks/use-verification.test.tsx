import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { AuthContext } from "@/hooks/use-auth";
import { useVerification } from "./use-verification";

const toast = vi.fn();
const resend = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/use-resend-verification", () => ({ useResendVerification: () => ({ resend, sending: false, sent: false, error: null, secondsLeft: 0 }) }));

const levels = {
  unverified: { canSwap: false, canClaimGift: false, canList: false, canBorrow: false, canRent: false, missing: ["email", "id", "card"] },
  account: { canSwap: true, canClaimGift: true, canList: true, canBorrow: false, canRent: false, missing: ["id", "card"] },
  full: { canSwap: true, canClaimGift: true, canList: true, canBorrow: true, canRent: true, missing: [] },
};

function hookFor(user: object | null) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AuthContext.Provider value={{ user: user as any, isLoading: false, error: null } as any}>{children}</AuthContext.Provider>
  );
  return renderHook(() => useVerification(), { wrapper });
}

describe("useVerification follows the server's flags", () => {
  it("unverified: every action is blocked with a verify-your-email prompt", () => {
    toast.mockClear();
    const { result } = hookFor(levels.unverified);
    const action = vi.fn();
    for (const flag of ["canSwap", "canClaimGift", "canList", "canBorrow", "canRent"] as const) {
      result.current.requireCapability(flag, action);
    }
    expect(action).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledTimes(5);
    expect(toast.mock.calls[0][0].title).toBe("Verify your email first");
  });

  it("unverified: borrow and rent say the email AND the account (ID and card) are needed, with a Verify email button", () => {
    toast.mockClear();
    resend.mockClear();
    const { result } = hookFor(levels.unverified);
    const action = vi.fn();
    result.current.requireCapability("canBorrow", action);
    result.current.requireCapability("canRent", action);
    expect(action).not.toHaveBeenCalled();
    const [borrow, rent] = toast.mock.calls.map((c) => c[0]);
    expect(borrow.title).toBe("Verify your email first");
    expect(borrow.description).toBe("To borrow, you'll need to verify your email and your ShareSwap account (ID and payment card).");
    expect(rent.title).toBe("Verify your email first");
    expect(rent.description).toBe("To rent, you'll need to verify your email and your ShareSwap account (ID and payment card).");
    for (const shown of [borrow, rent]) {
      expect(shown.action.props.children).toBe("Verify email");
      shown.action.props.onClick();
    }
    expect(resend).toHaveBeenCalledTimes(2);
  });

  it("unverified: swap, claim gift and list item keep the current message, with no button", () => {
    toast.mockClear();
    const { result } = hookFor(levels.unverified);
    for (const flag of ["canSwap", "canClaimGift", "canList"] as const) result.current.requireCapability(flag, vi.fn());
    expect(toast).toHaveBeenCalledTimes(3);
    for (const [shown] of toast.mock.calls) {
      expect(shown.title).toBe("Verify your email first");
      expect(shown.description).toBe("Please verify your email address to swap, claim gifts or list items.");
      expect(shown.action).toBeUndefined();
    }
  });

  it("promptIfEmailUnverified (what Request to Borrow / Rent call on tap) prompts only when the email is the missing piece", () => {
    toast.mockClear();
    const unverified = hookFor(levels.unverified).result.current;
    expect(unverified.promptIfEmailUnverified("canBorrow")).toBe(true);
    expect(unverified.promptIfEmailUnverified("canRent")).toBe(true);
    expect(toast).toHaveBeenCalledTimes(2);

    toast.mockClear();
    // Email verified but ID and card still missing: the request form opens (it shows what is missing), so nothing is said here.
    const account = hookFor(levels.account).result.current;
    expect(account.promptIfEmailUnverified("canBorrow")).toBe(false);
    expect(hookFor(levels.full).result.current.promptIfEmailUnverified("canRent")).toBe(false);
    expect(hookFor(null).result.current.promptIfEmailUnverified("canBorrow")).toBe(false);
    expect(toast).not.toHaveBeenCalled();
  });

  it("verified account: swap, claim and list run; borrow and rent are blocked without the email prompt", () => {
    toast.mockClear();
    const { result } = hookFor(levels.account);
    const allowed = vi.fn();
    for (const flag of ["canSwap", "canClaimGift", "canList"] as const) result.current.requireCapability(flag, allowed);
    expect(allowed).toHaveBeenCalledTimes(3);

    const blocked = vi.fn();
    result.current.requireCapability("canBorrow", blocked);
    result.current.requireCapability("canRent", blocked);
    expect(blocked).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("fully verified: everything runs", () => {
    const { result } = hookFor(levels.full);
    const action = vi.fn();
    for (const flag of ["canSwap", "canClaimGift", "canList", "canBorrow", "canRent"] as const) {
      result.current.requireCapability(flag, action);
    }
    expect(action).toHaveBeenCalledTimes(5);
    expect(result.current.capabilities?.missing).toEqual([]);
  });
});
