import { useQuery } from "@tanstack/react-query";
import { Platform } from "react-native";
import { useAuth } from "@/context/AuthContext";
import { getMemberOffering, purchasesAvailable } from "@/lib/purchases";
import { buysThroughStore } from "@/lib/subscriptionSource";

/** The store's Member price (App Store / Google Play, through RevenueCat). Shared by the Subscription screen and the Profile card so both read the same price. */
export function useMemberOffering() {
  const { user } = useAuth();
  const storeReady = buysThroughStore(Platform.OS, purchasesAvailable());
  const { data, isError } = useQuery({
    queryKey: ["store-offering"],
    queryFn: getMemberOffering,
    enabled: !!user && storeReady,
    staleTime: 5 * 60_000,
  });
  return { offering: data ?? null, offeringFailed: isError, storeReady };
}
