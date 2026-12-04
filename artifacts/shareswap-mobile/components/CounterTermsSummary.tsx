import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { fmtCalendarRange } from "@/lib/dateUtils";

type Colors = { foreground: string; mutedForeground: string; muted: string; border: string };

const depositLabel = (m: string | null) => (m === "in_person" ? "Exchange In Person" : "Handle In-app");

/**
 * "Previous → Proposed" under the "proposed new terms" stamp, built from the details saved with the event.
 * Borrow and rent show the dates (borrow also the deposit method). A swap shows nothing: the stamp alone is enough.
 */
export function CounterTermsSummary({ metadata, colors, showInPersonWarning = false }: { metadata: Record<string, unknown>; colors: Colors; showInPersonWarning?: boolean }) {
  if (metadata.requestType === "SWAP") return null;
  const str = (k: string) => (typeof metadata[k] === "string" ? (metadata[k] as string) : null);

  const rows: { label: string; before: string; after: string; changed: boolean }[] = [];
  const newStart = str("startDate");
  const newEnd = str("endDate");
  if (newStart && newEnd) {
    const before = fmtCalendarRange(str("origStartDate"), str("origEndDate"));
    const after = fmtCalendarRange(newStart, newEnd);
    rows.push({ label: "Dates", before, after, changed: before !== after });
  }
  const origDeposit = str("origDepositMethod");
  const newDeposit = str("depositMethod");
  if (metadata.requestType === "BORROW" && newDeposit) {
    rows.push({ label: "Deposit", before: depositLabel(origDeposit), after: depositLabel(newDeposit), changed: origDeposit !== newDeposit });
  }
  if (rows.length === 0) return null;
  const warn = showInPersonWarning && metadata.requestType === "BORROW" && newDeposit === "in_person" && origDeposit !== "in_person";

  return (
    <View testID="counter-terms-summary" style={[styles.box, { backgroundColor: colors.muted, borderColor: colors.border }]}>
      {rows.map((r) => (
        <Text key={r.label} style={[styles.text, { color: colors.foreground }]}>
          <Text style={{ color: colors.mutedForeground }}>{r.label}: </Text>
          {r.before ? `${r.before} → ` : ""}
          <Text style={r.changed ? styles.changed : undefined}>{r.after}</Text>
        </Text>
      ))}
      {warn ? (
        <View testID="counter-in-person-warning" style={styles.warnBox}>
          <Text style={styles.warnText}>
            ⚠️ ShareSwap is not responsible for in-person deposits. You assume full responsibility for collection, return, and any disputes — no platform protection applies.
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignSelf: "stretch", borderWidth: 1, borderRadius: 10, padding: 10, gap: 4 },
  text: { fontSize: 11, fontFamily: "Inter_400Regular" },
  warnBox: { backgroundColor: "#fffbeb", borderColor: "#fde68a", borderWidth: 1, borderRadius: 8, padding: 8, marginTop: 4 },
  warnText: { color: "#92400e", fontSize: 12, lineHeight: 17, fontFamily: "Inter_400Regular" },
  changed: { color: "#b45309", fontFamily: "Inter_600SemiBold" },
});
