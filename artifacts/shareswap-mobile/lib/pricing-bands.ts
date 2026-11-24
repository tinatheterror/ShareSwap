import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api";
import type { PricingBands } from "@/lib/pricing-bands-core";

export * from "@/lib/pricing-bands-core";

export const PRICING_BANDS_KEY = ["/api/pricing-bands"];

/** The server's numbers, or null while they load (or if they could not be fetched). */
export function usePricingBands(): PricingBands | null {
  const { data } = useQuery<PricingBands>({
    queryKey: PRICING_BANDS_KEY,
    queryFn: () => apiGet<PricingBands>("/api/pricing-bands"),
    staleTime: 60 * 60 * 1000,
  });
  return data ?? null;
}

