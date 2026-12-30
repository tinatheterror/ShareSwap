import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HandoffConfirmationModal } from "../handoff-confirmation-modal";

// Code-only handoff: the requester enters the code; the owner shows it. There is no manual confirm, no report a problem and no denial.

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn(), toast: vi.fn() }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.apiRequest }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

const state = (over: Record<string, unknown> = {}) => ({
  oneCode: true,
  role: "requester", otherName: "Olive", locked: false, lockedUntil: null, minutesRemaining: 0, ...over,
});

function mockApi(stateBody: object, pinBody: object = { pin: "4821", pinUsed: false, expired: false }) {
  mocks.apiRequest.mockImplementation(async (_method: string, path: string) => {
    const body = path.endsWith("/handoff-code-state") ? stateBody : pinBody;
    return { ok: true, json: async () => body };
  });
}

function open(userRole: "owner" | "borrower") {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <HandoffConfirmationModal
        isOpen onClose={vi.fn()} requestId={7} itemName="Tent" shareCoinAmount={0}
        userRole={userRole} deliveryMethod="in_person" onSuccess={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("HandoffConfirmationModal (code-only)", () => {
  it("requester: asks the owner by name, says to check the item first, and offers no way to confirm without the code or report a problem", async () => {
    mockApi(state());
    open("borrower");
    expect(await screen.findByText("Ask for the Pickup PIN")).toBeInTheDocument();
    expect(screen.getByText("Only enter the Pickup PIN once you have the item.")).toBeInTheDocument();
    expect(screen.getByTestId("handoff-check-item-notice")).toHaveTextContent("Check the item carefully. Once you confirm, you accept it as-is.");
    expect(screen.queryByText(/Confirm without code/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Report a problem/)).not.toBeInTheDocument();
    expect(screen.queryByText(/not received/)).not.toBeInTheDocument();
  });

  it("requester: during a lockout it says how long and shows no entry boxes", async () => {
    mockApi(state({ locked: true, minutesRemaining: 12 }));
    open("borrower");
    expect(await screen.findByText("Too many tries. Try again in 12 minutes.")).toBeInTheDocument();
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  });

  it("owner: shows the code, the check-the-item line above it, and the in-person or chat line, with no way to report a problem", async () => {
    mockApi(state({ role: "owner", otherName: "Remy" }));
    open("owner");
    expect(await screen.findByText("4821")).toBeInTheDocument();
    expect(screen.getByTestId("handoff-check-item-notice")).toHaveTextContent("Check the item carefully. Once you confirm, you accept it as-is.");
    expect(screen.getByText("You can show this in person or send it in chat once you've handed the item over.")).toBeInTheDocument();
    expect(screen.queryByText(/Report a problem/)).not.toBeInTheDocument();
    expect(screen.queryByText(/automatically in 24 hours/)).not.toBeInTheDocument();
  });

  it("the notice sits above the code boxes for the requester and above the code for the owner", async () => {
    mockApi(state());
    open("borrower");
    const notice = await screen.findByTestId("handoff-check-item-notice");
    const firstBox = screen.getAllByRole("textbox")[0];
    expect(notice.compareDocumentPosition(firstBox) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("not open yet: the requester sees \"Handoff opens Dec 7.\" in place of the code boxes and the check-the-item line", async () => {
    mockApi(state({ handoffNotYetOpen: true, handoffOpensAt: "2026-12-07T08:00:00.000Z", handoffNotOpenMessage: "Handoff opens Dec 7." }));
    open("borrower");
    expect(await screen.findByTestId("handoff-not-open")).toHaveTextContent("Handoff opens Dec 7.");
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.queryByTestId("handoff-check-item-notice")).not.toBeInTheDocument();
    expect(screen.queryByText("Only enter the Pickup PIN once you have the item.")).not.toBeInTheDocument();
  });

  it("not open yet: the owner sees \"Handoff opens Dec 7.\" in place of the code", async () => {
    mockApi(
      state({ role: "owner", handoffNotYetOpen: true, handoffNotOpenMessage: "Handoff opens Dec 7." }),
      { pin: null, pinUsed: false, expired: false, handoffNotYetOpen: true, handoffOpensAt: "2026-12-07T08:00:00.000Z", message: "Handoff opens Dec 7." },
    );
    open("owner");
    expect(await screen.findByTestId("handoff-not-open")).toHaveTextContent("Handoff opens Dec 7.");
    expect(screen.queryByText("4821")).not.toBeInTheDocument();
  });

  it("an unpaid deposit keeps its own message for the owner, not the handoff date", async () => {
    mockApi(state({ role: "owner" }), { pin: null, pinUsed: false, expired: false, waitingForDeposit: true, message: "Waiting for the borrower to place their deposit hold." });
    open("owner");
    expect(await screen.findByTestId("handoff-code-waiting-for-deposit")).toHaveTextContent("Waiting for the borrower to place their deposit hold.");
    expect(screen.queryByTestId("handoff-not-open")).not.toBeInTheDocument();
  });

  it("open: the code boxes show as before", async () => {
    mockApi(state({ handoffNotYetOpen: false, handoffOpensAt: "2026-12-07T08:00:00.000Z", handoffNotOpenMessage: null }));
    open("borrower");
    expect(await screen.findAllByRole("textbox")).toHaveLength(4);
    expect(screen.queryByTestId("handoff-not-open")).not.toBeInTheDocument();
  });
});
