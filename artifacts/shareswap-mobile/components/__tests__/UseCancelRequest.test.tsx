import React, { act } from "react";
import renderer from "react-test-renderer";
import { useCancelRequest } from "@/hooks/useCancelRequest";

// The flow both apps share, run here with mobile's React: the person confirmed in the dialog, so the hook just sends the cancel and reports what the
// server did. There is no penalty and nothing to acknowledge.

type Api = ReturnType<typeof useCancelRequest>;

function mount(send: (id: number, body: unknown) => Promise<unknown>) {
  const onDone = jest.fn();
  const onError = jest.fn();
  const ref: { current: Api | null } = { current: null };
  function Harness() {
    ref.current = useCancelRequest({ send, onDone, onError });
    return null;
  }
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<Harness />); });
  return { api: () => ref.current!, onDone, onError, unmount: () => act(() => { tree.unmount(); }) };
}

const context = { requestId: 7, role: "requester" as const, otherPartyName: "Sam" };

describe("useCancelRequest on mobile", () => {
  it("a cancel is one call with no body, and a done callback with the server's sentence", async () => {
    const send = jest.fn(async () => ({ success: true, message: "Request cancelled. The $2.75 processing fee is not refunded." }));
    const { api, onDone, unmount } = mount(send);

    await act(async () => { await api().cancel(context); });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(7, {});
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: "done", message: "Request cancelled. The $2.75 processing fee is not refunded." }), context);
    unmount();
  });

  it("the hook has no penalty prompt: nothing to proceed with or dismiss", () => {
    const { api, unmount } = mount(jest.fn());
    expect(Object.keys(api()).sort()).toEqual(["cancel", "pending", "pendingId"]);
    unmount();
  });

  it("a failed cancel reports the server's wording", async () => {
    const send = jest.fn().mockRejectedValue(Object.assign(new Error("We couldn't release your payment. Nothing was changed — please try again."), { code: "REFUND_FAILED", retryable: true }));
    const { api, onError, unmount } = mount(send);
    await act(async () => { await api().cancel(context); });
    expect(onError).toHaveBeenCalledWith("We couldn't release your payment. Nothing was changed — please try again.", expect.objectContaining({ retryable: true }));
    unmount();
  });

  it("a second tap while one is in flight is ignored", async () => {
    let release!: (value: unknown) => void;
    const send = jest.fn(() => new Promise((resolve) => { release = resolve; }));
    const { api, unmount } = mount(send);

    let first!: Promise<void>;
    act(() => { first = api().cancel(context); });
    expect(api().pending).toBe(true);
    await act(async () => { await api().cancel(context); });
    expect(send).toHaveBeenCalledTimes(1);

    await act(async () => { release({ message: "Request cancelled." }); await first; });
    expect(api().pending).toBe(false);
    unmount();
  });
});
