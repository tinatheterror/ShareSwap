import React from "react";
import { Coins } from "lucide-react-native";

/** The ShareCoin icon, same as on the wallet and item cards. */
export function ShareCoinIcon({ size = 13, color = "#0DCEA1" }: { size?: number; color?: string }) {
  return <Coins size={size} color={color} strokeWidth={2} />;
}
