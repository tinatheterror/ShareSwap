import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cancelDialog } from "@workspace/api-client-react/cancel-flow";
import { CancelDialog } from "../cancel-dialog";

afterEach(cleanup);

describe("web CancelDialog", () => {
  it("shows what a borrow refunds with both buttons, Cancel emphasised", () => {
    const onConfirm = vi.fn();
    const onKeep = vi.fn();
    const spec = cancelDialog({ requestType: "BORROW", status: "DEPOSIT_CONFIRMED", role: "requester", depositPlaced: true }, "web");
    render(<CancelDialog spec={spec} pending={false} onConfirm={onConfirm} onKeep={onKeep} />);

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/except the processing fee if one was charged\.$/)).toBeInTheDocument();
    expect(screen.queryByText(/isn't refundable if you cancel/)).toBeNull();
    expect(screen.queryByText(/penalty/i)).toBeNull();

    const buttons = screen.getAllByRole("button").filter((b) => b.getAttribute("data-testid")?.startsWith("cancel-dialog-"));
    expect(buttons.map((b) => b.textContent)).toEqual(["Keep booking", "Cancel"]);
    const keep = screen.getByTestId("cancel-dialog-keep");
    const confirm = screen.getByTestId("cancel-dialog-confirm");
    expect(confirm.className).toContain("bg-destructive");

    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onKeep).not.toHaveBeenCalled();
    fireEvent.click(keep);
    expect(onKeep).toHaveBeenCalledTimes(1);
  });

  it("with no in-app deposit paid it shows only the title, Keep booking and Cancel, for the owner and the renter", () => {
    for (const [requestType, role, status] of [["RENT", "requester", "ACCEPTED"], ["RENT", "owner", "ACCEPTED"], ["BORROW", "requester", "PENDING"], ["BORROW", "owner", "ACCEPTED"]] as const) {
      const { unmount } = render(<CancelDialog spec={cancelDialog({ requestType, status, role, depositPlaced: false }, "web")} pending={false} onConfirm={vi.fn()} onKeep={vi.fn()} />);
      expect(screen.getByRole("dialog"), `${requestType}/${role}/${status}`).toBeInTheDocument();
      expect(screen.getByText("Cancel this booking?")).toBeInTheDocument();
      // No visible body text: the description is empty (kept for screen readers) and there is no hint.
      expect(screen.getByRole("dialog").querySelector('[id*="description"]')?.textContent ?? "").toBe("");
      expect(screen.queryByTestId("cancel-dialog-hint")).toBeNull();
      const buttons = screen.getAllByRole("button").filter((b) => b.getAttribute("data-testid")?.startsWith("cancel-dialog-"));
      expect(buttons.map((b) => b.textContent)).toEqual(["Keep booking", "Cancel"]);
      unmount();
    }
  });

  it("keeps its text once the deposit is paid: the owner's refund line and trust-point hint", () => {
    render(<CancelDialog spec={cancelDialog({ requestType: "RENT", status: "DEPOSIT_CONFIRMED", role: "owner", depositPlaced: true }, "web")} pending={false} onConfirm={vi.fn()} onKeep={vi.fn()} />);
    expect(screen.getByText("Cancel this request?")).toBeInTheDocument();
    expect(screen.getByText("The borrower will get a full refund.")).toBeInTheDocument();
    expect(screen.getByTestId("cancel-dialog-hint")).toHaveTextContent("Cancelling after the deposit is paid lowers your trust score by 5.");
  });

  it("is closed without a spec, and locks both buttons while a cancel is in flight", () => {
    const { rerender } = render(<CancelDialog spec={null} pending={false} onConfirm={vi.fn()} onKeep={vi.fn()} />);
    expect(screen.queryByRole("dialog")).toBeNull();

    rerender(<CancelDialog spec={cancelDialog({ requestType: "RENT", status: "ACCEPTED", role: "owner" }, "web")} pending onConfirm={vi.fn()} onKeep={vi.fn()} />);
    expect(screen.getByTestId("cancel-dialog-keep")).toBeDisabled();
    expect(screen.getByTestId("cancel-dialog-confirm")).toBeDisabled();
    expect(screen.getByText("Cancelling…")).toBeInTheDocument();
  });

  it("draws the old SWAP confirmation with Cancel as the emphasised button", () => {
    render(<CancelDialog spec={cancelDialog({ requestType: "SWAP", status: "ACCEPTED", role: "requester" }, "web")} pending={false} onConfirm={vi.fn()} onKeep={vi.fn()} />);
    expect(screen.getByText("The owner has already accepted your request.")).toBeInTheDocument();
    expect(screen.getByTestId("cancel-dialog-keep")).toHaveTextContent("Keep booking");
    expect(screen.getByTestId("cancel-dialog-confirm")).toHaveTextContent("Cancel");
    expect(screen.getByTestId("cancel-dialog-confirm").className).toContain("bg-destructive");
  });
});
