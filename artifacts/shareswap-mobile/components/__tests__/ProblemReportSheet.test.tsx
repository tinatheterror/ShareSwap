import React from "react";
import { act } from "react";
import { Text } from "react-native";
import renderer from "react-test-renderer";
import { ProblemReportSheet } from "../ProblemReportSheet";
import { HandoffSheet } from "../HandoffSheet";
import { apiGet, apiPost } from "@/lib/api";

// "Report a problem" opens a form, then a confirmation; nothing is created until "Submit report". Gifts have no report button.

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-haptics", () => ({ notificationAsync: jest.fn(), NotificationFeedbackType: { Success: "s", Warning: "w" } }));
jest.mock("expo-image-picker", () => ({}));
jest.mock("@expo/vector-icons", () => {
  const React = require("react");
  const { View } = require("react-native");
  return { Feather: (props: object) => React.createElement(View, props) };
});
jest.mock("@/hooks/useRequestChangeHaptics", () => ({ markOwnConfirm: jest.fn() }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0DCEA1", foreground: "#111", mutedForeground: "#666", card: "#fff", muted: "#f5f5f5", border: "#ddd", background: "#fff" }),
}));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn(), apiPost: jest.fn(), apiRequest: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
}));

const REASONS = [
  { key: "no_show", label: "Other person didn't show up", photosHelp: false },
  { key: "damaged", label: "Item damaged", photosHelp: true },
];

async function open(over: Record<string, unknown> = {}) {
  const props = { visible: true, onClose: jest.fn(), onSubmitted: jest.fn(), requestId: 7, reasons: REASONS, noun: "rental", ...over };
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<ProblemReportSheet {...(props as any)} />); });
  return { tree, props };
}

const pressables = (tree: renderer.ReactTestRenderer) => tree.root.findAll((n) => typeof n.props.onPress === "function");
const byTestId = (tree: renderer.ReactTestRenderer, id: string) => pressables(tree).filter((n) => n.props.testID === id)[0];
const radios = (tree: renderer.ReactTestRenderer) => pressables(tree).filter((n) => n.props.accessibilityRole === "radio");
const press = async (node: renderer.ReactTestInstance) => { await act(async () => { node.props.onPress(); }); };
const pressableWithText = (tree: renderer.ReactTestRenderer, text: string) =>
  pressables(tree).filter((n) => n.findAllByType(Text).some((t) => [t.props.children].flat().includes(text)))[0];
const textOf = (tree: renderer.ReactTestRenderer) => JSON.stringify(tree.toJSON());

async function fillIn(tree: renderer.ReactTestRenderer) {
  const reason = radios(tree)[1];
  await press(reason);
  const input = tree.root.findAll((n) => n.props.placeholder === "Tell us what happened")[0];
  await act(async () => { input.props.onChangeText("The handle was broken off."); });
}

beforeEach(() => jest.clearAllMocks());

test("Continue is disabled until a reason and 10+ characters of details are in", async () => {
  const { tree } = await open();
  expect(byTestId(tree, "continue-report").props.disabled).toBe(true);
  await fillIn(tree);
  expect(byTestId(tree, "continue-report").props.disabled).toBe(false);
});

test("the photo hint shows only for a reason that benefits from photos", async () => {
  const { tree } = await open();
  expect(textOf(tree)).not.toContain("Photos help us resolve this faster.");
  await press(radios(tree)[1]);
  expect(textOf(tree)).toContain("Photos help us resolve this faster.");
});

test("the confirmation names what it pauses, Go back keeps the inputs, and nothing is sent until Submit report", async () => {
  const { tree } = await open();
  await fillIn(tree);
  await press(byTestId(tree, "continue-report"));
  expect(textOf(tree)).toContain("Submit report?");
  expect(textOf(tree)).toContain("This will pause this rental until both sides are reviewed.");
  expect(apiPost).not.toHaveBeenCalled();
  const back = pressableWithText(tree, "Go back");
  await press(back);
  const input = tree.root.findAll((n) => n.props.placeholder === "Tell us what happened")[0];
  expect(input.props.value).toBe("The handle was broken off.");
  expect(apiPost).not.toHaveBeenCalled();
});

test("Submit report posts { reason, details, photoIds } once and reports success", async () => {
  (apiPost as jest.Mock).mockResolvedValue({ success: true });
  const { tree, props } = await open();
  await fillIn(tree);
  await press(byTestId(tree, "continue-report"));
  await press(byTestId(tree, "submit-report"));
  await press(byTestId(tree, "submit-report"));
  expect(apiPost).toHaveBeenCalledTimes(1);
  expect(apiPost).toHaveBeenCalledWith("/api/requests/7/problem-report", { reason: "damaged", details: "The handle was broken off.", photoIds: [] });
  expect(props.onSubmitted).toHaveBeenCalledWith({ joined: false });
});

test("an error keeps the form and shows the message", async () => {
  (apiPost as jest.Mock).mockRejectedValue(new Error("Something went wrong."));
  const { tree, props } = await open();
  await fillIn(tree);
  await press(byTestId(tree, "continue-report"));
  await press(byTestId(tree, "submit-report"));
  expect(textOf(tree)).toContain("Something went wrong.");
  expect(tree.root.findAll((n) => n.props.placeholder === "Tell us what happened")[0].props.value).toBe("The handle was broken off.");
  expect(props.onSubmitted).not.toHaveBeenCalled();
});

describe("HandoffSheet", () => {
  async function handoff(requestType: string, onReportProblem = jest.fn()) {
    (apiGet as jest.Mock).mockImplementation((path: string) => Promise.resolve(path.endsWith("/handoff-code-state")
      ? { hideManualConfirm: true, reportProblem: true, oneCode: true, autoConfirm: false, otherName: "Olive", locked: false, lockedUntil: null, minutesRemaining: 0 }
      : { pin: "4821", pinUsed: false, expired: false }));
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<HandoffSheet visible onClose={jest.fn()} onSuccess={jest.fn()} requestId={7} userRole="borrower" itemName="Tent" requestType={requestType} onReportProblem={onReportProblem} />);
    });
    return { tree, onReportProblem };
  }

  test("a tap on Report a problem hands over to the report form and creates nothing", async () => {
    const { tree, onReportProblem } = await handoff("SWAP");
    const link = pressableWithText(tree, "Report a problem");
    await press(link);
    expect(onReportProblem).toHaveBeenCalledTimes(1);
    expect(apiPost).not.toHaveBeenCalled();
  });

  test("a gift has no Report a problem link", async () => {
    const { tree } = await handoff("GIFT");
    expect(textOf(tree)).not.toContain("Report a problem");
    expect(textOf(tree)).not.toContain("not received");
  });
});
