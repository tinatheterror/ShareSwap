import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExtensionRequestCard } from "../extension-request-card";

const base = { actorLabel: "Sam requested", days: 2, newReturnDate: "Dec 22, 2026", amount: 20, processingFee: 1.15, iRequested: false, canAnswer: true, answered: false, busy: false };
afterEach(cleanup);

describe("ExtensionRequestCard", () => {
  it("gives the owner Accept ($20) and Decline on the chat card, and they answer", () => {
    const onAccept = vi.fn();
    const onDecline = vi.fn();
    render(<ExtensionRequestCard {...base} onAccept={onAccept} onDecline={onDecline} />);
    fireEvent.click(screen.getByRole("button", { name: "Accept ($20)" }));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onDecline).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("extension-card-price").textContent).toBe("$20 for the extra days, charged to the renter when you accept");
  });

  it("a free borrow extension says just Accept", () => {
    render(<ExtensionRequestCard {...base} amount={0} processingFee={0} onAccept={vi.fn()} onDecline={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Accept" })).toBeInTheDocument();
    expect(screen.queryByTestId("extension-card-price")).toBeNull();
  });

  it("the renter sees the price they would be charged, and no buttons", () => {
    render(<ExtensionRequestCard {...base} actorLabel="You requested" iRequested canAnswer={false} onAccept={vi.fn()} onDecline={vi.fn()} />);
    expect(screen.getByTestId("extension-card-price").textContent).toBe("$20 + $1.15 fee, charged only if the owner accepts");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("an answered request shows 'Already responded' and no buttons", () => {
    render(<ExtensionRequestCard {...base} canAnswer={false} answered onAccept={vi.fn()} onDecline={vi.fn()} />);
    expect(screen.getByText("Already responded")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
