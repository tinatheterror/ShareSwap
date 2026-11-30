import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: 1, username: "admin", isAdmin: true }, logoutMutation: { mutate: vi.fn() } }) }));

import { AdminLayout } from "../admin-layout";

afterEach(cleanup);

function show(stats: { openReports?: number } | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (stats) client.setQueryData(["/api/admin/stats"], stats);
  const { hook } = memoryLocation({ path: "/admin" });
  return render(
    <QueryClientProvider client={client}>
      <Router hook={hook}>
        <AdminLayout><div>page</div></AdminLayout>
      </Router>
    </QueryClientProvider>,
  );
}

describe("AdminLayout open-report badge", () => {
  it("shows the count next to Reports when reports are waiting", () => {
    show({ openReports: 3 });
    expect(screen.getAllByTestId("admin-open-reports-badge")[0].textContent).toBe("3");
  });

  it("caps a large count", () => {
    show({ openReports: 250 });
    expect(screen.getAllByTestId("admin-open-reports-badge")[0].textContent).toBe("99+");
  });

  it("shows no badge when the queue is empty or stats are missing", () => {
    show({ openReports: 0 });
    expect(screen.queryAllByTestId("admin-open-reports-badge")).toHaveLength(0);
    cleanup();
    show(null);
    expect(screen.queryAllByTestId("admin-open-reports-badge")).toHaveLength(0);
  });
});
