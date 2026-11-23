import React, { useEffect, useRef } from "react";
import { Animated, Text, View } from "react-native";
import { Sparkles } from "lucide-react-native";
import { ShareCoinIcon } from "@/components/ShareCoinIcon";

// Tier names as shown on the FAQ page.
const FAQ_TIER_NAMES: Record<number, string> = {
  1: "Budget Friendly",
  2: "Everyday Item",
  3: "Premium Item",
  4: "High Value",
};

/** Read-only ShareCoin value panel for the "Share an Item" form. */
export function ShareCoinValueCard({ value, tier }: { value: number | string; tier: number }) {
  const opacity = useRef(new Animated.Value(1)).current;
  const prev = useRef(value);
  useEffect(() => {
    if (prev.current === value) return;
    prev.current = value;
    opacity.setValue(0.3);
    Animated.timing(opacity, { toValue: 1, duration: 300, useNativeDriver: true }).start();
  }, [value, opacity]);

  return (
    <View style={{ backgroundColor: "#E6FBF5", borderRadius: 12, paddingHorizontal: 12, paddingTop: 16, paddingBottom: 12, alignItems: "stretch" }}>
      <Text style={{ fontSize: 18, fontFamily: "Inter_700Bold", color: "#0DCEA1", textAlign: "center" }}>ShareCoin Value</Text>
      <View style={{ backgroundColor: "#FFFFFF", borderRadius: 12, padding: 12, marginTop: 8, alignItems: "center", gap: 4 }}>
        <Animated.View style={{ flexDirection: "row", alignItems: "center", gap: 6, opacity }}>
          <ShareCoinIcon size={20} />
          <Text style={{ fontSize: 20, fontFamily: "Inter_700Bold", color: "#0DCEA1" }}>{value}</Text>
        </Animated.View>
        <Text style={{ fontSize: 14, fontFamily: "Inter_500Medium", color: "#374151" }}>{FAQ_TIER_NAMES[tier]}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Sparkles size={12} color="#F97316" />
          <Text style={{ fontSize: 11, fontFamily: "Inter_600SemiBold", color: "#F59E0B" }}>Valued by AI</Text>
        </View>
      </View>
    </View>
  );
}
