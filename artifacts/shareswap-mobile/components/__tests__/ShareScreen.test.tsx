// The mobile "list an item" form follows the web form: same sections, wording and order; "Have It" (gift) stands alone.
import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import ShareScreen from "../../app/(tabs)/share";

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
const mockLaunchPicker = jest.fn();
jest.mock("expo-image-picker", () => ({
  requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
  launchImageLibraryAsync: (...args: unknown[]) => mockLaunchPicker(...args),
  UIImagePickerPresentationStyle: { FULL_SCREEN: "fullScreen" },
}));
let mockParams: Record<string, string> = { prefill: "Drill" };
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: () => {},
}));
jest.mock("@expo/vector-icons", () => {
  const React = require("react");
  const { View } = require("react-native");
  return { Feather: (props: object) => React.createElement(View, props) };
});
jest.mock("lucide-react-native", () => ({ Sparkles: () => null, Image: () => null, Images: () => null, Upload: () => null }));
jest.mock("react-native-svg", () => ({ __esModule: true, default: "Svg", Path: "Path", Circle: "Circle", Rect: "Rect" }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0DCEA1", primaryForeground: "#000", foreground: "#111", mutedForeground: "#666", card: "#fff", muted: "#f5f5f5", border: "#ddd", background: "#fff", accent: "#eee" }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 1, defaultPostalCode: null, emailVerified: true } }) }));
jest.mock("@/lib/verificationCapabilities", () => ({ isLocked: () => false }));
jest.mock("@/components/HeartPeopleIcon", () => ({ HeartPeopleIcon: () => null }));
jest.mock("@/components/NotificationBell", () => ({ NotificationBell: () => null }));
const mockEnsureAiConsent = jest.fn(async (_feature: string) => false);
jest.mock("@/components/AiConsent", () => ({ useAiConsent: () => ({ ensureAiConsent: mockEnsureAiConsent }) }));
jest.mock("@/lib/api", () => ({ apiRequest: jest.fn(async () => ({ ok: true, json: async () => ({}) })) }));
// The server's numbers (GET /api/pricing-bands): the form keeps no tables of its own.
jest.mock("@/lib/pricing-bands", () => {
  const core = jest.requireActual("@/lib/pricing-bands-core");
  const { BANDS } = require("../../lib/testing/pricingBandsFixture");
  return { ...core, usePricingBands: () => BANDS };
});
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
  useQuery: () => ({ data: undefined }),
}));

import { apiRequest } from "@/lib/api";

const texts = (t: renderer.ReactTestRenderer) => t.root.findAll((n) => (n.type as any) === "Text").map((n) => [].concat(n.props.children).join(""));
it("renders the web-parity form and Have It clears the other modes", async () => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<ShareScreen />); });
  const t = texts(tree).join("|");
  for (const s of ["What are you sharing?", "Features and Details", "Original Price", "Condition", "Location", "Neighbours can", "Borrow It", "Rent It", "Swap It", "Have It", "Availability Period", "List Item"]) expect(t).toContain(s);
  const btn = (label: string) => tree.root.findAll((n) => typeof n.props.onPress === "function" && n.findAll((c) => (c.type as any) === "Text" && [].concat(c.props.children).join("") === label).length > 0)[0];
  await act(async () => { btn("Have It").props.onPress(); });
  expect(texts(tree).join("|")).not.toContain("Availability Period");
  await act(async () => { btn("Have It").props.onPress(); });
  expect(texts(tree).join("|")).toContain("Availability Period");
});

