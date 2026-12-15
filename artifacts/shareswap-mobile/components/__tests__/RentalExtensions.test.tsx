import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import ChatScreen from "../../app/chat/[id]";
import { apiGet } from "@/lib/api";

const mockReturnSheet = jest.fn((_props: object) => null);
const mockMutate = jest.fn();
let mockUserId = 1;
let mockStage = "ACTIVE";
let mockType = "RENT";
let mockEnd = "2099-01-01";
let mockExtension: Record<string, unknown> | null = null;
let mockActive: Record<string, unknown>[] = [];
let mockExtraMessages: Record<string, unknown>[] = [];
const mockQueryEnabled: Record<string, unknown> = {};
let mockRequestsUnavailable = false;
let mockRequestQueryFn: (() => unknown) | undefined;

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "2", requestId: "42" }),
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
  useFocusEffect: () => {},
}));

jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: mockUserId, shareCoins: 10 } }),
}));

jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({
    primary: "#0DCEA1", foreground: "#111", mutedForeground: "#666",
    card: "#fff", muted: "#f5f5f5", border: "#ddd", background: "#fff",
  }),
}));

jest.mock("@/lib/api", () => ({
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  apiPatch: jest.fn(),
  photoUrl: jest.fn(),
}));

jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useMutation: () => ({ mutate: mockMutate, isPending: false }),
  useQuery: ({ queryKey, queryFn, enabled }: { queryKey: unknown[]; queryFn?: () => unknown; enabled?: boolean }) => {
    const key = queryKey[0];
    mockQueryEnabled[String(key)] = enabled;
    if (key === "/api/requests/42/extension") return { data: mockExtension, isLoading: false };
    if (key === "/api/extensions/active") return { data: mockActive, isLoading: false };
    if (key === "/api/requests") mockRequestQueryFn = queryFn;
    if (key === "/api/requests" && mockRequestsUnavailable) {
      return { data: undefined, isLoading: false, error: new Error("Request feed unavailable"), refetch: jest.fn() };
    }
    if (key === "/api/inbox") return { data: [{
      requestId: 42, partnerId: 2, itemId: 9, itemName: "Tent", itemPhoto: null,
      requestStatus: "IN_PROGRESS",
    }], isLoading: false };
    if (key === "/api/requests") return { data: [{
      id: 42, requestType: mockType, status: "IN_PROGRESS", requesterId: 2,
      startDate: "2026-08-01", endDate: mockEnd, depositMethod: "in_app",
      deliveryMethod: "in_person", negotiationStatus: "terms_accepted",
      counterProposedBy: null, counterStartDate: null, counterEndDate: null,
      counterDepositMethod: null, counterRound: 0, swapOfferedItemIds: null,
      counterSwapOwnerItemIds: null, counterSwapRequesterItemIds: null,
      counterNote: null, trustDepositAmount: 25, trustDepositBaseAmount: 25,
      trustDiscountPercentage: 0, shareCoinAmount: 1, depositStatus: "held",
      handoffConfirmedAt: "2026-08-01", actualHandoffAt: "2026-08-01",
      returnDelayNotifiedAt: null, returnDelayFollowUpNotifiedAt: null,
      depositAuthorizationExpiresAt: null, ownerConfirmedHandoff: true,
      borrowerConfirmedHandoff: true,
      item: { id: 9, name: "Tent", photos: [], ownerId: 1 },
    }] };
    if (key === "/api/requests/42/lifecycle") return { data: {
      lifecycle: {
        requestId: 42, stage: mockStage, deadline: "2026-08-08",
        lateHours: 0, role: mockUserId === 1 ? "owner" : "borrower", actions: [],
        deposit: { mode: "authorization", status: "held", amount: 25,
          expiresAt: null, protectionReviewRequired: false },
      },
      claims: [], events: [],
    }, isLoading: false, error: null };
    if (key === "/api/users/2/public-profile") return { data: {
      id: 2, username: "borrower", displayName: "Borrower", profilePhoto: null,
      isVerified: true, trustScore: 5, lastActiveAt: null, reviewCount: 0,
      averageRating: null, responseTime: null,
    } };
    if (key === "/api/messages/2") return { data: [{
      id: 900, senderId: 2, receiverId: 1, requestId: 42, messageType: "event", isRead: true,
      content: "Extension requested", createdAt: "2026-08-02T10:00:00.000Z",
      metadata: { eventType: "extension_requested", days: 2, requestedEndDate: "2026-08-10T00:00:00.000Z", extensionId: 7, amount: 20, processingFee: 1.15 },
    }, ...mockExtraMessages], isLoading: false };
    return { data: undefined, isLoading: false, error: null };
  },
}));

