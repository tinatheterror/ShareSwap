import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useCancelRequest } from "./use-cancel-request";

// The flow both apps share, run here with web's React: the person confirmed in the dialog, so the hook just sends the cancel and reports what the
// server did. There is no penalty and nothing to acknowledge.

function setup(send: (id: number, body: unknown) => Promise<unknown>) {
  const onDone = vi.fn();
  const onError = vi.fn();
  const hook = renderHook(() => useCancelRequest({ send, onDone, onError }));
  return { ...hook, onDone, onError };
}

const context = { requestId: 7, role: "requester" as const, otherPartyName: "Sam" };

describe("useCancelRequest on web", () => {
  it("a cancel is one call with no body, and a done callback with the server's sentence", async () => {
    const send = vi.fn(async () => ({ success: true, message: "Request cancelled. The $2.75 processing fee is not refunded." }));
    const { result, onDone } = setup(send);

    await act(async () => { await result.current.cancel(context); });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(7, {});
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: "done", message: "Request cancelled. The $2.75 processing fee is not refunded." }), context);
  });

  it("the hook has no penalty prompt: nothing to proceed with or dismiss", () => {
    const { result } = setup(vi.fn());
    expect(Object.keys(result.current).sort()).toEqual(["cancel", "pending", "pendingId"]);
  });

  it("a failed cancel reports the server's wording", async () => {
    const send = vi.fn().mockRejectedValue(Object.assign(new Error("We couldn't release your payment. Nothing was changed — please try again."), { code: "REFUND_FAILED", retryable: true }));
    const { result, onError } = setup(send);

    await act(async () => { await result.current.cancel(context); });

    expect(onError).toHaveBeenCalledWith("We couldn't release your payment. Nothing was changed — please try again.", expect.objectContaining({ retryable: true }));
  });

  it("a second tap while one is in flight is ignored", async () => {
    let release!: (value: unknown) => void;
    const send = vi.fn(() => new Promise((resolve) => { release = resolve; }));
    const { result } = setup(send);

    let first!: Promise<void>;
    act(() => { first = result.current.cancel(context); });
    await waitFor(() => expect(result.current.pending).toBe(true));
    await act(async () => { await result.current.cancel(context); });
    expect(send).toHaveBeenCalledTimes(1);

    await act(async () => { release({ message: "Request cancelled." }); await first; });
    expect(result.current.pending).toBe(false);
  });
});
