import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { Linking } from "react-native";
import { ReturnConfirmationSheet } from "../ReturnConfirmationSheet";
import { OwnerReturnPinCard } from "../OwnerReturnPinCard";
import { apiGet, apiPost } from "@/lib/api";
import { returnPinSupportMailto } from "@/lib/returnPin";

jest.setTimeout(30000);

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ refetchUser: jest.fn() }) }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ card: "#fff", foreground: "#111", mutedForeground: "#666", muted: "#f5f5f5", border: "#ddd", background: "#fff" }),
}));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn(), apiPost: jest.fn(), apiRequest: jest.fn() }));
jest.mock("@tanstack/react-query", () => {
  const React = require("react");
  return {
    useQuery: (options: { enabled: boolean; queryFn: () => Promise<unknown> }) => {
      const [data, setData] = React.useState<unknown>(undefined);
      React.useEffect(() => {
        if (options.enabled) void options.queryFn().then(setData, () => undefined);
      }, [options.enabled]);
      return { data, isPending: data === undefined };
    },
    useMutation: () => ({ mutate: jest.fn(), isPending: false }),
    useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  };
});
jest.mock("@expo/vector-icons", () => {
  const React = require("react");
  const { View } = require("react-native");
  return { Feather: (props: object) => React.createElement(View, props) };
});
jest.mock("expo-haptics", () => ({ notificationAsync: jest.fn(), NotificationFeedbackType: { Success: "success" } }));
jest.mock("expo-image-picker", () => ({}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));

const base = {
  usesReturnPin: true, entered: false, inPerson: false, reportBy: null, reportByText: null,
  locked: false, lockedUntil: null, minutesRemaining: 0, supportLocked: false, supportEmail: "support@shareswap.app",
};

const trees: renderer.ReactTestRenderer[] = [];
afterEach(() => { trees.splice(0).forEach((t) => act(() => t.unmount())); jest.clearAllMocks(); });

async function mount(node: React.ReactElement) {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(node); });
  await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
  trees.push(tree);
  return tree;
}
const texts = (t: renderer.ReactTestRenderer) =>
  t.root.findAll((n) => (n.type as unknown) === "Text").map((n) => [n.props.children].flat(3).join("")).join(" | ");
const sheet = (role: "owner" | "borrower", extra: object = {}) =>
  mount(<ReturnConfirmationSheet visible onClose={jest.fn()} onSuccess={jest.fn()} requestId={9} itemName="Tent" depositAmount={20} userRole={role} {...extra} />);
const byId = (t: renderer.ReactTestRenderer, id: string) => t.root.findAll((n) => n.props.testID === id);

