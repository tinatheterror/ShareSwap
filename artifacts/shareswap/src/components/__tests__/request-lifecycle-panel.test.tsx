import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.apiRequest }));
vi.mock("@/components/deposit-status-card", () => ({ DepositStatusCard: () => <div data-testid="deposit-card" /> }));

import { RequestLifecyclePanel } from "../request-lifecycle-panel";

const claim = (over: Record<string, unknown> = {}) => ({
  id: 9, claimType: "damage", reason: "Cracked screen", evidence: ["/api/private-files/" + "a".repeat(32)], requestedAmount: "20.00", approvedAmount: null,
  status: "CUSTOMER_RESPONSE_PENDING", responseDeadlineAt: null, borrowerResponse: null, borrowerEvidence: [], ...over,
});
const lifecycle = (role: "owner" | "borrower", claims: unknown[]) => ({
  lifecycle: { requestId: 1, stage: "RETURNED_PENDING_REVIEW", lateHours: 0, daysLate: 0, role, actions: role === "borrower" ? ["respond_to_claim"] : [], deposit: { amount: "50.00" } },
  claims, events: [],
});

let uploads: string[] = [];
function mockFetch(payload: unknown) {
  uploads = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.startsWith("/api/csrf-token")) return { ok: true, json: async () => ({ csrfToken: "t" }) };
    if (url.startsWith("/api/uploads/claim-evidence")) {
      const photoUrl = `/api/private-files/${String(uploads.length + 1).padStart(32, "0")}`;
      uploads.push(photoUrl);
      return { ok: true, json: async () => ({ url: photoUrl }) };
    }
    return { ok: true, json: async () => payload };
  }));
}
const renderPanel = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <RequestLifecyclePanel requestId={1} onContact={() => {}} />
  </QueryClientProvider>,
);
const files = (n: number) => Array.from({ length: n }, (_, i) => new File([`photo ${i}`], `p${i}.jpg`, { type: "image/jpeg" }));

beforeEach(() => {
  mocks.apiRequest.mockReset();
  mocks.apiRequest.mockResolvedValue({ ok: true, json: async () => ({}) });
  let n = 0;
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => `blob:photo-${n++}`, revokeObjectURL: () => {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("RequestLifecyclePanel: the borrower's response to a claim", () => {
  it("lets the borrower attach up to 5 photos, uploads them privately and sends them with the response", async () => {
    mockFetch(lifecycle("borrower", [claim()]));
    renderPanel();
    fireEvent.click(await screen.findByTestId("button-respond-claim-9"));
    const input = await screen.findByTestId("input-claim-response-photos");
    fireEvent.change(input, { target: { files: files(7) } });
    await waitFor(() => expect(screen.getAllByAltText(/Response photo/)).toHaveLength(5));
    expect(screen.getByText("Add photos").closest("button")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Remove response photo 5"));
    expect(screen.getAllByAltText(/Response photo/)).toHaveLength(4);

    fireEvent.change(screen.getByTestId("input-claim-response"), { target: { value: "It was already cracked" } });
    fireEvent.click(screen.getByTestId("button-submit-claim-response"));
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledTimes(1));
    expect(uploads).toHaveLength(4);
    expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/claims/9/respond", { response: "It was already cracked", evidence: uploads });
  });

  it("still sends a text-only response, with an empty photo list", async () => {
    mockFetch(lifecycle("borrower", [claim()]));
    renderPanel();
    fireEvent.click(await screen.findByTestId("button-respond-claim-9"));
    fireEvent.change(await screen.findByTestId("input-claim-response"), { target: { value: "Not me" } });
    fireEvent.click(screen.getByTestId("button-submit-claim-response"));
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/claims/9/respond", { response: "Not me", evidence: [] }));
  });

  it("shows the borrower's response and photos to both people once they are in", async () => {
    const photos = ["/api/private-files/" + "1".repeat(32), "/api/private-files/" + "2".repeat(32)];
    mockFetch(lifecycle("owner", [claim({ status: "UNDER_REVIEW", borrowerResponse: "It was like that", borrowerEvidence: photos })]));
    renderPanel();
    expect(await screen.findByTestId("claim-borrower-response-9")).toHaveTextContent("It was like that");
    const links = screen.getByTestId("claim-borrower-photos-9").querySelectorAll("a");
    expect([...links].map((a) => a.getAttribute("href"))).toEqual(photos);
  });
});

describe("RequestLifecyclePanel: returned-pending-review banner", () => {
  const withDeposit = (phase: string, claims: unknown[] = []) => {
    const base = lifecycle("owner", claims);
    return { ...base, lifecycle: { ...base.lifecycle, deadline: "2026-12-04", deposit: { amount: "50.00", phase } } };
  };
  it("shows no banner and no return deadline after a clean return", async () => {
    mockFetch(withDeposit("released"));
    renderPanel();
    await screen.findByTestId("lifecycle-panel-1");
    expect(screen.queryByText(/Returned pending review/)).toBeNull();
    expect(screen.queryByText(/Return deadline/)).toBeNull();
  });
  it("shows the banner, without the return deadline, while the deposit is held", async () => {
    mockFetch(withDeposit("hold"));
    renderPanel();
    expect(await screen.findByText(/Returned pending review/)).toBeTruthy();
    expect(screen.queryByText(/Return deadline/)).toBeNull();
  });
});

describe("RequestLifecyclePanel: a return waiting on the owner", () => {
  const overdueOwner = () => {
    const base = lifecycle("owner", []);
    return { ...base, lifecycle: { ...base.lifecycle, stage: "OVERDUE", deadline: "2026-12-04", daysLate: 3, actions: ["open_claim", "arrange_return"] } };
  };
  const renderWith = (requestStatus?: string) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RequestLifecyclePanel requestId={1} requestStatus={requestStatus} onContact={() => {}} />
    </QueryClientProvider>,
  );
  it("still shows the overdue banner and the claim and contact buttons while the borrower has not marked it returned", async () => {
    mockFetch(overdueOwner());
    renderWith("IN_PROGRESS");
    expect(await screen.findByTestId("overdue-banner-1")).toBeTruthy();
    expect(screen.getByTestId("button-banner-report-issue-1")).toBeTruthy();
    expect(screen.getByTestId("button-contact-return-1")).toBeTruthy();
  });
  it("hides the overdue banner, Open a claim and Contact once the return is requested, even if the stage is stale", async () => {
    mockFetch(overdueOwner());
    renderWith("RETURN_REQUESTED");
    await screen.findByTestId("lifecycle-panel-1");
    expect(screen.queryByTestId("overdue-banner-1")).toBeNull();
    expect(screen.queryByTestId("button-banner-report-issue-1")).toBeNull();
    expect(screen.queryByTestId("button-open-claim-1")).toBeNull();
    expect(screen.queryByTestId("button-contact-return-1")).toBeNull();
  });
});
