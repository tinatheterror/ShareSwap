import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ACCEPT_BLOCKED_MESSAGE, AcceptBlockedNote, isAcceptBlocked } from "../accept-blocked";

afterEach(cleanup);

describe("accept blocked while another request is accepted", () => {
  it("is on only for a pending request the server marked acceptBlocked", () => {
    expect(isAcceptBlocked({ status: "PENDING", acceptBlocked: true })).toBe(true);
    expect(isAcceptBlocked({ status: "PENDING", acceptBlocked: false })).toBe(false);
    expect(isAcceptBlocked({ status: "PENDING" })).toBe(false);
    expect(isAcceptBlocked({ status: "ACCEPTED", acceptBlocked: true })).toBe(false);
  });

  it("tells the owner why, in the words they were given", () => {
    render(<AcceptBlockedNote requestId={5} />);
    expect(screen.getByTestId("accept-blocked-5").textContent).toBe("You already have an accepted request for this item.");
    expect(ACCEPT_BLOCKED_MESSAGE).toBe("You already have an accepted request for this item.");
  });
});
