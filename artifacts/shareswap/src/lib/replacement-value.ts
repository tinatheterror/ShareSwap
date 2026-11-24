// Replacement Value (RV) Calculator
// RV is the maximum amount that may be charged if a borrowed item is not returned. The server sets it (the AI value, or the fallback);
// the app only displays it.

/**
 * Format the replacement value for display
 * @param replacementValue - The replacement value in dollars
 * @returns Formatted string like "Up to $150"
 */
export function formatReplacementValue(replacementValue: number): string {
  return `Up to $${replacementValue}`;
}

/**
 * Check if an item has a valid replacement value for borrowing
 * @param replacementValue - The item's replacement value
 * @returns True if the item can be borrowed
 */
export function hasValidReplacementValue(replacementValue: number | null | undefined): boolean {
  return replacementValue !== null && replacementValue !== undefined && replacementValue > 0;
}

/**
 * Calculate the remaining charge after applying security deposit
 * Used when an item is not returned
 * @param replacementValue - The maximum RV cap
 * @param securityDeposit - The security deposit already held
 * @returns The remaining amount to charge (never more than RV - deposit)
 */
export function calculateRemainingCharge(
  replacementValue: number,
  securityDeposit: number
): number {
  const remaining = replacementValue - securityDeposit;
  return Math.max(0, remaining);
}
