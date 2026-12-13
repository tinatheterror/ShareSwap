// One accepted request at a time: while another request on the item is accepted, the owner's Accept is disabled with a message.
import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import ChatScreen from "../../app/chat/[id]";
import { acceptBlockedByAcceptedRequest } from "@/lib/requestDates";

// What the next render's /api/requests answers with: the pending request (id 42) and, optionally, other requests on the same item.
let mockRequests: Record<string, unknown>[] = [];

const base = {
  requestType: "BORROW", requesterId: 2, startDate: "2026-12-01", endDate: "2026-12-08", depositMethod: "in_app",
  deliveryMethod: "in_person", negotiationStatus: null, counterProposedBy: null, counterStartDate: null, counterEndDate: null,
  counterDepositMethod: null, counterRound: 0, swapOfferedItemIds: null, counterSwapOwnerItemIds: null, counterSwapRequesterItemIds: null,
  counterNote: null, trustDepositAmount: 25, trustDepositBaseAmount: 25, trustDiscountPercentage: 0, shareCoinAmount: 1, depositStatus: null,
  handoffConfirmedAt: null, actualHandoffAt: null, returnDelayNotifiedAt: null, returnDelayFollowUpNotifiedAt: null,
  depositAuthorizationExpiresAt: null, ownerConfirmedHandoff: false, borrowerConfirmedHandoff: false,
  item: { id: 9, name: "Tent", photos: [], ownerId: 1 },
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
jest.mock("@/components/PayDepositSheet", () => ({ PayDepositSheet: () => null }));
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

const MESSAGE = "You already have an accepted request for this item.";
const texts = (t: renderer.ReactTestRenderer) => t.root.findAll((n) => (n.type as any) === "Text").map((n) => [].concat(n.props.children).join(""));

function mount() {
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  return tree;
}

describe("the owner's Accept when the item already has an accepted request", () => {
  it("is disabled with the message when the server says acceptBlocked", () => {
    mockRequests = [pending({ acceptBlocked: true })];
    const tree = mount();
    const accept = tree.root.findByProps({ testID: "accept-request" });
    expect(accept.props.disabled).toBe(true);
    expect(texts(tree)).toContain(MESSAGE);
    // Counter and Decline stay available.
    expect(texts(tree)).toContain("Counter");
    expect(texts(tree)).toContain("Decline");
    act(() => tree.unmount());
  });

  it("is enabled, with no message, when acceptBlocked is false", () => {
    mockRequests = [pending({ acceptBlocked: false }), other("IN_PROGRESS")];
    const tree = mount();
    expect(tree.root.findByProps({ testID: "accept-request" }).props.disabled).toBe(false);
    expect(texts(tree)).not.toContain(MESSAGE);
    act(() => tree.unmount());
  });

  it("falls back to the loaded requests when the field is missing: blocked by another accepted request on the same item", () => {
    mockRequests = [pending(), other("ACCEPTED")];
    const tree = mount();
    expect(tree.root.findByProps({ testID: "accept-request" }).props.disabled).toBe(true);
    expect(texts(tree)).toContain(MESSAGE);
    act(() => tree.unmount());
  });

  it("is enabled when the other request on the item is only pending, or ended", () => {
    mockRequests = [pending(), other("PENDING", 43), other("COMPLETED", 44), other("CANCELLED", 45)];
    const tree = mount();
    expect(tree.root.findByProps({ testID: "accept-request" }).props.disabled).toBe(false);
    expect(texts(tree)).not.toContain(MESSAGE);
    act(() => tree.unmount());
  });

  it("is enabled when the accepted request is for a different item", () => {
    mockRequests = [pending(), { ...other("ACCEPTED"), item: { id: 77, name: "Drill", photos: [], ownerId: 1 } }];
    const tree = mount();
    expect(tree.root.findByProps({ testID: "accept-request" }).props.disabled).toBe(false);
    act(() => tree.unmount());
  });
});

describe("acceptBlockedByAcceptedRequest", () => {
  const item = { id: 9 };
  it("trusts the server's flag over the loaded requests, and only applies to a pending request", () => {
    expect(acceptBlockedByAcceptedRequest({ id: 1, status: "PENDING", acceptBlocked: false, item }, [{ id: 2, status: "ACCEPTED", item }])).toBe(false);
    expect(acceptBlockedByAcceptedRequest({ id: 1, status: "PENDING", acceptBlocked: true, item }, [])).toBe(true);
    expect(acceptBlockedByAcceptedRequest({ id: 1, status: "ACCEPTED", acceptBlocked: true, item }, [])).toBe(false);
  });
  it("counts every status from accepted until the request ends", () => {
    for (const status of ["ACCEPTED", "DEPOSIT_CONFIRMED", "IN_PROGRESS", "RETURN_REQUESTED", "OVERDUE", "DISPUTED"]) {
      expect(acceptBlockedByAcceptedRequest({ id: 1, status: "PENDING", item }, [{ id: 2, status, item }])).toBe(true);
    }
    for (const status of ["PENDING", "DECLINED", "CANCELLED", "COMPLETED", "RETURNED", "EXPIRED"]) {
      expect(acceptBlockedByAcceptedRequest({ id: 1, status: "PENDING", item }, [{ id: 2, status, item }])).toBe(false);
    }
  });
});
