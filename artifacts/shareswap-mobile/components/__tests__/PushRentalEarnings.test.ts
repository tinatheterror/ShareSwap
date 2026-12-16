const mockPush = jest.fn();
jest.mock("expo-router", () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));
jest.mock("expo-constants", () => ({ __esModule: true, default: { expoConfig: {}, easConfig: {} } }));
jest.mock("@react-native-async-storage/async-storage", () => ({ getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() }));
jest.mock("@/lib/api", () => ({ apiRequest: jest.fn(), apiGet: jest.fn() }));
const mockResolveChat = jest.fn(async () => "/chat/9");
jest.mock("@/lib/notificationChat", () => ({ buildNotificationChatPath: jest.fn(() => "/chat/9"), resolveNotificationChatPath: (...a: unknown[]) => (mockResolveChat as any)(...a) }));

import { navigateFromPushData } from "@/hooks/usePushNotifications";

beforeEach(() => { mockPush.mockClear(); mockResolveChat.mockClear(); });

describe("tapping a rental earnings push (ready, on hold, claim resolved)", () => {
  it("opens the balance screen", async () => {
    // The payload the server sends (rental-payout-service.ts, rental-earnings-held-notice.ts, request-claim-completion.ts).
    await navigateFromPushData({ screen: "wallet" });
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/wallet");
  });

  it("opens the balance screen even if the push also names a request, never the chat", async () => {
    await navigateFromPushData({ screen: "wallet", requestId: 5, itemId: 7, chatUserId: 3 });
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/wallet");
    expect(mockResolveChat).not.toHaveBeenCalled();
  });
});
