import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { CreditCard } from "lucide-react-native";
import { useColors } from "@/hooks/useColors";
import { apiGet } from "@/lib/api";
import { cardLabel } from "@/lib/chargeCard";

/** The card a charged deposit goes on ("Visa •••• 0341") with a Change link to pick or add another; the sheet comes back afterwards. */
export function ChargeCardRow({ onChange, disabled }: { onChange: () => void; disabled?: boolean }) {
  const colors = useColors();
  const { data } = useQuery<{ paymentMethod?: { brand?: string | null; last4?: string | null } | null }>({
    queryKey: ["/api/payment-method"],
    queryFn: () => apiGet("/api/payment-method"),
  });
  const label = cardLabel(data?.paymentMethod?.brand, data?.paymentMethod?.last4);
  if (!label) return null;
  return (
    <View style={[styles.row, { borderColor: colors.border }]} testID="row-charge-card">
      <CreditCard size={16} color={colors.mutedForeground} strokeWidth={2} />
      <Text style={[styles.label, { color: colors.foreground }]} testID="text-charge-card">{label}</Text>
      <Pressable onPress={onChange} disabled={disabled} hitSlop={8} testID="link-change-card" accessibilityRole="link">
        <Text style={styles.change}>Change</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 10 },
  label: { flex: 1, fontSize: 14, fontWeight: "500" },
  change: { fontSize: 14, fontWeight: "600", color: "#0d9488" },
});
