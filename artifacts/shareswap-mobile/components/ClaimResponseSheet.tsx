import { Feather } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, Alert, Image, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { apiRequest, photoUrl } from "@/lib/api";
import { formatMoney } from "@/lib/depositCopy";
import { ConditionPhotosRow, type ConditionPhotoItem } from "@/components/ConditionPhotosRow";

/** The most photos a borrower may attach to their response (the server refuses more). */
export const MAX_RESPONSE_PHOTOS = 5;

export interface ClaimToRespondTo {
  id: number;
  claimType: string;
  reason: string;
  requestedAmount: string | number;
  /** The owner's evidence: free-text notes and private photo links. */
  evidence: string[] | null;
  responseDeadlineAt: string | null;
}

const isPhotoLink = (entry: string) => /^\/(storage|uploads|api\/private-files|api\/dispute-evidence)\//.test(entry);
const fmtDeadline = (iso: string) => new Date(iso).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" });

/**
 * The borrower's answer to a claim the owner opened: the claim (type, reason, amount asked for), the owner's evidence, the deadline, and
 * a place to reply with text and up to 5 photos of their own. The photos are uploaded as private claim evidence first, then the text and
 * their links are handed to onSubmit, which sends them with POST /api/claims/:id/respond. Same layout and flow as the web panel.
 */
