import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { useQuery } from "@tanstack/react-query";
import VerificationScreen from "@/app/verification";
import PaymentMethodsScreen from "@/app/payment-methods";

// The two halves of full verification point at each other: an approved ID without a card asks for the card, and the card page asks for a missing ID.

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, back: jest.fn() }), useFocusEffect: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({
  useQuery: jest.fn(),
  useQueryClient: () => ({ invalidateQueries: jest.fn().mockResolvedValue(undefined) }),
  useMutation: () => ({ mutateAsync: jest.fn(), mutate: jest.fn(), isPending: false }),
}));
jest.mock("@/components/NotificationBell", () => ({ NotificationBell: () => null }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0DCEA1", primaryForeground: "#002319", foreground: "#0c0a09", mutedForeground: "#78716c", card: "#fff", muted: "#f5f5f4", border: "#e7e5e4", accent: "#f5f5f4", background: "#F3F4F6", success: "#16a34a", destructive: "#dc2626", radius: 14 }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 1 } }) }));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn(), apiRequest: jest.fn(), BASE_URL: "https://app.example" }));
jest.mock("@/lib/legalLinks", () => ({ PRIVACY_URL: "https://shareswap.app/privacy", openLegalLink: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props), MaterialCommunityIcons: (props: object) => mockReact.createElement(View, props) };
});

const consent = { version: "v", notice: "n", checkboxLabel: "c", policyPath: "/p", consented: true, consentedAt: null };
const idStatus = (status: string) => ({ status, legalFullName: "Pat Neighbour", submittedAt: "2026-03-10T00:00:00Z", verifiedAt: "2026-03-10T00:00:00Z", failureReason: null });
const card = (has: boolean, status: string = has ? "verified" : "missing") => ({ hasPaymentMethod: has, status, paymentMethod: has ? { last4: "4242", brand: "visa", expMonth: 1, expYear: 2030, addedAt: "2026-11-29" } : null });

function mount(screen: React.ReactElement, data: { id: string; card: ReturnType<typeof card> }) {
  (useQuery as jest.Mock).mockImplementation(({ queryKey }: { queryKey: string[] }) => {
    const value = queryKey[0] === "biometric-consent" ? consent : queryKey[0] === "payment-method" ? data.card : idStatus(data.id);
    return { data: value, isLoading: false, refetch: jest.fn() };
  });
  let r!: renderer.ReactTestRenderer;
  act(() => { r = renderer.create(screen); });
  return r;
}
const byId = (r: renderer.ReactTestRenderer, id: string) => r.root.findAll((n) => n.props.testID === id)[0];
const texts = (r: renderer.ReactTestRenderer) => r.root.findAll((n) => (n.type as any) === "Text").map((n) => [].concat(n.props.children).join(""));

beforeEach(() => mockPush.mockClear());

test("an approved ID with no card asks for the card, and Add Payment opens Payment Methods", () => {
  const r = mount(<VerificationScreen />, { id: "verified", card: card(false) });
  expect(texts(r)).toContain("Complete Payment Setup");
  expect(byId(r, "verify-complete")).toBeUndefined();
  const add = r.root.findAll((n) => typeof n.props.onPress === "function" && n.findAll((c) => (c.type as any) === "Text" && c.props.children === "Add Payment").length > 0)[0];
  act(() => { add.props.onPress(); });
  expect(mockPush).toHaveBeenCalledWith("/payment-methods");
});

test("an approved ID with a card on file asks for nothing more", () => {
  const r = mount(<VerificationScreen />, { id: "verified", card: card(true) });
  expect(byId(r, "verify-add-payment")).toBeUndefined();
  expect(byId(r, "verify-complete")).toBeUndefined();
  expect(texts(r)).not.toContain("ID and payment method verified");
});

test("Payment Methods asks for a missing ID, and says nothing while it is under review or once it is approved", () => {
  let r = mount(<PaymentMethodsScreen />, { id: "unverified", card: card(true) });
  expect(texts(r)).toContain("Verify your ID");
  act(() => { byId(r, "verify-id-button").props.onPress(); });
  expect(mockPush).toHaveBeenCalledWith("/verification");

  r = mount(<PaymentMethodsScreen />, { id: "pending", card: card(true) });
  expect(byId(r, "verify-id-card")).toBeUndefined();

  r = mount(<PaymentMethodsScreen />, { id: "verified", card: card(true) });
  expect(byId(r, "verify-id-card")).toBeUndefined();
});

test("an expired card shows an Expired tag on Payment Methods, with Update payment method beside it", () => {
  const r = mount(<PaymentMethodsScreen />, { id: "verified", card: card(true, "expired") });
  expect(texts(r)).toContain("Expired");
  expect(texts(r).some((t) => t.includes("Update payment method"))).toBe(true);
  expect(texts(r)).not.toContain("Needs update");
});