jest.mock("@/components/ReturnConfirmationSheet", () => ({
  ReturnConfirmationSheet: (props: object) => mockReturnSheet(props),
}));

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
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock("@expo/vector-icons", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    Feather: (props: object) => React.createElement(View, props),
    MaterialCommunityIcons: (props: object) => React.createElement(View, props),
  };
});
jest.mock("lucide-react-native", () => {
  const React = require("react");
  const { View } = require("react-native");
  return new Proxy({}, { get: () => (props: object) => React.createElement(View, props) });
});
jest.mock("expo-haptics", () => ({
  notificationAsync: jest.fn(),
  NotificationFeedbackType: { Success: "success", Error: "error" },
}));


const texts = (tree: renderer.ReactTestRenderer) =>
  tree.root.findAll((n) => (n.type as unknown) === "Text").map((n) => n.children.flat().join(""));

const pending = { id: 7, requestId: 42, borrowerId: 2, ownerId: 1, requestedEndDate: "2026-08-10T00:00:00.000Z", status: "pending", message: "+2d", rentalAmount: "20.00", processingFee: "1.15" };

beforeEach(() => {
  mockMutate.mockClear();
  mockUserId = 1;
  mockStage = "ACTIVE";
  mockType = "RENT";
  mockEnd = "2099-01-01";
  mockExtension = pending;
  mockActive = [pending];
  mockExtraMessages = [];
});

test("the extension queries run for a RENTAL too (they used to run for borrows only, so a rental owner never saw Accept / Decline)", () => {
  act(() => { renderer.create(<ChatScreen />); });
  expect(mockQueryEnabled["/api/requests/42/extension"]).toBe(true);
  expect(mockQueryEnabled["/api/extensions/active"]).toBe(true);
});

test("the owner's request card shows the charge note and Accept ($20) / Decline, and they answer", () => {
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  expect(texts(tree)).toContain("$20 charged to the renter when you accept");
  expect(texts(tree)).toContain("Accept ($20)");
  act(() => tree.root.findByProps({ testID: "accept-extension" }).props.onPress());
  expect(mockMutate).toHaveBeenCalledWith("accept");
  act(() => tree.root.findByProps({ testID: "decline-extension" }).props.onPress());
  expect(mockMutate).toHaveBeenCalledWith("decline");
});

test("the chat entry is a plain stamp with no amber box, no price and no buttons", () => {
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  expect(texts(tree).some((t) => /^⏳ Borrower requested \+2 days · New return date: /.test(t))).toBe(true);
  expect(tree.root.findAllByProps({ testID: "chat-card-accept-extension" })).toHaveLength(0);
  expect(texts(tree).some((t) => t.includes("for the extra days"))).toBe(false);
});

test("an answered request has no buttons or charge note", () => {
  mockExtension = null;
  mockActive = [];
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  expect(tree.root.findAllByProps({ testID: "accept-extension" })).toHaveLength(0);
  expect(tree.root.findAllByProps({ testID: "extension-charge-note" })).toHaveLength(0);
});

test("the renter's stamp says 'You requested' and they get no Accept", () => {
  mockUserId = 2;
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  expect(tree.root.findAllByProps({ testID: "accept-extension" })).toHaveLength(0);
  expect(texts(tree).some((t) => /^⏳ You requested \+2 days · New return date: /.test(t))).toBe(true);
});

test("after a failed extension payment the renter gets 'Payment failed. Extension not applied.' with Retry payment and Change card", () => {
  mockUserId = 2;
  mockExtension = null;
  mockActive = [{ ...pending, status: "payment_failed", paymentStatus: "failed" }];
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  const banner = tree.root.findByProps({ testID: "extension-payment-failed" });
  expect(banner).toBeTruthy();
  expect(texts(tree)).toContain("Payment failed. Extension not applied.");
  act(() => tree.root.findByProps({ testID: "retry-extension-payment" }).props.onPress());
  expect(mockMutate).toHaveBeenCalled();
  expect(tree.root.findByProps({ testID: "change-extension-card" })).toBeTruthy();
});

test("the owner is told 'Payment failed, return date unchanged.'", () => {
  mockExtension = null;
  mockActive = [{ ...pending, status: "payment_failed", paymentStatus: "failed" }];
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  expect(texts(tree)).toContain("Payment failed, return date unchanged.");
});