describe("AI for listings consent", () => {
  const btn = (tree: renderer.ReactTestRenderer, label: string) =>
    tree.root.findAll((n) => typeof n.props.onPress === "function" && n.findAll((c) => (c.type as any) === "Text" && [].concat(c.props.children).join("") === label).length > 0)[0];
  // An unselected option has the plain card background; a selected one has the active style.
  const selected = (tree: renderer.ReactTestRenderer, label: string) => {
    const style = ([] as any[]).concat(btn(tree, label).props.style).flat(3).filter(Boolean);
    return !style.some((s) => s && s.backgroundColor === "#fff");
  };
  const previewCalls = () => (apiRequest as jest.Mock).mock.calls.filter((c) => c[1] === "/api/valuation/preview");

  beforeEach(() => { mockEnsureAiConsent.mockClear(); (apiRequest as jest.Mock).mockClear(); });

  async function mount() {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<ShareScreen />); });
    return tree;
  }

  it("borrow and rent start unselected, so nothing is asked until the owner chooses one", async () => {
    const tree = await mount();
    expect(selected(tree, "Borrow It")).toBe(false);
    expect(selected(tree, "Rent It")).toBe(false);
    expect(mockEnsureAiConsent).not.toHaveBeenCalled();
  });

  it("choosing Borrow It or Rent It asks for the one ai_listings consent first; 'Not now' leaves it unselected", async () => {
    mockEnsureAiConsent.mockResolvedValue(false);
    const tree = await mount();
    await act(async () => { await btn(tree, "Borrow It").props.onPress(); });
    expect(mockEnsureAiConsent).toHaveBeenCalledWith("ai_listings");
    expect(selected(tree, "Borrow It")).toBe(false);
    await act(async () => { await btn(tree, "Rent It").props.onPress(); });
    expect(mockEnsureAiConsent).toHaveBeenLastCalledWith("ai_listings");
    expect(selected(tree, "Rent It")).toBe(false);
    expect(previewCalls()).toHaveLength(0);
  });

  it("agreeing selects the option", async () => {
    mockEnsureAiConsent.mockResolvedValue(true);
    const tree = await mount();
    await act(async () => { await btn(tree, "Rent It").props.onPress(); });
    expect(selected(tree, "Rent It")).toBe(true);
  });

  it("swap and gift never ask for consent and never call the AI valuation", async () => {
    mockEnsureAiConsent.mockResolvedValue(false);
    const tree = await mount();
    await act(async () => { await btn(tree, "Swap It").props.onPress(); });
    expect(selected(tree, "Swap It")).toBe(true);
    await act(async () => { await btn(tree, "Have It").props.onPress(); });
    expect(mockEnsureAiConsent).not.toHaveBeenCalled();
    expect(previewCalls()).toHaveLength(0);
  });

  it("the form has no Item value section, value input or estimate links, and the top price range is $500+", async () => {
    const tree = await mount();
    const t = texts(tree).join("|");
    for (const gone of ["Item value", "Change value", "Get an AI estimate", "Re-estimate", "Valued by AI", "$500–$2,000"]) expect(t).not.toContain(gone);
    expect(t).toContain("$500+");
  });
});


