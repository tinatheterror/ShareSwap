import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { HandoffSheet } from "../HandoffSheet";
import { apiGet } from "@/lib/api";

// Code-only handoff screens: the requester enters the code; the owner shows it. No manual confirm, no report a problem, no denial.

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-haptics", () => ({ notificationAsync: jest.fn(), NotificationFeedbackType: { Success: "s", Warning: "w" } }));
jest.mock("@/hooks/useRequestChangeHaptics", () => ({ markOwnConfirm: jest.fn() }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0DCEA1", foreground: "#111", mutedForeground: "#666", card: "#fff", muted: "#f5f5f5", border: "#ddd", background: "#fff" }),
}));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn(), apiPost: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
}));

const state = (over: Record<string, unknown> = {}) => ({
  oneCode: true,
  role: "requester", otherName: "Olive", locked: false, lockedUntil: null, minutesRemaining: 0, ...over,
});

function mockApi(stateBody: object, pin: object = { pin: "4821", pinUsed: false, expired: false }) {
  (apiGet as jest.Mock).mockImplementation((path: string) =>
    Promise.resolve(path.endsWith("/handoff-code-state") ? stateBody : pin));
}

async function render(role: "owner" | "borrower", inPersonDeposit = false, depositAmount: number | null = null) {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      <HandoffSheet visible onClose={jest.fn()} onSuccess={jest.fn()} requestId={7} userRole={role} itemName="Tent" inPersonDeposit={inPersonDeposit} depositAmount={depositAmount} />,
    );
  });
  return tree;
}

const texts = (tree: renderer.ReactTestRenderer) => JSON.stringify(tree.toJSON());

beforeEach(() => jest.clearAllMocks());

test("requester: asks the owner by name for the code, says to check the item first, and offers no manual confirm or report", async () => {
  mockApi(state());
  const tree = await render("borrower");
  const out = texts(tree);
  expect(out).toContain("Ask for the Pickup PIN");
  expect(out).toContain("Only enter the Pickup PIN once you have the item.");
  expect(out).toContain("Check the item carefully. Once you confirm, you accept it as-is.");
  expect(tree.root.findAllByProps({ testID: "handoff-check-item-notice" }).length).toBeGreaterThan(0);
  expect(out).not.toContain("Confirm without code");
  expect(out).not.toContain("Report a problem");
  expect(out).not.toContain("not received");
});

test("requester: during a lockout it says how long, and offers no entry boxes", async () => {
  mockApi(state({ locked: true, minutesRemaining: 12 }));
  const tree = await render("borrower");
  expect(texts(tree)).toContain("Too many tries. Try again in 12 minutes.");
  expect(tree.root.findAllByProps({ keyboardType: "number-pad" })).toHaveLength(0);
});

test("owner: shows the code with the in-person or chat line, and no check-the-item line, and no way to report a problem", async () => {
  mockApi(state({ role: "owner", otherName: "Remy" }));
  const tree = await render("owner");
  const out = texts(tree);
  expect(out).toContain("4821");
  expect(out).not.toContain("Check the item carefully");
  expect(tree.root.findAllByProps({ testID: "handoff-check-item-notice" }).length).toBe(0);
  expect(out).toContain("You can show this in person or send it in chat once you've handed the item over.");
  expect(out).not.toContain("Report a problem");
  expect(out).not.toContain("automatically in 24 hours");
});

test("in-person deposit: owner and borrower are reminded, with the agreed amount, to exchange the deposit; in-app shows no reminder", async () => {
  mockApi(state());
  expect(texts(await render("owner", true, 42))).toContain("💵 Get the $42 deposit first, then share the Pickup PIN.");
  expect(texts(await render("borrower", true, 42))).toContain("💵 Give the owner the $42 deposit, then ask for the Pickup PIN.");
  expect(texts(await render("owner", true))).toContain("💵 Get the deposit first, then share the Pickup PIN.");
  expect(texts(await render("owner"))).not.toContain("deposit first");
  expect(texts(await render("borrower"))).not.toContain("Give the owner");
});

test("not open yet: the borrower sees \"Handoff opens Dec 7.\" in place of the code entry, and no check-the-item line", async () => {
  mockApi(state({ handoffNotYetOpen: true, handoffOpensAt: "2026-12-07T08:00:00.000Z", handoffNotOpenMessage: "Handoff opens Dec 7." }));
  const tree = await render("borrower");
  expect(tree.root.findAllByProps({ testID: "handoff-not-open" }).length).toBeGreaterThan(0);
  expect(texts(tree)).toContain("Handoff opens Dec 7.");
  expect(tree.root.findAllByProps({ keyboardType: "number-pad" })).toHaveLength(0);
  expect(tree.root.findAllByProps({ testID: "handoff-check-item-notice" })).toHaveLength(0);
  expect(texts(tree)).not.toContain("Only enter the Pickup PIN once you have the item.");
});

test("not open yet: the owner sees \"Handoff opens Dec 7.\" in place of the code", async () => {
  mockApi(
    state({ role: "owner", handoffNotYetOpen: true, handoffNotOpenMessage: "Handoff opens Dec 7." }),
    { pin: null, pinUsed: false, expired: false, handoffNotYetOpen: true, handoffOpensAt: "2026-12-07T08:00:00.000Z", message: "Handoff opens Dec 7." },
  );
  const tree = await render("owner");
  const out = texts(tree);
  expect(out).toContain("Handoff opens Dec 7.");
  expect(out).not.toContain("PICKUP PIN");
  expect(out).not.toContain("4821");
});

test("an unpaid deposit keeps its own message for the owner, not the handoff date", async () => {
  mockApi(state({ role: "owner" }), { pin: null, pinUsed: false, expired: false, waitingForDeposit: true, message: "Waiting for the borrower to place their deposit hold." });
  const out = texts(await render("owner"));
  expect(out).toContain("Waiting for the borrower to place their deposit hold.");
  expect(out).not.toContain("Handoff opens");
});

test("open: the code and the code entry show as before", async () => {
  mockApi(state({ handoffNotYetOpen: false, handoffOpensAt: "2026-12-07T08:00:00.000Z", handoffNotOpenMessage: null }));
  const tree = await render("borrower");
  expect(texts(tree)).not.toContain("Handoff opens");
  expect(tree.root.findAllByProps({ keyboardType: "number-pad" }).length).toBeGreaterThan(0);
});
