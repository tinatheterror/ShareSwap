/**
 * Where the "Open the app" button on the emailed link's page lands (shareswap://email-verified). Re-reads the account, so the
 * verified state shows straight away, and then goes to Home.
 */
import { useRouter } from "expo-router";
import React, { useEffect } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useAuth } from "@/context/AuthContext";

export default function EmailVerifiedScreen() {
  const router = useRouter();
  const { refetchUser } = useAuth();

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await refetchUser();
      } finally {
        if (active) router.replace("/(tabs)" as never);
      }
    })();
    return () => {
      active = false;
    };
  }, [refetchUser, router]);

  return (
    <View style={styles.container}>
      <ActivityIndicator color="#0D9488" />
      <Text style={styles.text}>Email verified. Taking you back...</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f1f5f9", alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  text: { fontSize: 15, fontFamily: "Inter_500Medium", color: "#0f172a", textAlign: "center" },
});
