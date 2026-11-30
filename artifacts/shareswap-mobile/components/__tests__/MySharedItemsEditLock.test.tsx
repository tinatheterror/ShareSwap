import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { useQuery } from "@tanstack/react-query";
import MySharedItemsScreen from "@/app/my-shared-items";

// The server says an item cannot be edited while a request on it is accepted and not finished (editLocked). My Shared Items then offers no
// edit pencil for it, just as it offers no trash can.

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }), useFocusEffect: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({
  useQuery: jest.fn(),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useMutation: () => ({ mutate: jest.fn(), mutateAsync: jest.fn(), isPending: false }),
}));
jest.mock("@/components/NotificationBell", () => ({ NotificationBell: () => null }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0DCEA1", primaryForeground: "#002319", foreground: "#0c0a09", mutedForeground: "#78716c", card: "#fff", muted: "#f5f5f4", border: "#e7e5e4", accent: "#f5f5f4", background: "#F3F4F6", success: "#16a34a", destructive: "#dc2626", radius: 14 }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 1 } }) }));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn(), apiRequest: jest.fn(), photoUrl: (p: string) => p, BASE_URL: "https://app.example" }));
jest.mock("@/lib/pricing-bands", () => ({ usePricingBands: () => null, shareCoinsForTier: () => null }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("lucide-react-native", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Coins: (props: object) => mockReact.createElement(View, props) };
});
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});

const item = (id: number, over: Record<string, unknown> = {}) => ({
  id, name: `Item ${id}`, photos: [], isAvailable: true, isLendable: true, isRentable: false, isSwappable: false, isGift: false, tier: 1, ...over,
});

function mount(items: unknown[]) {
  (useQuery as jest.Mock).mockReturnValue({ data: items, isLoading: false });
  let r!: renderer.ReactTestRenderer;
  act(() => { r = renderer.create(<MySharedItemsScreen />); });
  return r;
}
const has = (r: renderer.ReactTestRenderer, id: string) => r.root.findAll((n) => n.props.testID === id).length > 0;

test("an item the server reports as edit-locked has no edit pencil; the others do", () => {
  const r = mount([item(1), item(2, { editLocked: true }), item(3, { editLocked: false })]);
  expect(has(r, "edit-item-1")).toBe(true);
  expect(has(r, "edit-item-2")).toBe(false);
  expect(has(r, "edit-item-3")).toBe(true);
});

test("a gifted item has no edit pencil either", () => {
  const r = mount([item(4, { isGifted: true, isAvailable: false })]);
  expect(has(r, "edit-item-4")).toBe(false);
});