export function ClaimResponseSheet({ visible, onClose, onSubmit, isPending, claim, currency, conditionPhotos }: {
  visible: boolean;
  onClose: () => void;
  onSubmit: (payload: { response: string; evidence: string[] }) => void;
  isPending: boolean;
  claim: ClaimToRespondTo | null;
  currency?: string | null;
  /** The stored pickup condition photos of this request, shown with the owner's evidence. */
  conditionPhotos?: ConditionPhotoItem[] | null;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [response, setResponse] = useState("");
  const [photos, setPhotos] = useState<ImagePicker.ImagePickerAsset[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  useEffect(() => { if (visible) { setResponse(""); setPhotos([]); } }, [visible]);
  if (!claim) return null;

  const ownerPhotos = (claim.evidence ?? []).filter(isPhotoLink);
  const ownerNotes = (claim.evidence ?? []).filter((entry) => !isPhotoLink(entry));

  async function pickPhotos() {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert("Permission needed", "Allow photo access to attach evidence.");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.8,
      allowsMultipleSelection: true,
      selectionLimit: Math.max(1, MAX_RESPONSE_PHOTOS - photos.length),
    });
    if (!result.canceled) setPhotos((current) => [...current, ...result.assets].slice(0, MAX_RESPONSE_PHOTOS));
  }

  async function submit() {
    setIsUploading(true);
    try {
      const uploaded: string[] = [];
      for (const [index, photo] of photos.entries()) {
        const formData = new FormData();
        const extension = photo.fileName?.split(".").pop()?.toLowerCase() || "jpg";
        const type = photo.mimeType || (extension === "png" ? "image/png" : "image/jpeg");
        formData.append("photo", { uri: photo.uri, type, name: photo.fileName || `claim-response-${index}.${extension}` } as any);
        const res = await apiRequest("POST", "/api/uploads/claim-evidence", formData);
        const data = await res.json();
        if (!res.ok || !data?.url) throw new Error(data?.error || "Could not upload the photo");
        uploaded.push(data.url);
      }
      onSubmit({ response: response.trim(), evidence: uploaded });
    } catch (error: any) {
      Alert.alert("Upload failed", error?.message || "Could not upload your photos.");
    } finally {
      setIsUploading(false);
    }
  }

  const busy = isPending || isUploading;
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={[styles.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 18 }]}>
        <View style={[styles.handle, { backgroundColor: colors.border }]} />
        <Text style={[styles.title, { color: colors.foreground }]}>Respond to claim</Text>
        <Text style={[styles.sub, { color: colors.mutedForeground }]}>ShareSwap reviews your response together with the owner's evidence.</Text>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
          <View testID="claim-summary" style={[styles.summary, { borderColor: "#c7d2fe", backgroundColor: "#eef2ff" }]}>
            <Text style={[styles.summaryTitle, { color: "#3730a3" }]}>Claim #{claim.id} · {claim.claimType.replace(/_/g, " ")}</Text>
            <Text style={[styles.summaryText, { color: "#4338ca" }]}>Requested {formatMoney(claim.requestedAmount, currency ?? undefined)}</Text>
            <Text testID="claim-reason" style={[styles.summaryText, { color: "#4338ca" }]}>{claim.reason}</Text>
            {claim.responseDeadlineAt && <Text testID="claim-deadline" style={[styles.summaryText, { color: "#4338ca", fontFamily: "Inter_600SemiBold" }]}>Respond by {fmtDeadline(claim.responseDeadlineAt)}</Text>}
          </View>

          {(ownerNotes.length > 0 || ownerPhotos.length > 0) && (
            <View testID="owner-evidence" style={{ gap: 6 }}>
              <Text style={[styles.label, { color: colors.foreground }]}>The owner's evidence</Text>
              {ownerNotes.map((note, index) => <Text key={`${note}-${index}`} style={[styles.summaryText, { color: colors.foreground }]}>{note}</Text>)}
              {ownerPhotos.length > 0 && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photoRow}>
                  {ownerPhotos.map((url, index) => (
                    <Image key={`${url}-${index}`} testID={`owner-evidence-photo-${index}`} source={{ uri: photoUrl(url) }} style={styles.preview} accessibilityLabel={`Owner's photo ${index + 1}`} />
                  ))}
                </ScrollView>
              )}
            </View>
          )}

          <ConditionPhotosRow photos={conditionPhotos} color={colors.mutedForeground} testID="response-condition-photos" />

          <Text style={[styles.label, { color: colors.foreground }]}>Your response</Text>
          <TextInput testID="claim-response" multiline value={response} onChangeText={setResponse} placeholder="Tell us your side…" placeholderTextColor={colors.mutedForeground}
            style={[styles.input, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.background }]} />

          <Pressable testID="pick-response-photos" disabled={photos.length >= MAX_RESPONSE_PHOTOS || busy} onPress={pickPhotos}
            style={[styles.photoButton, { borderColor: colors.border, opacity: photos.length >= MAX_RESPONSE_PHOTOS ? 0.5 : 1 }]}>
            <Feather name="image" size={16} color={colors.primary} />
            <Text style={{ color: colors.primary, fontFamily: "Inter_600SemiBold", fontSize: 13 }}>Add photos</Text>
          </Pressable>
          {photos.length > 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photoRow}>
              {photos.map((photo, index) => (
                <View key={`${photo.uri}-${index}`} style={styles.previewWrap}>
                  <Image source={{ uri: photo.uri }} style={styles.preview} />
                  <Pressable accessibilityLabel={`Remove response photo ${index + 1}`} onPress={() => setPhotos((current) => current.filter((_, i) => i !== index))} style={styles.removePhoto}>
                    <Feather name="x" size={13} color="#fff" />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          )}
          <Text style={[styles.help, { color: colors.mutedForeground }]}>Add up to {MAX_RESPONSE_PHOTOS} photos. ShareSwap sees them next to the owner's.</Text>
        </ScrollView>
        <View style={styles.buttons}>
          <Pressable onPress={onClose} style={[styles.button, { borderColor: colors.border }]}><Text style={{ color: colors.foreground, fontFamily: "Inter_500Medium" }}>Cancel</Text></Pressable>
          <Pressable testID="submit-claim-response" disabled={!response.trim() || busy} onPress={submit}
            style={[styles.button, { backgroundColor: "#4f46e5", borderColor: "#4f46e5", opacity: response.trim() && !busy ? 1 : 0.5 }]}>
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.submit}>Submit response</Text>}
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,.45)" },
  sheet: { position: "absolute", bottom: 0, left: 0, right: 0, maxHeight: "92%", borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 20, paddingTop: 12, gap: 8 },
  handle: { width: 36, height: 4, borderRadius: 2, alignSelf: "center" },
  title: { fontSize: 18, fontFamily: "Inter_700Bold" },
  sub: { fontSize: 13, lineHeight: 18 },
  form: { gap: 8, paddingTop: 4 },
  label: { fontSize: 13, fontFamily: "Inter_600SemiBold", marginTop: 4 },
  summary: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 3 },
  summaryTitle: { fontSize: 13, fontFamily: "Inter_600SemiBold", textTransform: "capitalize" },
  summaryText: { fontSize: 12, lineHeight: 17 },
  input: { borderWidth: 1, borderRadius: 9, padding: 10, fontSize: 13, minHeight: 90, textAlignVertical: "top" },
  help: { fontSize: 11, lineHeight: 16 },
  photoButton: { minHeight: 42, borderWidth: 1, borderRadius: 9, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 8 },
  photoRow: { gap: 8 },
  previewWrap: { position: "relative" },
  preview: { width: 72, height: 72, borderRadius: 8, backgroundColor: "#e5e7eb" },
  removePhoto: { position: "absolute", top: 3, right: 3, backgroundColor: "rgba(0,0,0,.65)", borderRadius: 10, padding: 3 },
  buttons: { flexDirection: "row", gap: 10, paddingTop: 6 },
  button: { flex: 1, minHeight: 46, borderRadius: 11, borderWidth: 1, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 6 },
  submit: { color: "#fff", fontFamily: "Inter_600SemiBold", fontSize: 14 },
});
