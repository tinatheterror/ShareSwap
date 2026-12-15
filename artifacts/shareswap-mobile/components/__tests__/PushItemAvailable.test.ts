const mockPush = jest.fn();
jest.mock("expo-router", () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));
jest.mock("expo-constants", () => ({ __esModule: true, default: { expoConfig: {}, easConfig: {} } }));
jest.mock("@react-native-async-storage/async-storage", () => ({ getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() }));
jest.mock("@/lib/api", () => ({ apiRequest: jest.fn(), apiGet: jest.fn() }));
jest.mock("@/lib/notificationChat", () => ({ buildNotificationChatPath: jest.fn(), resolveNotificationChatPath: jest.fn() }));

import { navigateFromPushData } from "@/hooks/usePushNotifications";

beforeEach(() => mockPush.mockClear());

describe("tapping the 'Item Now Available' push", () => {
  it("opens the item", async () => {
    // The payload the server sends (availability-subscribers.ts).
    await navigateFromPushData({ screen: "item", itemId: 42, type: "item_available" });
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/item/42");
  });

  it("opens the notifications list when the push carries no item", async () => {
    await navigateFromPushData({ type: "item_available" });
    expect(mockPush).toHaveBeenCalledWith("/notifications");
  });
});
