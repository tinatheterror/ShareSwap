// Platform Configuration. The platform fee that is actually charged on a rental lives in platform-fee.ts; this file only feeds the
// legacy POST /api/rentals/:requestId/return route (calculateCommission) and its ShareCoin messaging.
export const platformConfig = {
  // Commission rates (0.05 = 5%)
  rentalCommissionRate: 0.05, // 5% commission on rentals
  
  // Commission split breakdown
  commissionSplit: {
    platformSustainability: 0.03, // 3% for platform operations
    userRewardFund: 0.02, // 2% converted to ShareCoins for users
    total: 0.05 // Total 5% commission
  },
  
  // Flat fee alternatives (in dollars)
  flatFees: {
    enabled: false,
    rentalFee: 2.00, // $2 flat fee per rental
    swapFee: 1.00,   // $1 flat fee per swap
  },
  
  // Premium user benefits
  premiumBenefits: {
    reducedCommission: 0.02, // 2% commission for premium users
    noFlatFees: true,
  },
  
  // Minimum commission amounts
  minimumCommission: 0.50, // Don't charge commission under $0.50
  
  // ShareCoin rewards (first-time bonuses only — no recurring completion rewards)
  shareCoinsRewards: {
    firstTimeBorrow: 1,   // +1 SC on your very first borrow
    firstTimeLend: 1,     // +1 SC on your very first lend
    firstTimeRent: 1,     // +1 SC on your very first rental
    firstTimeGift: 1,     // +1 SC on your very first gift given
    firstTimeSwap: 1,     // +1 SC on your very first swap
    badgeUnlock: 1,       // +1 SC each time a new badge/milestone is unlocked
  },
  
  // ShareCoin conversion for user reward fund
  shareCoinsPerDollar: 1, // 1 ShareCoin per $1 from user reward fund
  
  // Platform messaging
  messaging: {
    shareCoinsReward: "Earn ShareCoins for first-time milestones and unlocking badges!",
  }
};

export function calculateCommission(
  amount: number, 
  transactionType: 'RENTAL' | 'SWAP', 
  isPremiumUser: boolean = false
): { 
  commissionAmount: number, 
  rate: number,
  platformAmount: number,
  userRewardAmount: number,
  shareCoinsFromReward: number
} {
  
  if (platformConfig.flatFees.enabled && !isPremiumUser) {
    const flatFee = transactionType === 'RENTAL' 
      ? platformConfig.flatFees.rentalFee 
      : platformConfig.flatFees.swapFee;
    return { 
      commissionAmount: flatFee, 
      rate: 0,
      platformAmount: flatFee,
      userRewardAmount: 0,
      shareCoinsFromReward: 0
    };
  }
  
  let rate = platformConfig.rentalCommissionRate;
  if (isPremiumUser) {
    rate = platformConfig.premiumBenefits.reducedCommission;
  }
  
  const commissionAmount = amount * rate;
  
  // Don't charge commission if it's below minimum
  if (commissionAmount < platformConfig.minimumCommission) {
    return { 
      commissionAmount: 0, 
      rate: 0,
      platformAmount: 0,
      userRewardAmount: 0,
      shareCoinsFromReward: 0
    };
  }
  
  // Calculate split for rentals
  if (transactionType === 'RENTAL') {
    const platformAmount = amount * platformConfig.commissionSplit.platformSustainability;
    const userRewardAmount = amount * platformConfig.commissionSplit.userRewardFund;
    const shareCoinsFromReward = Math.floor(userRewardAmount * platformConfig.shareCoinsPerDollar);
    
    return { 
      commissionAmount, 
      rate,
      platformAmount,
      userRewardAmount,
      shareCoinsFromReward
    };
  }
  
  return { 
    commissionAmount, 
    rate,
    platformAmount: commissionAmount,
    userRewardAmount: 0,
    shareCoinsFromReward: 0
  };
}