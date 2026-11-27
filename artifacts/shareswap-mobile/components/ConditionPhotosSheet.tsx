import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { apiDelete, apiGet } from "@/lib/api";
import { uploadLocalPhoto } from "@/lib/conditionPhotos";
import { AttachedPhoto, PhotoStrip, usePhotoAttachments } from "@/components/PhotoAttachments";

interface Props {
  visible: boolean;
  onClose: () => void;
  requestId: number;
}

interface Listing {
  canAdd: boolean;
  max: number;
  photos: { id: number; url: string; mine: boolean }[];
}

/**
 * Optional "Add condition photos" step at pickup of a borrow or rental (up to 5 each). Each photo is saved as it is added, as the
 * "before" record on the request; reviewers see them next to any return dispute. Skipping costs nothing.
 */
export function ConditionPhotosSheet({ visible, onClose, requestId }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [listing, setListing] = useState<Listing | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const max = listing?.max ?? 5;

  const upload = useCallback((uri: string) => uploadLocalPhoto(`/api/requests/${requestId}/condition-photos`, uri), [requestId]);
  const removeRemote = useCallback(async (id: string | number) => { await apiDelete(`/api/requests/${requestId}/condition-photos/${id}`); }, [requestId]);
  const attachments = usePhotoAttachments({ max, upload, removeRemote });
  const { setAll } = attachments;

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setLoadError(null);
    setListing(null);
    apiGet<Listing>(`/api/requests/${requestId}/condition-photos`)
      .then((data) => {
        if (cancelled) return;
        setListing(data);
        const mine: AttachedPhoto[] = data.photos.filter((p) => p.mine).map((p) => ({ key: `r${p.id}`, uri: p.url, status: "done", remoteId: p.id }));
        setAll(mine);
      })
      .catch((e: any) => { if (!cancelled) setLoadError(e?.message || "Could not load the photos"); });
    return () => { cancelled = true; };
  }, [visible, requestId, setAll]);

  const theirs = listing ? listing.photos.filter((p) => !p.mine).length : 0;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={ss.backdrop} onPress={onClose} />
      <View style={[ss.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 20 }]}>
        <View style={[ss.handle, { backgroundColor: colors.border }]} />
        <Text style={[ss.title, { color: colors.foreground }]}>Add condition photos</Text>
        <Text style={{ color: colors.mutedForeground, fontSize: 13, lineHeight: 18 }}>
          Optional. Photos of the item as it is at pickup are kept with this request, so everyone can see what condition it was in. Up to {max} photos each.
        </Text>
        {!listing && !loadError && <ActivityIndicator color={colors.primary} />}
        {loadError && <Text style={{ color: "#b91c1c", fontSize: 13 }}>{loadError}</Text>}
        {listing && !listing.canAdd && (
          <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>Photos can no longer be added to this request.</Text>
        )}
        {listing && listing.canAdd && (
          <PhotoStrip
            photos={attachments.photos}
            max={max}
            onCamera={attachments.fromCamera}
            onLibrary={attachments.fromLibrary}
            onRemove={attachments.remove}
            onRetry={attachments.retry}
          />
        )}
        {theirs > 0 && (
          <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>The other person added {theirs} photo{theirs === 1 ? "" : "s"}.</Text>
        )}
        <Pressable style={[ss.btn, { borderColor: colors.border }]} onPress={onClose} disabled={attachments.uploading > 0}>
          <Text style={[ss.btnTxt, { color: colors.foreground }]}>{attachments.uploading > 0 ? "Uploading…" : "Done"}</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const ss = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)" },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 12, gap: 12 },
  handle: { width: 36, height: 4, borderRadius: 2, alignSelf: "center", marginBottom: 4 },
  title: { fontSize: 17, fontFamily: "Inter_600SemiBold" },
  btn: { borderWidth: 1, borderRadius: 10, paddingVertical: 13, alignItems: "center", justifyContent: "center" },
  btnTxt: { fontSize: 14, fontFamily: "Inter_500Medium" },
});
