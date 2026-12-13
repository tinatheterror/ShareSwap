// The chat screen hands the deposit sheet what it needs to quote the deposit and choose hold vs charge: the item's replacement value and the
// request's own (accepted) dates. Dropping the replacement value once made every borrower see a $0 deposit.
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
const other = (status: string, id = 43) => ({ ...base, id, status, requesterId: 3 });

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "2", requestId: "42" }),
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
  useFocusEffect: () => {},
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 1, shareCoins: 10 } }) }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0DCEA1", foreground: "#111", mutedForeground: "#666", card: "#fff", muted: "#f5f5f5", border: "#ddd", background: "#fff" }),
}));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn(), apiPost: jest.fn(), apiPatch: jest.fn(), photoUrl: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    const key = queryKey[0];
    if (key === "/api/inbox") return { data: [{ requestId: 42, partnerId: 2, itemId: 9, itemName: "Tent", itemPhoto: null, requestStatus: "PENDING" }], isLoading: false };
    if (key === "/api/requests") return { data: mockRequests, isLoading: false };
    if (key === "/api/requests/42/lifecycle") return { data: undefined, isLoading: false, error: null };
    if (key === "/api/users/2/public-profile") return { data: { id: 2, username: "borrower", displayName: "Borrower", profilePhoto: null, isVerified: true, trustScore: 5, lastActiveAt: null, reviewCount: 0, averageRating: null, responseTime: null } };
    if (key === "/api/messages/2") return { data: [], isLoading: false };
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


function mount() {
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  return tree;
}
const lastSheet = () => mockSheetProps[mockSheetProps.length - 1];

beforeEach(() => { mockSheetProps.length = 0; });

describe("what the chat screen gives the borrow deposit sheet", () => {
  it("renders the ice plant pending request as Dec 3–4, not Dec 2–4", () => {
    mockRequests = [{
      ...pending(),
      startDate: "2026-12-03T00:00:00.000Z",
      endDate: "2026-12-04T00:00:00.000Z",
      item: { ...base.item, name: "Ice plant" },
    }];
    const tree = mount();
    try {
      const textContent = (node: renderer.ReactTestRendererJSON | renderer.ReactTestRendererJSON[] | string | null): string =>
        typeof node === "string" ? node
          : Array.isArray(node) ? node.map(textContent).join("")
          : node ? (node.children ?? []).map(textContent).join("") : "";
      const rendered = textContent(tree.toJSON());
      expect(rendered).toContain("Dec 3–4");
      expect(rendered).not.toContain("Dec 2–4");
    } finally {
      act(() => tree.unmount());
    }
  });

  it("passes the item's replacement value, so the deposit is not $0", () => {
    mockRequests = [{ ...base, id: 42, status: "ACCEPTED" }];
    const tree = mount();
    expect(lastSheet().item.replacementValue).toBe(200);
    act(() => tree.unmount());
  });

  it("passes the request's own dates: after a counter was accepted these are the countered dates (Dec 3-8)", () => {
    mockRequests = [{ ...base, id: 42, status: "ACCEPTED", startDate: "2026-12-03", endDate: "2026-12-08", counterStartDate: null, counterEndDate: null }];
    const tree = mount();
    expect(lastSheet().startDate).toBe("2026-12-03");
    expect(lastSheet().endDate).toBe("2026-12-08");
    act(() => tree.unmount());
  });
});
