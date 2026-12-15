import React from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";

/** "Add to Wishlist" on an item; once the item is on the person's wishlist it becomes a disabled "On your wishlist". */
export function WishlistButton({ onWishlist, pending, onAdd }: { onWishlist: boolean; pending: boolean; onAdd: () => void }) {
  const colors = useColors();
  if (onWishlist) {
    return (
      <Pressable testID="on-wishlist" style={[ss.btn, { borderColor: colors.border, opacity: 0.7 }]} disabled accessibilityState={{ disabled: true }}>
        <Feather name="check" size={15} color={colors.mutedForeground} />
        <Text style={[ss.text, { color: colors.mutedForeground }]}>On your wishlist</Text>
      </Pressable>
    );
  }
  return (
    <Pressable testID="add-to-wishlist" style={[ss.btn, { borderColor: colors.primary + "80" }]} onPress={onAdd} disabled={pending}>
      <Feather name="bookmark" size={15} color={colors.primary} />
      <Text style={[ss.text, { color: colors.primary }]}>Add to Wishlist</Text>
    </Pressable>
  );
}

const ss = StyleSheet.create({
  btn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderWidth: 1, borderRadius: 12, paddingVertical: 12 },
  text: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
});
