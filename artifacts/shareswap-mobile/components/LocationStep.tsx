import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import { useSegments } from "expo-router";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { apiGet, apiPost } from "@/lib/api";
import { AUTH_SHEET_CLOSE_MS, onAuthSheet } from "@/lib/firstRun";
import { NOT_IN_CANADA_MESSAGE, RADIUS_CHOICES, needsLocationSetup, postalInputProblem, postalLookupKey } from "@/lib/location";

type PostalArea = { fsa: string; name: string; province: string };

/**
 * Asks for the first three characters of a postal code and a search radius, shows the matched area's name to confirm, and saves it.
 * The server looks the area up and keeps its centre point; nothing is read from the device or the network address.
 */
export function LocationStep({
  onDone,
  onCancel,
  initialPostalCode,
  initialRadius,
}: {
  onDone: () => void;
  /** Only when a saved location is being changed; the first-time step cannot be dismissed. */
  onCancel?: () => void;
  initialPostalCode?: string | null;
  initialRadius?: number | null;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const { refetchUser } = useAuth();
  const [postal, setPostal] = useState(initialPostalCode ?? "");
  const [radius, setRadius] = useState(initialRadius ?? 25);
  const [area, setArea] = useState<PostalArea | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Look the area up once the first three characters (or a whole postal code) are typed, and show its name.
  useEffect(() => {
    const key = postalLookupKey(postal);
    setArea(null);
    if (!key) {
      setError(postalInputProblem(postal));
      return;
    }
    let cancelled = false;
    setChecking(true);
    setError(null);
    apiGet<PostalArea>(`/api/geo/postal/${encodeURIComponent(key)}`)
      .then((found) => { if (!cancelled) setArea(found); })
      .catch(() => { if (!cancelled) setError(NOT_IN_CANADA_MESSAGE); })
      .finally(() => { if (!cancelled) setChecking(false); });
    return () => { cancelled = true; };
  }, [postal]);

  async function save() {
    if (!area || saving) return;
    setSaving(true);
    setError(null);
    try {
      await apiPost("/api/user/location", { postalCode: area.fsa, radius });
      await refetchUser();
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      onDone();
    } catch {
      setError("We couldn't save your location. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.container, { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 24 }]}
        testID="location-step"
      >
        <View style={[styles.badge, { backgroundColor: colors.primary }]}>
          <Feather name="map-pin" size={28} color={colors.primaryForeground} />
        </View>
        <Text style={[styles.title, { color: colors.foreground }]}>Find items near you</Text>
        <Text style={[styles.body, { color: colors.mutedForeground }]}>
          We only use the area of your postal code to show nearby neighbours. Your address is kept secure.
        </Text>

        <Text style={[styles.label, { color: colors.foreground }]}>Postal code</Text>
        <TextInput
          testID="location-postal-input"
          value={postal}
          onChangeText={(text) => setPostal(text.toUpperCase())}
          placeholder="First three characters (e.g. V6B)"
          placeholderTextColor={colors.mutedForeground}
          autoCapitalize="characters"
          autoCorrect={false}
          maxLength={7}
          style={[styles.input, { color: colors.foreground, borderColor: error ? "#dc2626" : colors.border, backgroundColor: colors.card }]}
        />
        {checking ? <ActivityIndicator style={styles.status} color={colors.primary} /> : null}
        {error ? <Text testID="location-error" style={styles.error}>{error}</Text> : null}
        {area && !checking ? (
          <Text testID="location-area" style={[styles.area, { color: colors.primary }]}>{area.name}, {area.province}</Text>
        ) : null}

        <Text style={[styles.label, { color: colors.foreground, marginTop: 20 }]}>Show items from</Text>
        {RADIUS_CHOICES.map((choice) => {
          const selected = radius === choice.value;
          return (
            <Pressable
              key={choice.value}
              testID={`location-radius-${choice.value}`}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              onPress={() => setRadius(choice.value)}
              style={[styles.radius, { borderColor: selected ? colors.primary : colors.border, backgroundColor: selected ? colors.secondary : colors.card }]}
            >
              <Feather name={selected ? "check-circle" : "circle"} size={20} color={selected ? colors.primary : colors.mutedForeground} />
              <Text style={[styles.radiusText, { color: colors.foreground }]}>{choice.label}</Text>
            </Pressable>
          );
        })}

        <Pressable
          testID="location-continue"
          accessibilityRole="button"
          accessibilityState={{ disabled: !area || checking || saving }}
          disabled={!area || checking || saving}
          onPress={save}
          style={[styles.button, { backgroundColor: colors.primary, opacity: !area || checking || saving ? 0.5 : 1 }]}
        >
          {saving ? <ActivityIndicator color={colors.primaryForeground} /> : <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>Continue</Text>}
        </Pressable>

        {onCancel ? (
          <Pressable testID="location-cancel" accessibilityRole="button" onPress={onCancel} hitSlop={8} style={styles.cancel}>
            <Text style={[styles.cancelText, { color: colors.mutedForeground }]}>Cancel</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/**
 * A full-screen step nobody can dismiss until a Canadian postal area is saved. It waits for the Terms and age check, which come first,
 * and for the sign-in / sign-up sheet to finish closing: iOS drops a full-screen modal presented while another is still animating
 * away, which left a brand-new member with no location step (and so no tour) after Create Account.
 */
export function LocationGate() {
  const { user } = useAuth();
  const sheetOpen = onAuthSheet(useSegments() as string[]);
  // On a cold launch there is no sheet to wait for, so start settled.
  const [settled, setSettled] = useState(!sheetOpen);
  useEffect(() => {
    if (sheetOpen) {
      setSettled(false);
      return;
    }
    const timer = setTimeout(() => setSettled(true), AUTH_SHEET_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [sheetOpen]);

  if (!user || user.termsAcceptanceRequired === true || user.ageConfirmationRequired === true) return null;
  if (!needsLocationSetup(user)) return null;
  if (sheetOpen || !settled) return null;
  return (
    <Modal visible animationType="fade" transparent={false} onRequestClose={() => {}}>
      <LocationStep onDone={() => {}} initialPostalCode={user.defaultPostalCode} initialRadius={user.locationRadius} />
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { paddingHorizontal: 24, gap: 10 },
  badge: { width: 64, height: 64, borderRadius: 32, alignItems: "center", justifyContent: "center", alignSelf: "center", marginBottom: 8 },
  title: { fontSize: 22, fontFamily: "Inter_700Bold", textAlign: "center" },
  body: { fontSize: 14, lineHeight: 20, fontFamily: "Inter_400Regular", textAlign: "center", marginBottom: 12 },
  label: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16, fontFamily: "Inter_500Medium" },
  status: { alignSelf: "flex-start", marginTop: 4 },
  error: { color: "#dc2626", fontSize: 13, fontFamily: "Inter_500Medium" },
  area: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  radius: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 10, padding: 12 },
  radiusText: { fontSize: 15, fontFamily: "Inter_500Medium" },
  button: { marginTop: 20, borderRadius: 12, paddingVertical: 14, alignItems: "center" },
  buttonText: { fontSize: 16, fontFamily: "Inter_600SemiBold" },
  cancel: { alignItems: "center", marginTop: 12 },
  cancelText: { fontSize: 14, fontFamily: "Inter_500Medium" },
});
