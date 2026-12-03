import { useEffect, useState } from "react";

export const REFERRAL_CHECK_DELAY_MS = 600;

/**
 * Asks the server whether a typed referral code belongs to anyone, once the typing has paused. Returns true only when the server said
 * the code is not found; a valid code, an empty field, a slow or failed lookup (offline, rate limited) all return false and say nothing,
 * because the sign-up itself checks the code again and is the one that refuses it. Same behaviour as the mobile app's hook.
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
      fetch(`/api/referrals/invite?code=${encodeURIComponent(trimmed)}`, { credentials: "include" })
        .then((res) => (res.ok ? res.json() : null))
        .then((result: { found?: boolean } | null) => {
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
