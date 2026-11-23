// The mobile "list an item" form follows the web form: same sections, wording and order; "Have It" (gift) stands alone.
import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import ShareScreen from "../../app/(tabs)/share";

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-image-picker", () => ({}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn() }),
  useLocalSearchParams: () => ({ prefill: "Drill" }),
  useFocusEffect: () => {},
}));
jest.mock("@expo/vector-icons", () => {
  const React = require("react");
  const { View } = require("react-native");
  return { Feather: (props: object) => React.createElement(View, props) };
});
jest.mock("lucide-react-native", () => ({ Sparkles: () => null }));
jest.mock("react-native-svg", () => ({ __esModule: true, default: "Svg", Path: "Path", Circle: "Circle", Rect: "Rect" }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0DCEA1", primaryForeground: "#000", foreground: "#111", mutedForeground: "#666", card: "#fff", muted: "#f5f5f5", border: "#ddd", background: "#fff", accent: "#eee" }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 1, defaultPostalCode: null, emailVerified: true } }) }));
jest.mock("@/lib/verificationCapabilities", () => ({ isLocked: () => false }));
jest.mock("@/components/HeartPeopleIcon", () => ({ HeartPeopleIcon: () => null }));
jest.mock("@/components/NotificationBell", () => ({ NotificationBell: () => null }));
jest.mock("@/components/AiConsent", () => ({ useAiConsent: () => ({ ensureAiConsent: async () => false }) }));
jest.mock("@/lib/api", () => ({ apiRequest: jest.fn(async () => ({ ok: true, json: async () => ({}) })) }));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
  useQuery: () => ({ data: undefined }),
}));

const texts = (t: renderer.ReactTestRenderer) => t.root.findAll((n) => (n.type as any) === "Text").map((n) => [].concat(n.props.children).join(""));
it("renders the web-parity form and Have It clears the other modes", async () => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<ShareScreen />); });
  const t = texts(tree).join("|");
  for (const s of ["What are you sharing?", "Features and Details", "Original Price", "Condition", "Location", "Neighbours can", "Borrow It", "Rent It", "Swap It", "Have It", "Availability Period", "List Item"]) expect(t).toContain(s);
  const btn = (label: string) => tree.root.findAll((n) => typeof n.props.onPress === "function" && n.findAll((c) => (c.type as any) === "Text" && [].concat(c.props.children).join("") === label).length > 0)[0];
  await act(async () => { btn("Rent It").props.onPress(); });
  await act(async () => { btn("Have It").props.onPress(); });
  expect(texts(tree).join("|")).not.toContain("Availability Period");
  await act(async () => { btn("Have It").props.onPress(); });
  expect(texts(tree).join("|")).toContain("Availability Period");
});