describe("Return PIN on mobile", () => {
  it("owner card: PIN with both sentences in-app, one sentence in person, nothing without a PIN", async () => {
    (apiGet as jest.Mock).mockResolvedValueOnce({ ...base, pin: "4821" });
    let t = await mount(<OwnerReturnPinCard requestId={9} status="IN_PROGRESS" />);
    expect(texts(t)).toContain("4821");
    expect(texts(t)).toContain("Check your item before sharing this PIN. You'll have 48 hours to report damage.");
    (apiGet as jest.Mock).mockResolvedValueOnce({ ...base, inPerson: true, pin: "4821" });
    t = await mount(<OwnerReturnPinCard requestId={9} status="IN_PROGRESS" />);
    expect(texts(t)).toContain("Check your item before sharing this PIN.");
    expect(texts(t)).not.toContain("48 hours");
    (apiGet as jest.Mock).mockResolvedValueOnce({ ...base });
    t = await mount(<OwnerReturnPinCard requestId={9} status="IN_PROGRESS" />);
    expect(byId(t, "owner-return-pin-card")).toHaveLength(0);
  });

  it("borrower: asks for the PIN, links to support with the request number, never shows a PIN", async () => {
    (apiGet as jest.Mock).mockResolvedValueOnce({ ...base });
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined as never);
    const t = await sheet("borrower");
    expect(byId(t, "input-return-pin").length).toBeGreaterThan(0);
    expect(texts(t)).toContain("Don't hand over the item until you get the PIN. You need it to get your deposit back.");
    await act(async () => { byId(t, "link-cant-get-return-pin")[0].props.onPress(); });
    expect(open).toHaveBeenCalledWith(returnPinSupportMailto(9, "support@shareswap.app"));
    expect(decodeURIComponent(open.mock.calls[0][0])).toContain("Request number: 9");
  });

  it("borrower: without a Return PIN the old Return Item flow stays", async () => {
    (apiGet as jest.Mock).mockResolvedValueOnce({ ...base, usesReturnPin: false });
    const t = await sheet("borrower");
    expect(byId(t, "input-return-pin")).toHaveLength(0);
    expect(byId(t, "submit-borrower-return").length).toBeGreaterThan(0);
  });

  it("borrower: wrong PIN shows the tries left; the support lock replaces the input", async () => {
    (apiGet as jest.Mock).mockResolvedValueOnce({ ...base });
    (apiPost as jest.Mock).mockRejectedValueOnce(Object.assign(new Error("x"), { status: 400, incorrect: true, attemptsRemaining: 2 }));
    let t = await sheet("borrower");
    await act(async () => { byId(t, "input-return-pin")[0].props.onChangeText("1111"); });
    await act(async () => { byId(t, "submit-return-pin")[0].props.onPress(); });
    await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
    expect(texts(t)).toContain("2 tries left");
    (apiGet as jest.Mock).mockResolvedValueOnce({ ...base, supportLocked: true });
    t = await sheet("borrower");
    expect(byId(t, "return-pin-support-locked").length).toBeGreaterThan(0);
  });

  it("borrower: a server failure says something went wrong and keeps the form to try again", async () => {
    const shielded = "Something went wrong on our side. Please try again in a moment.";
    (apiGet as jest.Mock).mockResolvedValueOnce({ ...base });
    (apiPost as jest.Mock).mockRejectedValueOnce(Object.assign(new Error(`${shielded} (Reference: SS-0000ABCD)`), { status: 500, error: shielded }));
    const onSuccess = jest.fn();
    const t = await sheet("borrower", { onSuccess });
    await act(async () => { byId(t, "input-return-pin")[0].props.onChangeText("4821"); });
    await act(async () => { byId(t, "submit-return-pin")[0].props.onPress(); });
    await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
    expect(texts(t)).toContain(shielded);
    expect(byId(t, "input-return-pin")[0].props.value).toBe("4821");
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("borrower: the right PIN marks the item returned", async () => {
    (apiGet as jest.Mock).mockResolvedValueOnce({ ...base });
    (apiPost as jest.Mock).mockResolvedValueOnce({ success: true, inPerson: false, reportBy: "x" });
    const onSuccess = jest.fn();
    const t = await sheet("borrower", { onSuccess });
    await act(async () => { byId(t, "input-return-pin")[0].props.onChangeText("4821"); });
    await act(async () => { byId(t, "submit-return-pin")[0].props.onPress(); });
    await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
    expect(apiPost).toHaveBeenCalledWith("/api/requests/9/return-pin/verify", { pin: "4821" });
    expect(onSuccess).toHaveBeenCalled();
  });

  it("owner form: report-by line and refund button in-app; Confirm and the deposit line in person; unchanged without a PIN", async () => {
    (apiGet as jest.Mock).mockResolvedValueOnce({ ...base, entered: true, reportByText: "Thu, Jan 2, 3:00 PM PST" });
    let t = await sheet("owner");
    expect(texts(t)).toContain("Report damage by Thu, Jan 2, 3:00 PM PST");
    expect(texts(t)).toContain("Confirm & refund deposit");
    expect(texts(t)).not.toContain("Confirm Return");
    (apiGet as jest.Mock).mockResolvedValueOnce({ ...base, entered: true, inPerson: true });
    t = await sheet("owner");
    expect(texts(t)).toContain("If you haven't already, give the deposit back.");
    expect(texts(t)).not.toContain("Confirm & refund deposit");
    (apiGet as jest.Mock).mockResolvedValueOnce({ ...base, usesReturnPin: false });
    t = await sheet("owner");
    expect(texts(t)).toContain("Confirm Return");
  });
});
