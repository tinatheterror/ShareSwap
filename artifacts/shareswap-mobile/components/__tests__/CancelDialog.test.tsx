import React, { act } from "react";
import renderer from "react-test-renderer";
import { Modal, Text } from "react-native";
import { cancelDialog } from "@workspace/api-client-react/cancel-flow";
import { CancelDialog } from "../CancelDialog";
import { CancelOutcomeBanner } from "../CancelOutcomeBanner";

function render(element: React.ReactElement) {
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(element); });
  return tree;
}
const texts = (tree: renderer.ReactTestRenderer) =>
  tree.root.findAllByType(Text).map((node) => [node.props.children].flat().join(""));
const byTestId = (tree: renderer.ReactTestRenderer, id: string) => tree.root.findByProps({ testID: id });

describe("mobile CancelDialog", () => {
  let tree: renderer.ReactTestRenderer | undefined;
  afterEach(() => {
    if (tree) act(() => { tree!.unmount(); });
    tree = undefined;
  });

  it("shows what a borrow refunds with both buttons, and no penalty", () => {
    const onConfirm = jest.fn();
    const onKeep = jest.fn();
    tree = render(<CancelDialog spec={cancelDialog({ requestType: "BORROW", status: "DEPOSIT_CONFIRMED", role: "requester", depositPlaced: true }, "mobile")} pending={false} onConfirm={onConfirm} onKeep={onKeep} />);

    expect(tree.root.findByType(Modal).props.visible).toBe(true);
    expect(texts(tree)).toEqual([
      "Cancel this booking?",
      "Any deposit hold is released and everything you paid is refunded, except the processing fee if one was charged.",
      "Keep booking",
      "Cancel",
    ]);

    const keep = byTestId(tree, "cancel-dialog-keep");
    const confirm = byTestId(tree, "cancel-dialog-confirm");
    act(() => { confirm.props.onPress(); });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onKeep).not.toHaveBeenCalled();
    act(() => { keep.props.onPress(); });
    expect(onKeep).toHaveBeenCalledTimes(1);
  });

  it("with no in-app deposit paid it shows only the title, Keep booking and Cancel, for the owner and the renter", () => {
    const shown: string[][] = [];
    for (const [requestType, role, status] of [["RENT", "requester", "ACCEPTED"], ["RENT", "owner", "ACCEPTED"], ["BORROW", "requester", "PENDING"], ["BORROW", "owner", "ACCEPTED"]] as const) {
      tree = render(<CancelDialog spec={cancelDialog({ requestType, status, role, depositPlaced: false }, "mobile")} pending={false} onConfirm={jest.fn()} onKeep={jest.fn()} />);
      shown.push([`${requestType}/${role}/${status}`, ...texts(tree)]);
      act(() => { tree!.unmount(); });
      tree = undefined;
    }
    expect(shown).toEqual([
      ["RENT/requester/ACCEPTED", "Cancel this booking?", "Keep booking", "Cancel"],
      ["RENT/owner/ACCEPTED", "Cancel this booking?", "Keep booking", "Cancel"],
      ["BORROW/requester/PENDING", "Cancel this booking?", "Keep booking", "Cancel"],
      ["BORROW/owner/ACCEPTED", "Cancel this booking?", "Keep booking", "Cancel"],
    ]);
  });

  it("keeps its text once the deposit is paid: the owner's refund line and trust-point hint", () => {
    tree = render(<CancelDialog spec={cancelDialog({ requestType: "RENT", status: "DEPOSIT_CONFIRMED", role: "owner", depositPlaced: true }, "mobile")} pending={false} onConfirm={jest.fn()} onKeep={jest.fn()} />);
    expect(texts(tree)).toEqual([
      "Cancel this request?",
      "The borrower will get a full refund.",
      "Cancelling after the deposit is paid lowers your trust score by 5.",
      "Keep booking",
      "Cancel",
    ]);
  });

  it("is hidden without a spec, and both buttons are disabled while a cancel is in flight", () => {
    tree = render(<CancelDialog spec={null} pending={false} onConfirm={jest.fn()} onKeep={jest.fn()} />);
    expect(tree.root.findByType(Modal).props.visible).toBe(false);

    act(() => { tree!.update(<CancelDialog spec={cancelDialog({ requestType: "RENT", status: "ACCEPTED", role: "owner" }, "mobile")} pending onConfirm={jest.fn()} onKeep={jest.fn()} />); });
    expect(byTestId(tree, "cancel-dialog-keep").props.disabled).toBe(true);
    expect(byTestId(tree, "cancel-dialog-confirm").props.disabled).toBe(true);
    expect(texts(tree)[0]).toBe("Cancel this booking?");
  });

  it("the system back button on Android does not dismiss it mid-cancel", () => {
    const onKeep = jest.fn();
    tree = render(<CancelDialog spec={cancelDialog({ requestType: "BORROW", status: "ACCEPTED", role: "requester" }, "mobile")} pending onConfirm={jest.fn()} onKeep={onKeep} />);
    act(() => { tree!.root.findByType(Modal).props.onRequestClose(); });
    expect(onKeep).not.toHaveBeenCalled();
    act(() => { tree!.update(<CancelDialog spec={cancelDialog({ requestType: "BORROW", status: "ACCEPTED", role: "requester" }, "mobile")} pending={false} onConfirm={jest.fn()} onKeep={onKeep} />); });
    act(() => { tree!.root.findByType(Modal).props.onRequestClose(); });
    expect(onKeep).toHaveBeenCalledTimes(1);
  });

  it("draws the old GIFT confirmation with its own wording", () => {
    tree = render(<CancelDialog spec={cancelDialog({ requestType: "GIFT", status: "ACCEPTED", role: "owner" }, "mobile")} pending={false} onConfirm={jest.fn()} onKeep={jest.fn()} />);
    expect(texts(tree)).toEqual(["Cancel this gift?", "The requester will be notified.", "Keep it", "Cancel"]);
  });
});

describe("CancelOutcomeBanner", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("shows what the cancel did and hides itself", () => {
    const onHide = jest.fn();
    const tree = render(<CancelOutcomeBanner title="Request cancelled" message="Your $42 deposit hold was released. You were not charged." onHide={onHide} hideAfterMs={5000} />);
    expect(texts(tree)).toEqual(["Request cancelled", "Your $42 deposit hold was released. You were not charged."]);
    act(() => { jest.advanceTimersByTime(4999); });
    expect(onHide).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(1); });
    expect(onHide).toHaveBeenCalledTimes(1);
    act(() => { tree.unmount(); });
  });
});
