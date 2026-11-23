import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { apiPost } from "@/lib/api";
import {
  REPORT_DETAILS_MAX,
  REPORT_DETAILS_MIN,
  REPORT_PHOTOS_MAX,
  ReportReason,
  uploadLocalPhoto,
} from "@/lib/problemReports";
import { PhotoStrip, usePhotoAttachments } from "@/components/PhotoAttachments";

interface Props {
  visible: boolean;
  /** Cancel, or the sheet's own close once it is done. Nothing is created by closing. */
  onClose: () => void;
  /** The report was saved. The parent closes the sheet and shows "Dispute opened" once the close has finished. */
  onSubmitted: (result: { joined: boolean }) => void;
  requestId: number;
  /** One shared form: what differs per type and stage is only this list (it comes from the server). */
  reasons: ReportReason[];
  /** swap | loan | rental, for the confirmation text. */
  noun: string;
  /** "report" opens the dispute; "respond" adds this person's side to the one already open. */
  mode?: "report" | "respond";
}

/**
 * "Report a problem": reason (required), details (required, 10+ characters), up to 5 photos, then a confirmation step. Nothing is
 * created until "Submit report". Cancel closes without a trace; "Go back" from the confirmation keeps everything typed and uploaded.
 * Both steps live in this one Modal, so no modal opens while another is closing.
 */
