// A development build made before react-native-purchases was added has no native purchases module. The app must still open: loading
// the SDK fails, and everything in lib/purchases.ts has to treat that as "store purchases are not available", never as a crash.
jest.mock("react-native-purchases", () => {
  throw new Error("Native module RNPurchases is not installed in this build");
});

describe("lib/purchases in a build without the native purchases module", () => {
  const load = (withKey: boolean) => {
    let mod!: typeof import("@/lib/purchases");
    jest.isolateModules(() => {
      if (withKey) process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY = "appl_test_key";
      else delete process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY;
      mod = require("@/lib/purchases");
    });
    return mod;
  };
  afterEach(() => { delete process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY; });

  test("with the public key set but no native module, purchases are simply unavailable", async () => {
    const purchases = load(true);
    expect(purchases.purchasesAvailable()).toBe(false);
    expect(() => purchases.configurePurchases()).not.toThrow();
    await expect(purchases.signInPurchases(42)).resolves.toBeUndefined();
    await expect(purchases.signOutPurchases()).resolves.toBeUndefined();
    await expect(purchases.getMemberOffering()).resolves.toBeNull();
    await expect(purchases.restoreMemberPurchases()).resolves.toBe(false);
    await expect(purchases.purchaseMember()).resolves.toMatchObject({ status: "error" });
  });

  test("with no key the SDK is never even loaded", () => {
    const purchases = load(false);
    expect(purchases.purchasesAvailable()).toBe(false);
  });
});
