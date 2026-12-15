import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExtensionAnswerBanner } from "../extension-answer-banner";
import { extensionRequestedStampText } from "@/lib/extension-price";

afterEach(cleanup);

const base = { message: "+1 day", newReturnDate: "Dec 25", amount: 5.71, busy: false };

describe("ExtensionAnswerBanner (the owner's pending request)", () => {
  it("shows the charge note and Accept ($5.71) / Decline, and they answer", () => {
    const onAccept = vi.fn();
    const onDecline = vi.fn();
    render(<ExtensionAnswerBanner {...base} onAccept={onAccept} onDecline={onDecline} />);
    expect(screen.getByText("Extension requested: +1 day")).toBeInTheDocument();
    expect(screen.getByText("New return date: Dec 25")).toBeInTheDocument();
    expect(screen.getByTestId("extension-charge-note").textContent).toBe("$5.71 charged to the renter when you accept");
    fireEvent.click(screen.getByRole("button", { name: "Accept ($5.71)" }));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it("a free borrow extension has plain Accept and no charge note", () => {
    render(<ExtensionAnswerBanner {...base} amount={0} onAccept={vi.fn()} onDecline={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Accept" })).toBeInTheDocument();
    expect(screen.queryByTestId("extension-charge-note")).toBeNull();
  });
});

describe("the chat stamp", () => {
  it("is one plain line: who asked, how many days, and the new return date", () => {
    expect(extensionRequestedStampText("Tina L.", 1, "Dec 25")).toBe("⏳ Tina L. requested +1 day · New return date: Dec 25");
    expect(extensionRequestedStampText("You", 3, "Dec 27")).toBe("⏳ You requested +3 days · New return date: Dec 27");
  });
});
