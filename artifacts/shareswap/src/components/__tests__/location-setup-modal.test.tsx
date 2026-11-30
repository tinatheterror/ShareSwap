import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiRequest = vi.fn();
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...args: unknown[]) => apiRequest(...args) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { LocationSetupModal, NOT_IN_CANADA_MESSAGE, postalInputProblem, postalLookupKey } from "../location-setup-modal";

const json = (body: unknown) => ({ json: async () => body });

function mount(props: Partial<React.ComponentProps<typeof LocationSetupModal>> = {}) {
  const onComplete = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LocationSetupModal open onComplete={onComplete} {...props} />
    </QueryClientProvider>,
  );
  return { onComplete };
}
const typeCode = (value: string) => fireEvent.change(screen.getByTestId("location-postal-code"), { target: { value } });

// Braces matter: a function returned from a hook is run as its teardown, and the mock would be called.
beforeEach(() => {
  apiRequest.mockReset();
});
afterEach(cleanup);

describe("the postal code input rules", () => {
  it("looks up three characters or a whole postal code, and nothing before", () => {
    expect(postalLookupKey("v6b")).toBe("V6B");
    expect(postalLookupKey("V6B 1A1")).toBe("V6B1A1");
    for (const early of ["", "V6", "V6B1", "V6B1A"]) expect(postalLookupKey(early)).toBeNull();
  });

  it("says Canada only for anything that cannot be a Canadian postal code", () => {
    expect(postalInputProblem("90210")).toBe(NOT_IN_CANADA_MESSAGE);
    expect(postalInputProblem("SW1A 1AA")).toBe(NOT_IN_CANADA_MESSAGE);
    expect(postalInputProblem("V6B1")).toMatch(/first three characters/);
    expect(postalInputProblem("V6")).toBeNull();
    expect(postalInputProblem("V6B")).toBeNull();
  });
});

describe("LocationSetupModal", () => {
  it("shows the matched area's name to confirm, then saves the area and radius", async () => {
    apiRequest.mockImplementation(async (method: string, url: string) => (method === "GET" ? json({ fsa: "V6B", name: "Vancouver", province: "BC" }) : json({ success: true })));
    const { onComplete } = mount();
    expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);

    typeCode("v6b");
    await waitFor(() => expect(screen.getByTestId("location-area").textContent).toBe("Vancouver, BC"));
    expect(apiRequest).toHaveBeenCalledWith("GET", "/api/geo/postal/V6B");

    fireEvent.click(screen.getByLabelText("Near me (5 km)"));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
    expect(apiRequest).toHaveBeenLastCalledWith("POST", "/api/user/location", { postalCode: "V6B", radius: 5 });
  });

  it("says Canada only for a postal code outside Canada and cannot be continued", async () => {
    // What the real apiRequest does for a 404: the promise rejects.
    apiRequest.mockImplementation(() => {
      const refused = Promise.reject(new Error("404"));
      refused.catch(() => {});
      return refused;
    });
    const { onComplete } = mount();
    typeCode("90210");
    expect(screen.getByTestId("location-error").textContent).toBe(NOT_IN_CANADA_MESSAGE);
    expect(apiRequest).not.toHaveBeenCalled();
    typeCode("X9Z");
    await waitFor(() => expect(screen.getByTestId("location-error").textContent).toBe(NOT_IN_CANADA_MESSAGE));
    expect(screen.queryByTestId("location-area")).toBeNull();
    expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("is the same step for a first-time setup (no way out) and when changing a saved location", () => {
    apiRequest.mockResolvedValue(json({ fsa: "V6B", name: "Vancouver", province: "BC" }));
    const onCancel = vi.fn();
    mount({ onCancel, initialPostalCode: "V6B", initialRadius: 50 });
    expect((screen.getByTestId("location-postal-code") as HTMLInputElement).value).toBe("V6B");
    expect(screen.getByRole("radio", { name: "My region (50 km)" }).getAttribute("aria-checked")).toBe("true");
  });
});
