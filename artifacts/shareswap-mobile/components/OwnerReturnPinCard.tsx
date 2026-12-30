import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { OWNER_RETURN_PIN_WARNING, OWNER_RETURN_PIN_WINDOW, useReturnPinState } from "@/lib/returnPin";

/**
 * The owner's Return PIN, while the item is out. Shown only when the server sends it (the owner's answer, IN_PROGRESS, not yet typed).
 * An in-person deposit has no 48 hours to report damage, so it gets only the first sentence.
 */
export function OwnerReturnPinCard({ requestId, status }: { requestId: number; status: string }) {
  const state = useReturnPinState(requestId, status === "IN_PROGRESS");
  const pin = state.data?.pin;
  if (status !== "IN_PROGRESS" || !pin) return null;
  return (
    <View testID="owner-return-pin-card" style={ss.card}>
      <Text style={ss.label}>RETURN PIN</Text>
      <Text testID="owner-return-pin" style={ss.pin}>{pin}</Text>
      <Text style={ss.note}>
        {OWNER_RETURN_PIN_WARNING}
        {!state.data?.inPerson ? ` ${OWNER_RETURN_PIN_WINDOW}` : ""}
      </Text>
    </View>
  );
}

const ss = StyleSheet.create({
  card: { borderWidth: 1, borderColor: "#c7d2fe", backgroundColor: "#eef2ff", borderRadius: 12, padding: 12, alignItems: "center", gap: 4 },
  label: { fontSize: 11, letterSpacing: 2, color: "#4f46e5", fontFamily: "Inter_600SemiBold" },
  pin: { fontSize: 34, letterSpacing: 10, color: "#312e81", fontFamily: "Inter_700Bold" },
  note: { fontSize: 12, color: "#3730a3", textAlign: "center" },
});
