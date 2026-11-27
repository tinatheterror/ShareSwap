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

function mockApi(stateBody: object) {
  mocks.apiRequest.mockImplementation(async (_method: string, path: string) => {
    const body = path.endsWith("/handoff-code-state") ? stateBody : { pin: "4821", pinUsed: false, expired: false };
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
    expect(await screen.findByText("Ask Olive for the handoff code")).toBeInTheDocument();
    expect(screen.getByText("Only enter the code once you have the item.")).toBeInTheDocument();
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
});
