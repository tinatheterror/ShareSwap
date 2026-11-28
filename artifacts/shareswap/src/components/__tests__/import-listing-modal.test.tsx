import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ ensureAiConsent: vi.fn(async () => true) }));
vi.mock("@/components/ai-consent", () => ({ useAiConsent: () => ({ ensureAiConsent: mocks.ensureAiConsent }) }));
vi.mock("wouter", () => ({ useLocation: () => ["/", vi.fn()] }));
vi.mock("@/lib/import-store", () => ({ setImportedPhotos: vi.fn() }));

import { ImportListingModal } from "../import-listing-modal";

function setTouch(touch: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: touch && query === "(hover: none) and (pointer: coarse)",
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}
const image = (name: string, type = "image/png") => new File(["x"], name, { type });
const open = () => render(<ImportListingModal isOpen onClose={() => undefined} />);
const pick = (files: File[]) => fireEvent.change(screen.getByTestId("import-file-input"), { target: { files } });

beforeEach(() => {
  setTouch(false);
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => `blob:${Math.random()}`), revokeObjectURL: vi.fn() }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); mocks.ensureAiConsent.mockClear(); });

describe("Import a Listing card", () => {
  it("shows the title, the three steps and the drop zone", () => {
    open();
    expect(screen.getByText("Import a Listing")).toBeTruthy();
    for (const title of ["1. Screenshot your listing", "2. Upload up to 5 screenshots", "3. Generate your listing"]) expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText("Take screenshots of your listing from any marketplace.")).toBeTruthy();
    expect(screen.getByText("Drop screenshots here")).toBeTruthy();
    expect(screen.getByText("JPG, PNG or WEBP · Up to 5")).toBeTruthy();
    expect(screen.getByTestId("import-browse").textContent).toBe("Browse files");
  });

  it("only accepts JPG, PNG and WEBP, and the picker is limited to them", () => {
    open();
    expect(screen.getByTestId("import-file-input").getAttribute("accept")).toBe("image/jpeg,image/png,image/webp");
    expect(screen.getByTestId("import-file-input").hasAttribute("capture")).toBe(false);
    pick([image("a.gif", "image/gif"), image("b.pdf", "application/pdf")]);
    expect(screen.queryByTestId("import-selected")).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(/Only JPG, PNG or WEBP/);
    pick([image("c.jpg", "image/jpeg"), image("d.webp", "image/webp")]);
    expect(screen.getByText("2 of 5 added")).toBeTruthy();
  });

  it("stops at five files, shows thumbnails with a remove button, and a removed file frees a slot", () => {
    open();
    pick(Array.from({ length: 7 }, (_, i) => image(`s${i}.png`)));
    expect(screen.getByText("5 of 5 added")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/up to 5/);
    expect(screen.getAllByRole("img")).toHaveLength(5);
    fireEvent.click(screen.getByLabelText("Remove screenshot 2"));
    expect(screen.getByText("4 of 5 added")).toBeTruthy();
  });

  it("keeps Scan listing disabled until a file is added, then starts after consent", async () => {
    open();
    const scan = screen.getByTestId("import-scan") as HTMLButtonElement;
    expect(scan.disabled).toBe(true);
    pick([image("a.png")]);
    expect(scan.disabled).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({}) })));
    fireEvent.click(scan);
    await waitFor(() => expect(mocks.ensureAiConsent).toHaveBeenCalledWith("screenshot_import"));
  });

  it("mints the drop zone while a file is dragged over it", () => {
    open();
    const zone = screen.getByTestId("import-dropzone");
    expect(zone.style.backgroundColor).toBe("transparent");
    fireEvent.dragEnter(zone);
    expect(zone.style.backgroundColor).toBe("rgb(220, 246, 239)");
    fireEvent.drop(zone, { dataTransfer: { files: [image("a.png")] } });
    expect(screen.getByText("1 of 5 added")).toBeTruthy();
    expect(zone.style.backgroundColor).toBe("transparent");
  });

  it("is a keyboard-operable button: Enter and Space open the picker", () => {
    open();
    const zone = screen.getByTestId("import-dropzone");
    expect(zone.getAttribute("role")).toBe("button");
    expect(zone.getAttribute("tabindex")).toBe("0");
    const click = vi.spyOn(screen.getByTestId("import-file-input") as HTMLInputElement, "click");
    fireEvent.keyDown(zone, { key: "Enter" });
    fireEvent.keyDown(zone, { key: " " });
    expect(click).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(zone, { key: "a" });
    expect(click).toHaveBeenCalledTimes(2);
  });

  it("on a touch device the heading says tap, Browse files is hidden and the whole box opens the picker", () => {
    setTouch(true);
    open();
    expect(screen.getByText("Tap to upload screenshots")).toBeTruthy();
    expect(screen.queryByText("Drop screenshots here")).toBeNull();
    expect(screen.queryByTestId("import-browse")).toBeNull();
    const click = vi.spyOn(screen.getByTestId("import-file-input") as HTMLInputElement, "click");
    fireEvent.click(screen.getByTestId("import-dropzone"));
    expect(click).toHaveBeenCalledTimes(1);
    pick([image("a.png"), image("b.png"), image("c.png")]);
    expect(screen.getByText("3 of 5 added")).toBeTruthy();
    fireEvent.click(screen.getByTestId("import-dropzone"));
    expect(click).toHaveBeenCalledTimes(2);
  });
});
