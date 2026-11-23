import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";

/** One photo in the strip: the local file shown at once, then "done" once the server has it (remoteId is what the server calls it). */
export interface AttachedPhoto {
  key: string;
  uri: string;
  status: "uploading" | "done" | "error";
  remoteId?: string | number;
  error?: string;
}

/** JPEG quality used for every camera and library pick. The pickers compress on device before anything is uploaded. */
const PICK_QUALITY = 0.6;

interface Options {
  max: number;
  /** Uploads one local file and answers the id the server gave it. */
  upload: (uri: string) => Promise<{ id: string | number }>;
  /** Called when a finished photo is removed (the condition photos delete it on the server; a report just forgets it). */
  removeRemote?: (id: string | number) => Promise<void>;
}

let counter = 0;

export function usePhotoAttachments({ max, upload, removeRemote }: Options) {
  const [photos, setPhotos] = useState<AttachedPhoto[]>([]);
  const photosRef = useRef<AttachedPhoto[]>([]);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const set = useCallback((next: AttachedPhoto[]) => {
    photosRef.current = next;
    if (mounted.current) setPhotos(next);
  }, []);

  const uploadOne = useCallback(async (photo: AttachedPhoto) => {
    try {
      const { id } = await upload(photo.uri);
      set(photosRef.current.map((p) => (p.key === photo.key ? { ...p, status: "done", remoteId: id } : p)));
    } catch (error: any) {
      set(photosRef.current.map((p) => (p.key === photo.key ? { ...p, status: "error", error: error?.message || "Upload failed" } : p)));
    }
  }, [upload, set]);

  const addAssets = useCallback((uris: string[]) => {
    const room = Math.max(0, max - photosRef.current.length);
    const added = uris.slice(0, room).map((uri): AttachedPhoto => ({ key: `p${++counter}`, uri, status: "uploading" }));
    if (!added.length) return;
    set([...photosRef.current, ...added]);
    added.forEach((photo) => { void uploadOne(photo); });
  }, [max, set, uploadOne]);

  const fromLibrary = useCallback(async () => {
    const room = max - photosRef.current.length;
    if (room <= 0) return;
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== "granted") {
      Alert.alert("Permission needed", "Allow photo access to attach photos.");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"], quality: PICK_QUALITY, allowsEditing: false, allowsMultipleSelection: room > 1, selectionLimit: room, exif: false,
    });
    if (!result.canceled) addAssets(result.assets.map((a) => a.uri));
  }, [max, addAssets]);

  const fromCamera = useCallback(async () => {
    if (photosRef.current.length >= max) return;
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== "granted") {
      Alert.alert("Permission needed", "Allow camera access to take photos.");
      return;
    }
    const result = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: PICK_QUALITY, allowsEditing: false, exif: false });
    if (!result.canceled && result.assets[0]) addAssets([result.assets[0].uri]);
  }, [max, addAssets]);

  const remove = useCallback((key: string) => {
    const photo = photosRef.current.find((p) => p.key === key);
    if (!photo || photo.status === "uploading") return;
    set(photosRef.current.filter((p) => p.key !== key));
    if (photo.status === "done" && photo.remoteId != null && removeRemote) void removeRemote(photo.remoteId).catch(() => {});
  }, [set, removeRemote]);

  const retry = useCallback((key: string) => {
    const photo = photosRef.current.find((p) => p.key === key);
    if (!photo) return;
    const next = { ...photo, status: "uploading" as const, error: undefined };
    set(photosRef.current.map((p) => (p.key === key ? next : p)));
    void uploadOne(next);
  }, [set, uploadOne]);

  const reset = useCallback(() => set([]), [set]);
  const uploading = photos.filter((p) => p.status === "uploading").length;
  return { photos, uploading, failed: photos.filter((p) => p.status === "error").length, fromLibrary, fromCamera, remove, retry, reset, setAll: set, full: photos.length >= max };
}

interface StripProps {
  photos: AttachedPhoto[];
  max: number;
  onCamera: () => void;
  onLibrary: () => void;
  onRemove: (key: string) => void;
  onRetry: (key: string) => void;
  disabled?: boolean;
}

/** Thumbnails with remove buttons and per-photo upload state, plus the camera and library buttons. */
export function PhotoStrip({ photos, max, onCamera, onLibrary, onRemove, onRetry, disabled }: StripProps) {
  const colors = useColors();
  const uploading = photos.filter((p) => p.status === "uploading").length;
  const done = photos.filter((p) => p.status === "done").length;
  return (
    <View style={{ gap: 8 }}>
      {photos.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
          {photos.map((p) => (
            <View key={p.key} style={ss.thumbWrap}>
              <Image source={{ uri: p.uri }} style={[ss.thumb, { backgroundColor: colors.muted }]} />
              {p.status === "uploading" && (
                <View style={ss.overlay}><ActivityIndicator color="#fff" /></View>
              )}
              {p.status === "error" && (
                <Pressable style={[ss.overlay, { backgroundColor: "rgba(185,28,28,0.75)" }]} onPress={() => onRetry(p.key)} accessibilityLabel="Retry upload">
                  <Feather name="refresh-cw" size={18} color="#fff" />
                  <Text style={ss.overlayText}>Retry</Text>
                </Pressable>
              )}
              {p.status !== "uploading" && (
                <Pressable style={ss.remove} onPress={() => onRemove(p.key)} disabled={disabled} accessibilityLabel="Remove photo" hitSlop={8}>
                  <Feather name="x" size={12} color="#fff" />
                </Pressable>
              )}
            </View>
          ))}
        </ScrollView>
      )}
      {uploading > 0 && (
        <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>
          Uploading {done + 1 > photos.length ? photos.length : done + 1} of {photos.length}…
        </Text>
      )}
      {photos.length < max && (
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Pressable style={[ss.addBtn, { borderColor: colors.border }]} onPress={onCamera} disabled={disabled}>
            <Feather name="camera" size={14} color={colors.foreground} />
            <Text style={[ss.addTxt, { color: colors.foreground }]}>Take photo</Text>
          </Pressable>
          <Pressable style={[ss.addBtn, { borderColor: colors.border }]} onPress={onLibrary} disabled={disabled}>
            <Feather name="image" size={14} color={colors.foreground} />
            <Text style={[ss.addTxt, { color: colors.foreground }]}>Choose photos</Text>
          </Pressable>
        </View>
      )}
      <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>{photos.length} of {max} photos</Text>
    </View>
  );
}

const ss = StyleSheet.create({
  thumbWrap: { width: 72, height: 72 },
  thumb: { width: 72, height: 72, borderRadius: 8 },
  overlay: { ...StyleSheet.absoluteFillObject, borderRadius: 8, backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", justifyContent: "center", gap: 2 },
  overlayText: { color: "#fff", fontSize: 10 },
  remove: { position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: 10, backgroundColor: "#111827", alignItems: "center", justifyContent: "center" },
  addBtn: { flex: 1, flexDirection: "row", gap: 6, borderWidth: 1, borderRadius: 10, paddingVertical: 10, alignItems: "center", justifyContent: "center" },
  addTxt: { fontSize: 13, fontFamily: "Inter_500Medium" },
});
