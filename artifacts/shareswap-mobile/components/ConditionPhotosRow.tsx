import React from "react";
import { Image, ScrollView, StyleSheet, Text, View } from "react-native";
import { photoUrl } from "@/lib/api";

/** A pickup condition photo as the server's GET /api/requests/:id/condition-photos lists it (private-file URL, no storage key). */
export interface ConditionPhotoItem {
  id: number;
  url: string;
  mine?: boolean;
  by: "owner" | "requester";
  byName?: string | null;
  stage?: "pickup";
  at?: string | null;
}

const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { month: "short", day: "numeric" });
const who = (p: ConditionPhotoItem) => (p.mine ? "You" : p.by === "owner" ? "Owner" : "Borrower");

/**
 * The pickup condition photos kept with a request, shown beside a claim's other evidence: a small labelled row of thumbnails (who added
 * each one, the stage and the date). Renders nothing when there are none. Only the request's two people and admins can open the files.
 */
export function ConditionPhotosRow({ photos, color = "#4338ca", testID = "condition-photos" }: { photos: ConditionPhotoItem[] | null | undefined; color?: string; testID?: string }) {
  if (!photos || photos.length === 0) return null;
  return (
    <View testID={testID} style={ss.wrap}>
      <Text style={[ss.title, { color }]}>Condition photos ({photos.length})</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={ss.row}>
        {photos.map((p) => (
          <View key={p.id} style={ss.item}>
            <Image testID={`${testID}-${p.id}`} source={{ uri: photoUrl(p.url) }} style={ss.thumb} accessibilityLabel={`Condition photo added by ${who(p).toLowerCase()} at pickup`} />
            <Text style={[ss.caption, { color }]}>{who(p)} · pickup{p.at ? ` · ${fmt(p.at)}` : ""}</Text>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const ss = StyleSheet.create({
  wrap: { gap: 4, marginTop: 2 },
  title: { fontSize: 11, fontFamily: "Inter_600SemiBold" },
  row: { gap: 8 },
  item: { width: 64, gap: 2 },
  thumb: { width: 64, height: 64, borderRadius: 6, backgroundColor: "#e5e7eb" },
  caption: { fontSize: 9, lineHeight: 11, fontFamily: "Inter_400Regular" },
});