const needMoreTime = (tree: renderer.ReactTestRenderer) => texts(tree).filter((t) => t === "Need more time?").length;
const render = () => { let tree!: renderer.ReactTestRenderer; act(() => { tree = renderer.create(<ChatScreen />); }); return tree; };

test("a rental shows 'Need more time?' only before the return deadline; once due or overdue it is hidden, and the old 'Request eligible extension' is gone", () => {
  mockUserId = 2;
  mockExtension = null;
  mockActive = [];
  expect(needMoreTime(render())).toBe(1);
  mockEnd = "2026-08-08"; // the deadline has passed
  for (const stage of ["ACTIVE", "RETURN_DUE", "OVERDUE_GRACE", "OVERDUE", "SERIOUSLY_OVERDUE"]) {
    mockStage = stage;
    const tree = render();
    expect(needMoreTime(tree)).toBe(0);
    expect(tree.root.findAllByProps({ testID: "need-more-time" })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: "overdue-extension" })).toHaveLength(0);
    expect(texts(tree)).not.toContain("Request eligible extension");
  }
});

test("a borrow keeps one 'Need more time?' button before and after the due time", () => {
  mockUserId = 2;
  mockType = "BORROW";
  mockExtension = null;
  mockActive = [];
  expect(needMoreTime(render())).toBe(1);
  mockEnd = "2026-08-08";
  for (const stage of ["RETURN_DUE", "OVERDUE_GRACE", "OVERDUE", "SERIOUSLY_OVERDUE"]) {
    mockStage = stage;
    const tree = render();
    expect(needMoreTime(tree)).toBe(1);
    expect(tree.root.findAllByProps({ testID: "overdue-extension" })).toHaveLength(0);
    expect(texts(tree)).not.toContain("Request eligible extension");
  }
});

test("after the due time, a pending borrow request shows 'Extension pending owner approval' instead of the button", () => {
  mockUserId = 2;
  mockType = "BORROW";
  mockStage = "OVERDUE";
  mockEnd = "2026-08-08";
  const tree = render();
  expect(needMoreTime(tree)).toBe(0);
  expect(texts(tree)).toContain("Extension pending owner approval");
});

test("the owner's in-progress banner says renter for a rental and borrower for a borrow", () => {
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  expect(texts(tree)).toContain("The item is with the renter. You'll be notified when they initiate a return.");
  mockType = "BORROW";
  act(() => { tree = renderer.create(<ChatScreen />); });
  expect(texts(tree)).toContain("The item is with the borrower. You'll be notified when they initiate a return.");
});

// ── The refund banner after the owner cancels a paid rental ──

const REFUND_BANNER = "Request cancelled. Your $20 rental fee, $25 deposit and $1.15 processing fee were refunded to your card. It may take 5–10 business days to appear.";
const cancelledByOwner = (sender: number, extra: Record<string, unknown> = {}) => ({
  id: 901, senderId: sender, receiverId: sender === 1 ? 2 : 1, requestId: 42, messageType: "event", isRead: false,
  content: "request_cancelled", createdAt: new Date().toISOString(),
  metadata: { eventType: "request_cancelled", cancelledByRole: "owner", itemName: "Tent", refundBanner: REFUND_BANNER, ...extra },
});
const banner = (tree: renderer.ReactTestRenderer) => tree.root.findAllByProps({ testID: "cancel-outcome-banner" }).filter((n) => (n.type as unknown) === "View");

test("the renter sees the refund banner when the owner cancelled a paid rental", () => {
  mockUserId = 2;
  mockExtraMessages = [cancelledByOwner(1)];
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  expect(banner(tree)).toHaveLength(1);
  expect(texts(tree)).toContain("Request cancelled");
  expect(texts(tree)).toContain("Your $20 rental fee, $25 deposit and $1.15 processing fee were refunded to your card. It may take 5–10 business days to appear.");
});

test("the owner sees no banner for their own cancel of a paid rental", () => {
  mockUserId = 1;
  mockExtraMessages = [cancelledByOwner(1)];
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  expect(banner(tree)).toHaveLength(0);
});

test("the owner sees no banner when the renter cancelled (the renter's banner is not shown to them)", () => {
  mockUserId = 1;
  mockExtraMessages = [cancelledByOwner(2, { cancelledByRole: "requester" })];
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  expect(banner(tree)).toHaveLength(0);
});

test("a cancellation with no refund (no banner text on the event) shows nothing", () => {
  mockUserId = 2;
  mockExtraMessages = [cancelledByOwner(1, { refundBanner: undefined })];
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<ChatScreen />); });
  expect(banner(tree)).toHaveLength(0);
});
