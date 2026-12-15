import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { apiDelete, apiGet, photoUrl } from "@/lib/api";
import { formatPhotoTime, otherPhotosHeading } from "@/lib/conditionPhotoCopy";
import { uploadLocalPhoto } from "@/lib/conditionPhotos";
import { AttachedPhoto, PhotoStrip, PhotoThumb, usePhotoAttachments } from "@/components/PhotoAttachments";

interface Props {
  visible: boolean;
  onClose: () => void;
  requestId: number;
}

interface ListedPhoto {
  id: number;
  url: string;
  mine: boolean;
  by: "owner" | "requester";
  at?: string | null;
}

interface Listing {
  canAdd: boolean;
  max: number;
  requestType?: string | null;
  photos: ListedPhoto[];
}

/**
 * Optional "Add condition photos" step at pickup of a borrow or rental (up to 5 each). Each photo is saved as it is added, as the
 * "before" record on the request; reviewers see them next to any return dispute. Skipping costs nothing. The sheet shows both people's
 * photos: yours (editable while pickup is open) and the other person's (view-only, tap to enlarge), each with the date and time added.
 */
export function ConditionPhotosSheet({ visible, onClose, requestId }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [listing, setListing] = useState<Listing | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [enlarged, setEnlarged] = useState<ListedPhoto | null>(null);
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
        // The server's private-file path has no host: it must go through photoUrl or the image has nowhere to load from.
        const mine: AttachedPhoto[] = data.photos.filter((p) => p.mine).map((p) => ({ key: `r${p.id}`, uri: photoUrl(p.url) ?? p.url, status: "done", remoteId: p.id, at: p.at ?? null }));
        setAll(mine);
      })
      .catch((e: any) => { if (!cancelled) setLoadError(e?.message || "Could not load the photos"); });
    return () => { cancelled = true; };
  }, [visible, requestId, setAll]);

  const theirs = listing ? listing.photos.filter((p) => !p.mine) : [];
  const mineReadOnly = listing && !listing.canAdd ? listing.photos.filter((p) => p.mine) : [];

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
        {listing && (
          <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ gap: 14 }}>
            {listing.canAdd ? (
              <View style={{ gap: 6 }}>
                <Text style={[ss.heading, { color: colors.foreground }]}>Your photos</Text>
                <PhotoStrip
                  photos={attachments.photos}
                  max={max}
                  onCamera={attachments.fromCamera}
                  onLibrary={attachments.fromLibrary}
                  onRemove={attachments.remove}
                  onRetry={attachments.retry}
                />
              </View>
            ) : mineReadOnly.length > 0 ? (
              <ViewOnlyPhotos heading="Your photos" photos={mineReadOnly} onOpen={setEnlarged} />
            ) : null}
            {theirs.length > 0 && (
              <ViewOnlyPhotos heading={otherPhotosHeading(theirs[0].by, listing.requestType)} photos={theirs} onOpen={setEnlarged} />
            )}
          </ScrollView>
        )}
        <Pressable style={[ss.btn, { borderColor: colors.border }]} onPress={onClose} disabled={attachments.uploading > 0}>
          <Text style={[ss.btnTxt, { color: colors.foreground }]}>{attachments.uploading > 0 ? "Uploading…" : "Done"}</Text>
        </Pressable>
      </View>
      <Modal visible={!!enlarged} transparent animationType="fade" onRequestClose={() => setEnlarged(null)}>
        <Pressable style={ss.lightbox} onPress={() => setEnlarged(null)} accessibilityLabel="Close photo" testID="condition-photo-lightbox">
          {enlarged && <Image source={{ uri: photoUrl(enlarged.url) }} style={ss.big} resizeMode="contain" testID="condition-photo-enlarged" />}
          {enlarged && formatPhotoTime(enlarged.at) && <Text style={ss.bigTime}>{formatPhotoTime(enlarged.at)}</Text>}
        </Pressable>
      </Modal>
    </Modal>
  );
}

/** A labelled, read-only row of photos: tap one to enlarge it. The date and time it was added sits under each. */
export function ViewOnlyPhotos({ heading, photos, onOpen }: { heading: string; photos: ListedPhoto[]; onOpen: (photo: ListedPhoto) => void }) {
  const colors = useColors();
  return (
    <View style={{ gap: 6 }} testID="view-only-photos">
      <Text style={[ss.heading, { color: colors.foreground }]}>{heading}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 2 }}>
        {photos.map((p) => (
          <View key={p.id} style={{ width: 84 }}>
            <PhotoThumb uri={photoUrl(p.url)} onPress={() => onOpen(p)} label={`${heading}: enlarge photo`} />
            {formatPhotoTime(p.at) && <Text testID="photo-time" style={[ss.time, { color: colors.mutedForeground }]}>{formatPhotoTime(p.at)}</Text>}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const ss = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)" },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 12, gap: 12 },
  handle: { width: 36, height: 4, borderRadius: 2, alignSelf: "center", marginBottom: 4 },
  title: { fontSize: 17, fontFamily: "Inter_600SemiBold" },
  heading: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  time: { fontSize: 10, lineHeight: 13, marginTop: 3, fontFamily: "Inter_400Regular" },
  btn: { borderWidth: 1, borderRadius: 10, paddingVertical: 13, alignItems: "center", justifyContent: "center" },
  btnTxt: { fontSize: 14, fontFamily: "Inter_500Medium" },
  lightbox: { flex: 1, backgroundColor: "rgba(0,0,0,0.9)", alignItems: "center", justifyContent: "center", padding: 16 },
  big: { width: "100%", height: "80%" },
  bigTime: { color: "#fff", fontSize: 12, marginTop: 8 },
});
