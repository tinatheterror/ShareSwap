import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HandoffConfirmationModal } from "../handoff-confirmation-modal";
import { ProblemReportDialog } from "../problem-report-dialog";

// "Report a problem" opens a form, then a confirmation; nothing is created until "Submit report".

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn(), toast: vi.fn(), upload: vi.fn() }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.apiRequest, uploadFileWithProgress: mocks.upload }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

const REASONS = [
  { key: "no_show", label: "Other person didn't show up", photosHelp: false },
  { key: "damaged", label: "Item damaged", photosHelp: true },
];

function open(over: Record<string, unknown> = {}) {
  const props = { open: true, onOpenChange: vi.fn(), onSubmitted: vi.fn(), requestId: 7, reasons: REASONS, noun: "loan", ...over };
  render(<ProblemReportDialog {...(props as any)} />);
  return props;
}

const fill = (label: string, details = "The item never arrived.") => {
  fireEvent.click(screen.getByLabelText(label));
  fireEvent.change(screen.getByPlaceholderText("Tell us what happened"), { target: { value: details } });
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ProblemReportDialog", () => {
  it("Continue stays disabled until a reason and at least 10 characters of details are in", () => {
    open();
    const next = screen.getByTestId("continue-report");
    expect(next).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Item damaged"));
    expect(next).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText("Tell us what happened"), { target: { value: "too short" } });
    expect(next).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText("Tell us what happened"), { target: { value: "long enough now" } });
    expect(next).toBeEnabled();
  });

  it("shows the photo hint only for damage, not-as-described and wrong-item reasons", () => {
    open();
    expect(screen.queryByText("Photos help us resolve this faster.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Item damaged"));
    expect(screen.getByText("Photos help us resolve this faster.")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Other person didn't show up"));
    expect(screen.queryByText("Photos help us resolve this faster.")).not.toBeInTheDocument();
  });

  it("Cancel closes and sends nothing; the confirmation step says what it pauses; Go back keeps the inputs", async () => {
    const props = open();
    fill("Item damaged");
    fireEvent.click(screen.getByTestId("continue-report"));
    expect(await screen.findByText("Submit report?")).toBeInTheDocument();
    expect(screen.getByText("This will pause this loan until both sides are reviewed.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(screen.getByPlaceholderText("Tell us what happened")).toHaveValue("The item never arrived.");
    expect(screen.getByLabelText("Item damaged")).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    expect(mocks.apiRequest).not.toHaveBeenCalled();
  });

  it("Submit report posts { reason, details, photoIds } once, even when tapped twice", async () => {
    let finish: (v: unknown) => void = () => {};
    mocks.apiRequest.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const props = open();
    fill("Item damaged");
    fireEvent.click(screen.getByTestId("continue-report"));
    const submit = await screen.findByTestId("submit-report");
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(mocks.apiRequest).toHaveBeenCalledTimes(1);
    expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/requests/7/problem-report", { reason: "damaged", details: "The item never arrived.", photoIds: [] });
    finish({ ok: true, json: async () => ({ success: true }) });
    await waitFor(() => expect(props.onSubmitted).toHaveBeenCalledWith({ joined: false }));
  });

  it("an error keeps the form intact and says what went wrong", async () => {
    mocks.apiRequest.mockRejectedValue(new Error("Something went wrong. Please try again."));
    const props = open();
    fill("Other person didn't show up", "Nobody came to the meeting spot.");
    fireEvent.click(screen.getByTestId("continue-report"));
    fireEvent.click(await screen.findByTestId("submit-report"));
    expect(await screen.findByText("Something went wrong. Please try again.")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Tell us what happened")).toHaveValue("Nobody came to the meeting spot.");
    expect(screen.getByLabelText("Other person didn't show up")).toBeChecked();
    expect(props.onSubmitted).not.toHaveBeenCalled();
  });

  it("respond mode adds a side to the existing report", () => {
    open({ mode: "respond" });
    expect(screen.getByText("Add your side", { selector: "h2" })).toBeInTheDocument();
  });
});

describe("HandoffConfirmationModal: Report a problem", () => {
  function handoff(requestType: "SWAP" | "GIFT", onReportProblem = vi.fn()) {
    mocks.apiRequest.mockImplementation(async (_m: string, path: string) => ({
      ok: true,
      json: async () => (path.endsWith("/handoff-code-state")
        ? { hideManualConfirm: true, reportProblem: true, oneCode: true, autoConfirm: false, role: "requester", otherName: "Olive", locked: false, lockedUntil: null, minutesRemaining: 0 }
        : { pin: "4821", pinUsed: false, expired: false }),
    }));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <HandoffConfirmationModal isOpen onClose={vi.fn()} requestId={7} itemName="Tent" shareCoinAmount={0} userRole="borrower"
          requestType={requestType} deliveryMethod="in_person" onSuccess={vi.fn()} onReportProblem={onReportProblem} />
      </QueryClientProvider>,
    );
    return onReportProblem;
  }

  it("a tap hands over to the report form and creates nothing", async () => {
    const onReport = handoff("SWAP");
    fireEvent.click(await screen.findByRole("button", { name: "Report a problem" }));
    expect(onReport).toHaveBeenCalledTimes(1);
    expect(mocks.apiRequest.mock.calls.some(([, path]) => String(path).includes("report-handoff-problem") || String(path).includes("deny-handoff"))).toBe(false);
  });

  it("a gift has no report button at all", async () => {
    handoff("GIFT");
    expect(await screen.findByText(/handoff code/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Report a problem|not received/ })).not.toBeInTheDocument();
  });
});
