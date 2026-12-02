import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api";

export const REFERRAL_CHECK_DELAY_MS = 600;

/**
 * Asks the server whether a typed referral code belongs to anyone, once the typing has paused. Returns true only when the server said
 * the code is not found; a valid code, an empty field, a slow or failed lookup (offline, rate limited) all return false and say nothing,
 * because sign-up checks the code again and is the one that refuses it.
 */
export function useReferralCodeCheck(code: string, delayMs: number = REFERRAL_CHECK_DELAY_MS): boolean {
  const [notFound, setNotFound] = useState<{ code: string } | null>(null);
  const trimmed = code.trim();

  useEffect(() => {
    if (!trimmed) {
      setNotFound(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      apiGet<{ found?: boolean }>(`/api/referrals/invite?code=${encodeURIComponent(trimmed)}`)
        .then((result) => {
          if (!cancelled) setNotFound(result?.found === false ? { code: trimmed } : null);
        })
        .catch(() => {
          if (!cancelled) setNotFound(null);
        });
    }, delayMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmed, delayMs]);

  // The answer belongs to the code it was asked about: as soon as the text changes it no longer applies.
  return notFound !== null && notFound.code === trimmed;
}
