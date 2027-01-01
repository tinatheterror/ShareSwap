import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReturnConfirmationModal } from "../return-confirmation-modal";
import { OwnerReturnPinCard } from "../owner-return-pin-card";
import { returnPinSupportMailto } from "@/lib/return-pin";

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn(), toast: vi.fn() }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.apiRequest }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

const base = {
  usesReturnPin: true, entered: false, inPerson: false, reportBy: null, reportByText: null,
  locked: false, lockedUntil: null, minutesRemaining: 0, supportLocked: false, supportEmail: "support@shareswap.app",
};

function answerWith(state: object | null) {
  vi.stubGlobal("fetch", vi.fn(async () => state
    ? ({ ok: true, json: async () => state })
    : ({ ok: false, json: async () => ({}) })));
}

function wrap(node: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{node}</QueryClientProvider>);
}

function modal(role: "owner" | "borrower", extra: Record<string, unknown> = {}) {
  return wrap(
    <ReturnConfirmationModal isOpen onClose={vi.fn()} requestId={9} itemName="Tent" depositAmount={20}
      userRole={role} requestType="BORROW" isEarlyReturn={false} onSuccess={vi.fn()} {...extra} />,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("Return PIN, owner card", () => {
  it("shows the PIN with both sentences for an in-app deposit", async () => {
    answerWith({ ...base, pin: "4821" });
    wrap(<OwnerReturnPinCard requestId={9} status="IN_PROGRESS" />);
    expect(await screen.findByTestId("owner-return-pin")).toHaveTextContent("4821");
    expect(screen.getByTestId("owner-return-pin-card")).toHaveTextContent("Check your item before sharing this PIN. You'll have 48 hours to report damage.");
  });
  it("leaves out the second sentence for an in-person deposit", async () => {
    answerWith({ ...base, inPerson: true, pin: "4821" });
    wrap(<OwnerReturnPinCard requestId={9} status="IN_PROGRESS" />);
    await screen.findByTestId("owner-return-pin");
    expect(screen.getByTestId("owner-return-pin-card")).toHaveTextContent("Check your item before sharing this PIN.");
    expect(screen.getByTestId("owner-return-pin-card")).not.toHaveTextContent("48 hours");
  });
  it("shows nothing when the server sends no PIN (borrower, or already entered)", async () => {
    answerWith({ ...base });
    wrap(<OwnerReturnPinCard requestId={9} status="IN_PROGRESS" />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByTestId("owner-return-pin-card")).not.toBeInTheDocument();
  });
});

describe("Return PIN, borrower entry", () => {
  it("asks for the PIN instead of offering the old Return Item flow, and never shows a PIN", async () => {
    answerWith({ ...base });
    modal("borrower");
    expect(await screen.findByTestId("input-return-pin")).toBeInTheDocument();
    expect(screen.getByText("Don't hand over the item until you get the PIN. You need it to get your deposit back.")).toBeInTheDocument();
    expect(screen.getByTestId("link-cant-get-return-pin")).toHaveAttribute("href", returnPinSupportMailto(9, "support@shareswap.app"));
    expect(screen.getByTestId("link-cant-get-return-pin").getAttribute("href")).toContain("Request%20number%3A%209");
  });
  it("uses the old flow when the request has no Return PIN", async () => {
    answerWith({ ...base, usesReturnPin: false });
    modal("borrower");
    expect(await screen.findByRole("button", { name: "Return Item" })).toBeInTheDocument();
    expect(screen.queryByTestId("input-return-pin")).not.toBeInTheDocument();
  });
  it("a wrong PIN says how many tries are left", async () => {
    answerWith({ ...base });
    mocks.apiRequest.mockRejectedValueOnce(Object.assign(new Error("x"), { status: 400, incorrect: true, attemptsRemaining: 3 }));
    modal("borrower");
    fireEvent.change(await screen.findByTestId("input-return-pin"), { target: { value: "1111" } });
    fireEvent.click(screen.getByTestId("button-submit-return-pin"));
    expect(await screen.findByTestId("return-pin-error")).toHaveTextContent("3 tries left");
  });
  it("the 15-minute lock and the support lock replace the input", async () => {
    answerWith({ ...base });
    mocks.apiRequest.mockRejectedValueOnce(Object.assign(new Error("x"), { status: 429, rateLimited: true, minutesRemaining: 15 }));
    modal("borrower");
    fireEvent.change(await screen.findByTestId("input-return-pin"), { target: { value: "1111" } });
    fireEvent.click(screen.getByTestId("button-submit-return-pin"));
    expect(await screen.findByTestId("return-pin-locked")).toHaveTextContent("15 minutes");
    cleanup();
    answerWith({ ...base, supportLocked: true });
    modal("borrower");
    expect(await screen.findByTestId("return-pin-support-locked")).toHaveTextContent("support@shareswap.app");
    expect(screen.getByTestId("link-cant-get-return-pin")).toBeInTheDocument();
  });
  it("a server failure says something went wrong, keeps the digits and does not close the form", async () => {
    answerWith({ ...base });
    const shielded = "Something went wrong on our side. Please try again in a moment.";
    const onSuccess = vi.fn();
    // What apiRequest throws for a shielded 500 (api-server/src/friendly-errors.ts).
    mocks.apiRequest.mockRejectedValueOnce(Object.assign(new Error(`${shielded} (Reference: SS-0000ABCD)`), { status: 500, error: shielded }));
    modal("borrower", { onSuccess });
    fireEvent.change(await screen.findByTestId("input-return-pin"), { target: { value: "4821" } });
    fireEvent.click(screen.getByTestId("button-submit-return-pin"));
    expect(await screen.findByTestId("return-pin-error")).toHaveTextContent(shielded);
    expect(screen.getByTestId("input-return-pin")).toHaveValue("4821");
    expect(onSuccess).not.toHaveBeenCalled();
  });
  it("the right PIN marks the item returned and closes the form", async () => {
    answerWith({ ...base });
    const onSuccess = vi.fn();
    mocks.apiRequest.mockResolvedValueOnce({ json: async () => ({ success: true, inPerson: false, reportBy: "x", message: "ok" }) });
    modal("borrower", { onSuccess });
    fireEvent.change(await screen.findByTestId("input-return-pin"), { target: { value: "4821" } });
    fireEvent.click(screen.getByTestId("button-submit-return-pin"));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/requests/9/return-pin/verify", { pin: "4821" });
  });
});

describe("Return PIN, owner confirm form", () => {
  it("in-app: shows the report-by line and the refund button", async () => {
    answerWith({ ...base, entered: true, reportByText: "Thu, Jan 2, 3:00 PM PST" });
    modal("owner");
    expect(await screen.findByTestId("report-damage-by")).toHaveTextContent("Report damage by Thu, Jan 2, 3:00 PM PST");
    expect(screen.getByRole("button", { name: "Confirm & refund deposit" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm Return" })).not.toBeInTheDocument();
  });
  it("in person: plain Confirm and the give-the-deposit-back line", async () => {
    answerWith({ ...base, entered: true, inPerson: true });
    modal("owner", { depositMethod: "in_person" });
    expect(await screen.findByTestId("give-deposit-back")).toHaveTextContent("If you haven't already, give the deposit back.");
    expect(screen.getByRole("button", { name: "Confirm" })).toBeInTheDocument();
    expect(screen.queryByTestId("report-damage-by")).not.toBeInTheDocument();
  });
  it("without a Return PIN the form is unchanged", async () => {
    answerWith(null);
    modal("owner");
    expect(await screen.findByRole("button", { name: "Confirm Return" })).toBeInTheDocument();
  });
});
