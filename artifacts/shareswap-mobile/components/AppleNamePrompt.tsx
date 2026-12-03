import React, { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useColors } from "@/hooks/useColors";

/**
 * Shown after Continue with Apple when Apple gave no name (a private relay address): the account is not made yet, and the person is asked
 * for a first and last name instead of becoming "Member". A view laid over the screen, not a native Modal (iOS can drop a Modal that opens
 * while the Apple sheet is closing, as it did for the location step).
 */
export function AppleNamePrompt({ visible, onSubmit, onCancel }: { visible: boolean; onSubmit: (firstName: string, lastName: string) => Promise<string | null>; onCancel: () => void }) {
  const colors = useColors();
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!visible) return null;

  const ready = firstName.trim().length > 0 && lastName.trim().length > 0;
  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    const problem = await onSubmit(firstName, lastName);
    setBusy(false);
    if (problem) setError(problem);
  };
  const field = { backgroundColor: colors.muted, borderColor: colors.border, color: colors.foreground };

  return (
    <View testID="apple-name-prompt" style={styles.overlay}>
      <View style={[styles.card, { backgroundColor: colors.card }]}>
        <Text style={[styles.title, { color: colors.foreground }]}>What's your name?</Text>
        <Text style={[styles.body, { color: colors.mutedForeground }]}>Apple didn't share your name with us. Neighbours only see your first name and last initial.</Text>
        <TextInput testID="apple-name-first" style={[styles.input, field]} placeholder="First name" placeholderTextColor={colors.mutedForeground} value={firstName} onChangeText={setFirstName} autoCapitalize="words" autoComplete="given-name" textContentType="givenName" returnKeyType="next" />
        <TextInput testID="apple-name-last" style={[styles.input, field]} placeholder="Last name" placeholderTextColor={colors.mutedForeground} value={lastName} onChangeText={setLastName} autoCapitalize="words" autoComplete="family-name" textContentType="familyName" returnKeyType="done" onSubmitEditing={submit} />
        {error ? <Text testID="apple-name-error" accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <Pressable testID="apple-name-submit" accessibilityRole="button" disabled={!ready || busy} onPress={submit} style={[styles.button, { backgroundColor: colors.primary, opacity: !ready || busy ? 0.5 : 1 }]}>
          {busy ? <ActivityIndicator color={colors.primaryForeground} /> : <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>Continue</Text>}
        </Pressable>
        <Pressable testID="apple-name-cancel" accessibilityRole="button" onPress={onCancel} hitSlop={8}>
          <Text style={[styles.cancel, { color: colors.mutedForeground }]}>Cancel</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 9000, elevation: 9000, backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", justifyContent: "center", padding: 24 },
  card: { width: "100%", maxWidth: 380, borderRadius: 20, padding: 20, gap: 12 },
  title: { fontSize: 20, fontFamily: "Inter_700Bold", textAlign: "center" },
  body: { fontSize: 13, lineHeight: 19, textAlign: "center" },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15, fontFamily: "Inter_400Regular" },
  error: { color: "#b91c1c", fontSize: 13, fontFamily: "Inter_600SemiBold", textAlign: "center" },
  button: { borderRadius: 12, paddingVertical: 14, alignItems: "center", marginTop: 4 },
  buttonText: { fontSize: 15, fontFamily: "Inter_700Bold" },
  cancel: { fontSize: 14, textAlign: "center", paddingVertical: 4 },
});
