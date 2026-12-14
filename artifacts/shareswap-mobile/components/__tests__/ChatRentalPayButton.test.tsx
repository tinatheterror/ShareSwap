// An accepted rental shows its own pay button and never the borrow trust deposit's "Pay deposit" (which opens the borrow deposit sheet).
import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import ChatScreen from "../../app/chat/[id]";

// What the next render's /api/requests answers with: the pending request (id 42) and, optionally, other requests on the same item.
let mockRequests: Record<string, unknown>[] = [];

const base = {
  requestType: "BORROW", requesterId: 2, startDate: "2026-12-01", endDate: "2026-12-08", depositMethod: "in_app",
  deliveryMethod: "in_person", negotiationStatus: null, counterProposedBy: null, counterStartDate: null, counterEndDate: null,
  counterDepositMethod: null, counterRound: 0, swapOfferedItemIds: null, counterSwapOwnerItemIds: null, counterSwapRequesterItemIds: null,
  counterNote: null, trustDepositAmount: 25, trustDepositBaseAmount: 25, trustDiscountPercentage: 0, shareCoinAmount: 1, depositStatus: null,
  handoffConfirmedAt: null, actualHandoffAt: null, returnDelayNotifiedAt: null, returnDelayFollowUpNotifiedAt: null,
  depositAuthorizationExpiresAt: null, ownerConfirmedHandoff: false, borrowerConfirmedHandoff: false,
  item: { id: 9, name: "Tent", photos: [], ownerId: 1, replacementValue: 200 },
};
const pending = (extra: Record<string, unknown> = {}) => ({ ...base, id: 42, status: "PENDING", ...extra });

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "1", requestId: "42" }),
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
  useFocusEffect: () => {},
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 2, shareCoins: 10 } }) }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0DCEA1", foreground: "#111", mutedForeground: "#666", card: "#fff", muted: "#f5f5f5", border: "#ddd", background: "#fff" }),
}));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn(), apiPost: jest.fn(), apiPatch: jest.fn(), photoUrl: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    const key = queryKey[0];
    if (key === "/api/inbox") return { data: [{ requestId: 42, partnerId: 1, itemId: 9, itemName: "Tent", itemPhoto: null, requestStatus: "PENDING" }], isLoading: false };
    if (key === "/api/requests") return { data: mockRequests, isLoading: false };
    if (key === "/api/requests/42/lifecycle") return { data: undefined, isLoading: false, error: null };
    if (key === "/api/users/1/public-profile") return { data: { id: 1, username: "owner", displayName: "Owner", profilePhoto: null, isVerified: true, trustScore: 5, lastActiveAt: null, reviewCount: 0, averageRating: null, responseTime: null } };
    if (key === "/api/messages/1") return { data: [], isLoading: false };
    return { data: undefined, isLoading: false, error: null };
  },
}));
jest.mock("@/components/ReturnConfirmationSheet", () => ({ ReturnConfirmationSheet: () => null }));
jest.mock("@/components/InsufficientShareCoinsModal", () => ({ InsufficientShareCoinsModal: () => null }));
const mockSheetProps: Record<string, any>[] = [];
jest.mock("@/components/PayDepositSheet", () => ({ PayDepositSheet: (props: Record<string, any>) => { mockSheetProps.push(props); return null; } }));
jest.mock("@/components/PayRentalSheet", () => ({ PayRentalSheet: () => null }));
jest.mock("@/components/HandoffSheet", () => ({ HandoffSheet: () => null }));
jest.mock("@/components/PostReturnReviewSheet", () => ({ PostReturnReviewSheet: () => null }));
jest.mock("@/components/CounterProposalSheet", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/ExtensionSheet", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/ClaimSheet", () => ({ ClaimSheet: () => null }));
jest.mock("react-native-keyboard-controller", () => {
  const { View } = require("react-native");
  return { KeyboardAvoidingView: View };
});
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@expo/vector-icons", () => {
  const React = require("react");
  const { View } = require("react-native");
  return { Feather: (props: object) => React.createElement(View, props), MaterialCommunityIcons: (props: object) => React.createElement(View, props) };
});
jest.mock("lucide-react-native", () => {
  const React = require("react");
  const { View } = require("react-native");
  return new Proxy({}, { get: () => (props: object) => React.createElement(View, props) });
});
jest.mock("expo-haptics", () => ({ notificationAsync: jest.fn(), NotificationFeedbackType: { Success: "success", Error: "error" } }));



const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll((n) => (n.type as unknown) === "Text").map((n) => n.children.filter((c) => typeof c === "string").join(""));
const mount = () => { let tree!: renderer.ReactTestRenderer; act(() => { tree = renderer.create(<ChatScreen />); }); return tree; };
const hasButton = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findAll((n) => n.props.testID === testID).length > 0;

describe("the pay buttons on an accepted request, seen by the renter or borrower", () => {
  it("a rental shows Pay & confirm rental, and no Pay deposit", () => {
    mockRequests = [{ ...base, id: 42, status: "ACCEPTED", requestType: "RENT" }];
    const tree = mount();
    expect(texts(tree)).toContain("Pay & confirm rental");
    expect(texts(tree)).not.toContain("Pay & Confirm Booking");
    expect(texts(tree).some((text) => /pay deposit/i.test(text))).toBe(false);
    expect(hasButton(tree, "button-pay-deposit")).toBe(false);
    act(() => tree.unmount());
  });

  it("a borrow still shows Pay deposit, and not the rental button", () => {
    mockRequests = [{ ...base, id: 42, status: "ACCEPTED", requestType: "BORROW" }];
    const tree = mount();
    expect(hasButton(tree, "button-pay-deposit")).toBe(true);
    expect(texts(tree)).not.toContain("Pay & confirm rental");
    act(() => tree.unmount());
  });
});