export function ProblemReportSheet({ visible, onClose, onSubmitted, requestId, reasons, noun, mode = "report" }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [reason, setReason] = useState<string | null>(null);
  const [details, setDetails] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const upload = useCallback((uri: string) => uploadLocalPhoto(`/api/requests/${requestId}/problem-report/photos`, uri), [requestId]);
  const attachments = usePhotoAttachments({ max: REPORT_PHOTOS_MAX, upload });
  const { reset } = attachments;

  // A fresh form every time the sheet opens.
  useEffect(() => {
    if (!visible) return;
    setStep("form");
    setReason(null);
    setDetails("");
    setError(null);
    setSubmitting(false);
    submittingRef.current = false;
    reset();
  }, [visible, reset]);

  const picked = reasons.find((r) => r.key === reason) ?? null;
  const detailsOk = details.trim().length >= REPORT_DETAILS_MIN;
  const uploadsBusy = attachments.uploading > 0;
  const canContinue = !!picked && detailsOk && !uploadsBusy && attachments.failed === 0 && !submitting;
  const respond = mode === "respond";

  const submit = async () => {
    if (submittingRef.current || !picked) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const result = await apiPost<{ joined?: boolean }>(`/api/requests/${requestId}/problem-report`, {
        reason: picked.key,
        details: details.trim(),
        photoIds: attachments.photos.filter((p) => p.status === "done").map((p) => String(p.remoteId)),
      });
      onSubmitted({ joined: !!result?.joined });
    } catch (err: any) {
      // Keep the form exactly as it is so nothing has to be typed or uploaded again.
      setError(err?.message || "We couldn't submit your report. Please try again.");
      setStep("form");
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={submitting ? () => {} : onClose}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <Pressable style={ss.backdrop} onPress={submitting ? undefined : onClose} />
        <View style={[ss.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 16 }]}>
          <View style={[ss.handle, { backgroundColor: colors.border }]} />

          {step === "confirm" ? (
            <View style={{ gap: 12 }}>
              <Text style={[ss.title, { color: colors.foreground }]}>Submit report?</Text>
              <Text style={[ss.body, { color: colors.mutedForeground }]}>
                {respond
                  ? "This adds your side to the report. Both sides will be reviewed."
                  : `This will pause this ${noun} until both sides are reviewed.`}
              </Text>
              <View style={[ss.summary, { borderColor: colors.border, backgroundColor: colors.muted }]}>
                <Text style={{ color: colors.foreground, fontFamily: "Inter_600SemiBold", fontSize: 13 }}>{picked?.label}</Text>
                <Text style={{ color: colors.mutedForeground, fontSize: 13 }} numberOfLines={4}>{details.trim()}</Text>
                {attachments.photos.length > 0 && (
                  <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>
                    {attachments.photos.length} photo{attachments.photos.length === 1 ? "" : "s"} attached
                  </Text>
                )}
              </View>
              {error && <Text style={ss.error}>{error}</Text>}
              <View style={ss.btnRow}>
                <Pressable style={[ss.btn, { flex: 1, borderColor: colors.border }]} onPress={() => setStep("form")} disabled={submitting}>
                  <Text style={[ss.btnTxt, { color: colors.foreground }]}>Go back</Text>
                </Pressable>
                <Pressable
                  testID="submit-report"
                  style={[ss.btn, { flex: 1, backgroundColor: "#ef4444", borderColor: "#ef4444", opacity: submitting ? 0.7 : 1 }]}
                  onPress={submit}
                  disabled={submitting}
                >
                  {submitting ? <ActivityIndicator color="#fff" /> : <Text style={[ss.btnTxt, { color: "#fff" }]}>Submit report</Text>}
                </Pressable>
              </View>
            </View>
          ) : (
            <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 620 }} contentContainerStyle={{ gap: 12 }}>
              <Text style={[ss.title, { color: colors.foreground }]}>{respond ? "Add your side" : "Report a problem"}</Text>
              <Text style={[ss.label, { color: colors.foreground }]}>What went wrong?</Text>
              <View style={{ gap: 6 }}>
                {reasons.map((r) => {
                  const on = r.key === reason;
                  return (
                    <Pressable
                      key={r.key}
                      onPress={() => setReason(r.key)}
                      style={[ss.reasonRow, { borderColor: on ? "#ef4444" : colors.border, backgroundColor: on ? "#fef2f2" : "transparent" }]}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: on }}
                    >
                      <View style={[ss.radio, { borderColor: on ? "#ef4444" : colors.border }]}>{on && <View style={ss.radioDot} />}</View>
                      <Text style={{ color: on ? "#991b1b" : colors.foreground, fontSize: 14, flex: 1 }}>{r.label}</Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={[ss.label, { color: colors.foreground }]}>Details</Text>
              <TextInput
                value={details}
                onChangeText={setDetails}
                placeholder="Tell us what happened"
                placeholderTextColor={colors.mutedForeground}
                multiline
                maxLength={REPORT_DETAILS_MAX}
                style={[ss.input, { borderColor: colors.border, color: colors.foreground, backgroundColor: colors.background }]}
                textAlignVertical="top"
              />
              {details.length > 0 && !detailsOk && (
                <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Add a little more (at least {REPORT_DETAILS_MIN} characters).</Text>
              )}

              <Text style={[ss.label, { color: colors.foreground }]}>Photos (optional)</Text>
              {picked?.photosHelp && <Text style={{ color: "#b45309", fontSize: 12 }}>Photos help us resolve this faster.</Text>}
              <PhotoStrip
                photos={attachments.photos}
                max={REPORT_PHOTOS_MAX}
                onCamera={attachments.fromCamera}
                onLibrary={attachments.fromLibrary}
                onRemove={attachments.remove}
                onRetry={attachments.retry}
              />
              {attachments.failed > 0 && <Text style={ss.error}>A photo didn't upload. Tap it to retry, or remove it.</Text>}
              {error && <Text style={ss.error}>{error}</Text>}

              <View style={ss.btnRow}>
                <Pressable style={[ss.btn, { flex: 1, borderColor: colors.border }]} onPress={onClose}>
                  <Text style={[ss.btnTxt, { color: colors.foreground }]}>Cancel</Text>
                </Pressable>
                <Pressable
                  testID="continue-report"
                  style={[ss.btn, { flex: 1, backgroundColor: "#ef4444", borderColor: "#ef4444", opacity: canContinue ? 1 : 0.4 }]}
                  onPress={() => { setError(null); setStep("confirm"); }}
                  disabled={!canContinue}
                >
                  {uploadsBusy ? <ActivityIndicator color="#fff" /> : <Text style={[ss.btnTxt, { color: "#fff" }]}>Continue</Text>}
                </Pressable>
              </View>
            </ScrollView>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const ss = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)" },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 12 },
  handle: { width: 36, height: 4, borderRadius: 2, alignSelf: "center", marginBottom: 12 },
  title: { fontSize: 17, fontFamily: "Inter_600SemiBold" },
  body: { fontSize: 14, lineHeight: 20 },
  label: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  reasonRow: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 10, paddingVertical: 11, paddingHorizontal: 12 },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  radioDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#ef4444" },
  input: { minHeight: 96, borderWidth: 1, borderRadius: 10, padding: 12, fontSize: 14 },
  summary: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 4 },
  error: { color: "#b91c1c", fontSize: 13 },
  btnRow: { flexDirection: "row", gap: 10, marginTop: 4 },
  btn: { borderWidth: 1, borderRadius: 10, paddingVertical: 13, alignItems: "center", justifyContent: "center" },
  btnTxt: { fontSize: 14, fontFamily: "Inter_500Medium" },
});
