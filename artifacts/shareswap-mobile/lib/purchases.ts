import { Platform } from "react-native";
import { classifyPurchaseError, type PurchaseOutcome } from "./subscriptionSource";

// The App Store / Google Play purchase of the Member plan, through RevenueCat. The SDK is loaded only on iOS and Android (never in the web
// build, tests or Expo Go, where its native module does not exist), and only when this build has the RevenueCat public key for the platform.
// The RevenueCat user id is the ShareSwap user id: the server reads the member's plan from RevenueCat by that id (api-server revenuecat.ts).

const IOS_KEY = process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY?.trim();
const ANDROID_KEY = process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY?.trim();

/** The entitlement the Member product is attached to in RevenueCat. */
export const MEMBER_ENTITLEMENT = "member";

type PurchasesModule = typeof import("react-native-purchases");
let sdk: PurchasesModule | null | undefined;
let configured = false;

function loadSdk(): PurchasesModule | null {
  if (sdk !== undefined) return sdk;
  if (Platform.OS !== "ios" && Platform.OS !== "android") return (sdk = null);
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    sdk = require("react-native-purchases") as PurchasesModule;
  } catch {
    sdk = null;
  }
  return sdk;
}

const apiKey = () => (Platform.OS === "ios" ? IOS_KEY : Platform.OS === "android" ? ANDROID_KEY : undefined);

/** True when this build can sell Member through the store. */
export function purchasesAvailable(): boolean {
  return !!apiKey() && !!loadSdk();
}

/** Starts the SDK once (anonymous until `signInPurchases`). Safe to call again and never throws. */
export function configurePurchases(): void {
  if (configured || !purchasesAvailable()) return;
  try {
    loadSdk()!.default.configure({ apiKey: apiKey()! });
    configured = true;
  } catch (error) {
    console.warn("[purchases] could not start the store SDK:", error);
  }
}

/** After sign-in: purchases from now on belong to this member. */
export async function signInPurchases(userId: number): Promise<void> {
  configurePurchases();
  if (!configured) return;
  try {
    await loadSdk()!.default.logIn(String(userId));
  } catch (error) {
    console.warn("[purchases] could not link the store account to this member:", error);
  }
}

/** On sign-out: the next person on this device must not inherit this member's purchases. */
export async function signOutPurchases(): Promise<void> {
  if (!configured) return;
  try {
    const purchases = loadSdk()!.default;
    if (!(await purchases.isAnonymous())) await purchases.logOut();
  } catch {
    // Signing out never waits on the store.
  }
}

export interface MemberOffering {
  /** The store's own price text for the monthly plan, in the member's storefront currency, e.g. "$4.99". */
  priceString: string;
  /** The ISO currency code of that price (e.g. "CAD", "USD"), so a bare "$" is never ambiguous. */
  currencyCode: string | null;
}

async function memberPackage() {
  configurePurchases();
  if (!configured) return null;
  const offerings = await loadSdk()!.default.getOfferings();
  const current = offerings.current;
  return current?.monthly ?? current?.availablePackages[0] ?? null;
}

/** The price to show on the button. Null when the store has not got the product (not set up yet, or no network). */
export async function getMemberOffering(): Promise<MemberOffering | null> {
  const pkg = await memberPackage();
  return pkg ? { priceString: pkg.product.priceString, currencyCode: pkg.product.currencyCode || null } : null;
}

/** Opens the store's purchase sheet. Cancelling and a pending approval are outcomes, not errors. */
export async function purchaseMember(): Promise<PurchaseOutcome> {
  try {
    const pkg = await memberPackage();
    if (!pkg) return { status: "error", message: "Subscriptions are not available right now. Please try again later." };
    const sdkModule = loadSdk()!;
    const result = await sdkModule.default.purchasePackage(pkg);
    return result.customerInfo.entitlements.active[MEMBER_ENTITLEMENT] ? { status: "purchased" } : { status: "pending" };
  } catch (error) {
    const codes = loadSdk()?.PURCHASES_ERROR_CODE;
    return classifyPurchaseError(error, codes ? { cancelled: String(codes.PURCHASE_CANCELLED_ERROR), alreadyPurchased: String(codes.PRODUCT_ALREADY_PURCHASED_ERROR), pending: String(codes.PAYMENT_PENDING_ERROR) } : undefined);
  }
}

/** "Restore purchases": asks the store for the member's earlier purchases. True when a Member plan came back. */
export async function restoreMemberPurchases(): Promise<boolean> {
  configurePurchases();
  if (!configured) return false;
  const info = await loadSdk()!.default.restorePurchases();
  return !!info.entitlements.active[MEMBER_ENTITLEMENT];
}