describe("Import a Listing card", () => {
  const press = (tree: renderer.ReactTestRenderer, id: string) => tree.root.findByProps({ testID: id });
  const asset = (name: string, mimeType: string) => ({ uri: `file:///${name}`, assetId: name, mimeType, fileName: name, width: 10, height: 10 });

  async function openImport() {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<ShareScreen />); });
    const option = tree.root.findAll((n) => typeof n.props.onPress === "function" && n.findAll((c) => (c.type as any) === "Text" && [].concat(c.props.children).join("") === "Import a listing").length > 0)[0];
    await act(async () => { option.props.onPress(); });
    return tree;
  }
  beforeEach(() => { mockLaunchPicker.mockReset(); mockParams = {}; });
  afterEach(() => { mockParams = { prefill: "Drill" }; });

  it("shows the title, the three steps and the tap-to-upload box", async () => {
    const tree = await openImport();
    const t = texts(tree).join("|");
    for (const s of ["Import a Listing", "1. Screenshot your listing", "2. Upload up to 5 screenshots", "3. Generate your listing", "Tap to upload screenshots", "JPG, PNG or WEBP · Up to 5", "Scan listing"]) expect(t).toContain(s);
    expect(press(tree, "import-dropzone").props.accessibilityRole).toBe("button");
  });

  it("has a back arrow, not an X, that returns to the choice menu", async () => {
    const tree = await openImport();
    expect(tree.root.findAllByProps({ name: "x" })).toHaveLength(0);
    const back = press(tree, "import-back");
    expect(back.props.accessibilityLabel).toBe("Back");
    expect(tree.root.findAllByProps({ name: "chevron-left" }).length).toBeGreaterThan(0);
    await act(async () => { back.props.onPress(); });
    expect(texts(tree).join("|")).not.toContain("1. Screenshot your listing");
    expect(texts(tree).join("|")).toContain("Import a listing");
  });

  it("keeps Scan listing disabled until a screenshot is added, and keeps only JPG, PNG and WEBP", async () => {
    mockLaunchPicker.mockResolvedValue({ canceled: false, assets: [asset("a.png", "image/png"), asset("b.gif", "image/gif"), asset("c.jpg", "image/jpeg")] });
    const tree = await openImport();
    expect(press(tree, "import-scan").props.disabled).toBe(true);
    await act(async () => { await press(tree, "import-dropzone").props.onPress(); });
    expect(texts(tree).join("|")).toContain("2 of 5 added");
    expect(texts(tree).join("|")).toContain("Only JPG, PNG or WEBP images were added.");
    expect(press(tree, "import-scan").props.disabled).toBe(false);
    // The photo library only, limited to the room that is left; never the camera.
    expect(mockLaunchPicker.mock.calls[0][0]).toMatchObject({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 5 });
  });

  it("removing a thumbnail updates the count, and a sixth photo is refused", async () => {
    mockLaunchPicker.mockResolvedValue({ canceled: false, assets: Array.from({ length: 5 }, (_, i) => asset(`s${i}.png`, "image/png")) });
    const tree = await openImport();
    await act(async () => { await press(tree, "import-dropzone").props.onPress(); });
    expect(texts(tree).join("|")).toContain("5 of 5 added");
    await act(async () => { await press(tree, "import-dropzone").props.onPress(); });
    expect(texts(tree).join("|")).toContain("You can add up to 5 screenshots.");
    expect(mockLaunchPicker).toHaveBeenCalledTimes(1);
    const remove = tree.root.findAll((n) => n.props.accessibilityLabel === "Remove screenshot 1")[0];
    await act(async () => { remove.props.onPress(); });
    expect(texts(tree).join("|")).toContain("4 of 5 added");
  });
});

describe("List an Item header", () => {
  async function mountForm() {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<ShareScreen />); });
    return tree;
  }
  beforeEach(() => { mockRouter.back.mockClear(); mockRouter.replace.mockClear(); mockRouter.canGoBack.mockReturnValue(true); });

  it("is titled List an Item (not Share an Item), on a white header with a back arrow", async () => {
    const tree = await mountForm();
    const t = texts(tree).join("|");
    expect(t).toContain("List an Item");
    expect(t).not.toContain("Share an Item");
    expect(tree.root.findByProps({ testID: "list-back" }).props.accessibilityLabel).toBe("Back");
    const header = tree.root.findAll((n) => Array.isArray(n.props.style) && n.props.style.flat(3).some((x: any) => x && x.paddingBottom === 14 && x.paddingHorizontal === 16))[0];
    const style = ([] as any[]).concat(header.props.style).flat(3).filter(Boolean);
    expect(style.some((x) => x.backgroundColor === "#fff")).toBe(true);
    expect(style.some((x) => x.backgroundColor === "#0DCEA1")).toBe(false);
  });

  it("the back arrow goes back to the Share tab's own screen, not to another screen", async () => {
    const tree = await mountForm();
    expect(texts(tree).join("|")).toContain("List an Item");
    await act(async () => { tree.root.findByProps({ testID: "list-back" }).props.onPress(); });
    expect(texts(tree).join("|")).toContain("How would you like to share?");
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});
