import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn(), uploadFileWithProgress: vi.fn() }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.apiRequest, uploadFileWithProgress: mocks.uploadFileWithProgress }));

import { ConditionPhotosDialog } from "../condition-photos-dialog";
import { PhotoThumb } from "../photo-attachments";

const tok = (c: string) => `/api/private-files/${c.repeat(32)}`;
const listing = (over: Record<string, unknown> = {}) => ({
  canAdd: true, max: 5, requestType: "RENT",
  photos: [
    { id: 1, url: tok("a"), mine: false, by: "owner", at: "2026-12-15T18:30:00.000Z" },
    { id: 2, url: tok("b"), mine: true, by: "requester", at: "2026-12-15T19:45:00.000Z" },
  ],
  ...over,
});

function renderDialog(data: unknown) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => data } } });
  return render(
    <QueryClientProvider client={client}>
      <ConditionPhotosDialog open onOpenChange={() => {}} requestId={7} />
    </QueryClientProvider>,
  );
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("ConditionPhotosDialog", () => {
  it("shows Your photos (editable) and the owner's photos (view-only), replacing the 'other person added' line", async () => {
    renderDialog(listing({ requestType: "BORROW", photos: [{ id: 1, url: tok("a"), mine: false, by: "owner", at: "2026-12-15T18:30:00.000Z" }] }));
    expect(await screen.findByText("Your photos")).toBeInTheDocument();
    expect(screen.getByText("Owner's photos")).toBeInTheDocument();
    expect(screen.queryByText(/The other person added/)).toBeNull();
    expect(screen.getByRole("button", { name: /Add photos/ })).toBeInTheDocument();
    const viewOnly = screen.getByTestId("view-only-photos");
    expect(within(viewOnly).queryByRole("button", { name: "Remove photo" })).toBeNull();
    expect(within(viewOnly).queryByText(/Add photos/)).toBeNull();
  });

  it("says Renter's photos on a rental and Borrower's photos on a borrow", async () => {
    const other = { id: 3, url: tok("c"), mine: false, by: "requester", at: null };
    renderDialog(listing({ requestType: "RENT", photos: [other] }));
    expect(await screen.findByText("Renter's photos")).toBeInTheDocument();
    cleanup();
    renderDialog(listing({ requestType: "BORROW", photos: [other] }));
    expect(await screen.findByText("Borrower's photos")).toBeInTheDocument();
  });

  it("shows the date and time under each photo, both people's", async () => {
    renderDialog(listing());
    await screen.findByText("Your photos");
    const times = screen.getAllByTestId("photo-time").map((n) => n.textContent ?? "");
    expect(times).toHaveLength(2);
    for (const t of times) expect(t).toMatch(/\d{1,2}:\d{2}/);
  });

  it("clicking a view-only photo enlarges it", async () => {
    renderDialog(listing());
    const viewOnly = await screen.findByTestId("view-only-photos");
    const image = within(viewOnly).getByTestId("photo-thumb-image");
    fireEvent.load(image);
    fireEvent.click(within(viewOnly).getByRole("button", { name: /enlarge photo/ }));
    const big = await screen.findByTestId("condition-photo-enlarged");
    expect(big).toHaveAttribute("src", tok("a"));
  });

  it("when photos can no longer be added, both people's photos are view-only", async () => {
    renderDialog(listing({ canAdd: false }));
    expect(await screen.findByText(/can no longer be added/)).toBeInTheDocument();
    expect(screen.getAllByTestId("view-only-photos")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /Add photos/ })).toBeNull();
  });
});

describe("adding a photo", () => {
  it("shows it with an uploading indicator at once, then its date and time once it is saved", async () => {
    let finish!: (v: { id: number; at: string }) => void;
    mocks.uploadFileWithProgress.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:http://x/new", revokeObjectURL: () => {} }));
    renderDialog(listing({ photos: [] }));
    await screen.findByText("Your photos");
    const input = screen.getByTestId("photo-input") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "p.jpg", { type: "image/jpeg" })] } });
    expect(await screen.findByRole("progressbar")).toBeInTheDocument();
    expect(screen.queryByTestId("photo-time")).toBeNull();
    finish({ id: 9, at: "2026-12-15T20:10:00.000Z" });
    await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
    expect(screen.getByTestId("photo-time").textContent).toMatch(/\d{1,2}:\d{2}/);
  });
});

describe("PhotoThumb", () => {
  it("shows a loading indicator until the image has loaded, then none", () => {
    render(<PhotoThumb src="/a.jpg" />);
    expect(screen.getByTestId("photo-thumb-loading")).toBeInTheDocument();
    fireEvent.load(screen.getByTestId("photo-thumb-image"));
    expect(screen.queryByTestId("photo-thumb-loading")).toBeNull();
    expect(screen.queryByTestId("photo-thumb-retry")).toBeNull();
  });

  it("shows an error with Retry when the image fails, and Retry asks for the file again", () => {
    render(<PhotoThumb src="/a.jpg" />);
    fireEvent.error(screen.getByTestId("photo-thumb-image"));
    expect(screen.getByTestId("photo-thumb-retry")).toHaveTextContent("Couldn't load");
    fireEvent.click(screen.getByTestId("photo-thumb-retry"));
    expect(screen.queryByTestId("photo-thumb-retry")).toBeNull();
    expect(screen.getByTestId("photo-thumb-loading")).toBeInTheDocument();
    expect(screen.getByTestId("photo-thumb-image").getAttribute("src")).toBe("/a.jpg?retry=1");
    fireEvent.load(screen.getByTestId("photo-thumb-image"));
    expect(screen.queryByTestId("photo-thumb-loading")).toBeNull();
  });

  it("a local preview is retried without a query string", () => {
    render(<PhotoThumb src="blob:http://x/abc" />);
    fireEvent.error(screen.getByTestId("photo-thumb-image"));
    fireEvent.click(screen.getByTestId("photo-thumb-retry"));
    expect(screen.getByTestId("photo-thumb-image").getAttribute("src")).toBe("blob:http://x/abc");
  });
});
