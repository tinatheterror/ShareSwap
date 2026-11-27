import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.apiRequest }));
vi.mock("@/components/deposit-status-card", () => ({ DepositStatusCard: () => <div data-testid="deposit-card" /> }));

import { ConditionPhotosEvidence } from "../borrow/condition-photos-evidence";
import { RequestLifecyclePanel } from "../request-lifecycle-panel";

const token = (c: string) => `/api/private-files/${c.repeat(32)}`;
const photos = [
  { id: 1, url: token("a"), mine: false, by: "owner", byName: "Olive", stage: "pickup", at: "2026-11-20T10:00:00.000Z" },
  { id: 2, url: token("b"), mine: true, by: "requester", byName: "Remy", stage: "pickup", at: "2026-11-20T11:00:00.000Z" },
];
const wrap = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);

function stubFetch(handlers: Record<string, unknown>) {
  const calls: string[] = [];
  const answer = async (url: string) => {
    calls.push(url);
    const key = Object.keys(handlers).find((k) => String(url).startsWith(k));
    return key ? { ok: true, status: 200, json: async () => handlers[key] } : { ok: false, status: 404, json: async () => ({}) };
  };
  mocks.apiRequest.mockImplementation(async (_method: string, url: string) => answer(url));
  vi.stubGlobal("fetch", vi.fn(answer));
  return calls;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("ConditionPhotosEvidence", () => {
  it("shows a labelled thumbnail row with who added each photo, the stage and the date", async () => {
    stubFetch({ "/api/requests/7/condition-photos": { photos } });
    wrap(<ConditionPhotosEvidence requestId={7} />);
    expect(await screen.findByText("Condition photos")).toBeInTheDocument();
    expect(screen.getAllByRole("img")).toHaveLength(2);
    expect(screen.getByTestId("condition-photo-1")).toHaveTextContent("Owner · pickup · Nov 20");
    expect(screen.getByTestId("condition-photo-2")).toHaveTextContent("You · pickup");
    expect(screen.getByTestId("condition-photo-1")).toHaveAttribute("href", token("a"));
  });

  it("is hidden when there are no photos", async () => {
    const calls = stubFetch({ "/api/requests/7/condition-photos": { photos: [] } });
    wrap(<ConditionPhotosEvidence requestId={7} />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(screen.queryByText("Condition photos")).toBeNull();
  });

  it("an admin reads the admin endpoint", async () => {
    const calls = stubFetch({ "/api/admin/requests/7/condition-photos": { photos: [{ ...photos[0], mine: undefined }] } });
    wrap(<ConditionPhotosEvidence requestId={7} admin />);
    expect(await screen.findByText("Condition photos")).toBeInTheDocument();
    expect(calls).toEqual(["/api/admin/requests/7/condition-photos"]);
  });
});

describe("the claim cards", () => {
  const claim = { id: 9, claimType: "damage", reason: "Cracked", evidence: [], requestedAmount: "20.00", approvedAmount: null, status: "CUSTOMER_RESPONSE_PENDING", responseDeadlineAt: null, borrowerResponse: null, borrowerEvidence: [] };
  const lifecycle = (role: "owner" | "borrower") => ({
    lifecycle: { requestId: 1, stage: "RETURNED_PENDING_REVIEW", lateHours: 0, daysLate: 0, role, actions: role === "borrower" ? ["respond_to_claim"] : [], deposit: { amount: "50.00" } },
    claims: [claim], events: [],
  });

  for (const role of ["owner", "borrower"] as const) {
    it(`the ${role} sees the condition photos next to the claim`, async () => {
      stubFetch({ "/api/requests/1/condition-photos": { photos }, "/api/requests/1/lifecycle": lifecycle(role), "/api/requests/1": lifecycle(role) });
      wrap(<RequestLifecyclePanel requestId={1} onContact={() => {}} />);
      expect(await screen.findByTestId("claim-condition-photos-9")).toBeInTheDocument();
      expect(screen.getAllByRole("img")).toHaveLength(2);
    });
  }

  it("the borrower also sees them inside the response form", async () => {
    stubFetch({ "/api/requests/1/condition-photos": { photos }, "/api/requests/1": lifecycle("borrower") });
    wrap(<RequestLifecyclePanel requestId={1} onContact={() => {}} />);
    fireEvent.click(await screen.findByTestId("button-respond-claim-9"));
    expect(await screen.findByTestId("response-condition-photos")).toBeInTheDocument();
  });
});
