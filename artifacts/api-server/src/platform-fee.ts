/**
 * The platform fee on a rental, taken from the owner's earnings (the renter pays the listed price).
 *
 * No fee at all until June 1, 2027 (midnight Vancouver time, PDT = UTC-7): the same for every renter. From then on it is 5%, or 4%
 * when the renter has Pro, again the same for everyone: there is no free first-transactions period.
 */
export const PLATFORM_FEE_FREE_UNTIL = new Date("2027-06-01T07:00:00.000Z");

export function rentalPlatformFeeRate(subscriptionTier: string | null | undefined, now: Date = new Date()): number {
  if (now.getTime() < PLATFORM_FEE_FREE_UNTIL.getTime()) return 0;
  return subscriptionTier === "pro" ? 0.04 : 0.05;
}
