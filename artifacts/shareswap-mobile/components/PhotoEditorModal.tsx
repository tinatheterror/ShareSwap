import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, Modal, PanResponder, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Feather } from "@expo/vector-icons";
import * as ImageManipulator from "expo-image-manipulator";
import { useColors } from "@/hooks/useColors";
import {
  clampImage, fitFrame, imageRect, moveFrame, pinchTransform, resizeFrame, toCropPixels, visibleBounds,
  type Corner, type Pt, type Rect,
} from "@/lib/cropGeometry";

export interface EditablePhoto {
  uri: string;
  width: number;
  height: number;
}

/** Crop shapes offered. `null` keeps the whole photo. The crop is centred on the photo. */
const RATIOS: { label: string; value: number | null }[] = [
  { label: "Original", value: null },
  { label: "Square", value: 1 },
  { label: "4:3", value: 4 / 3 },
  { label: "3:4", value: 3 / 4 },
  { label: "16:9", value: 16 / 9 },
];

/** The largest centred box of the given shape that fits in width x height. */
export function centredCrop(width: number, height: number, ratio: number | null) {
  if (!ratio) return { originX: 0, originY: 0, width, height };
  let w = width;
  let h = Math.round(w / ratio);
  if (h > height) {
    h = height;
    w = Math.round(h * ratio);
  }
  return { originX: Math.round((width - w) / 2), originY: Math.round((height - h) / 2), width: w, height: h };
}

interface Props {
  photo: EditablePhoto | null;
  onCancel: () => void;
  /** Called with the edited file (JPEG, base64 included so it can replace the picked asset). */
  onSave: (edited: EditablePhoto & { base64?: string }) => void;
}

const HANDLE_HIT = 32;
const HANDLE_SIZE = 22;
const CORNERS: Corner[] = ["tl", "tr", "bl", "br"];

function cornerPoint(f: Rect, c: Corner): Pt {
  return { x: c === "tl" || c === "bl" ? f.x : f.x + f.w, y: c === "tl" || c === "tr" ? f.y : f.y + f.h };
}

function touchInfo(touches: readonly { locationX: number; locationY: number }[]) {
  const a = touches[0];
  const b = touches[1];
  return {
    mid: { x: (a.locationX + b.locationX) / 2, y: (a.locationY + b.locationY) / 2 },
    dist: Math.hypot(a.locationX - b.locationX, a.locationY - b.locationY),
  };
}

type Mode = "none" | "pan" | "move" | "pinch" | { resize: Corner };

/**
 * Rotate and crop one listing photo, the mobile counterpart of the web photo editor.
 * Drag inside the frame to move it, drag a corner to resize it, drag outside it to reposition the
 * photo, and pinch to zoom the photo.
 */
export function PhotoEditorModal({ photo, onCancel, onSave }: Props) {
  const colors = useColors();
  const { width: screenW, height: screenH } = useWindowDimensions();
  const view = { w: screenW - 32, h: Math.max(200, screenH * 0.5) };

  const [working, setWorking] = useState<EditablePhoto | null>(photo);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Pt>({ x: 0, y: 0 });
  const [frame, setFrame] = useState<Rect>({ x: 0, y: 0, w: 0, h: 0 });
  const [ratio, setRatio] = useState<number | null>(null);
  const [chip, setChip] = useState("Original");
  const [busy, setBusy] = useState(false);

  // Latest values for the gesture handlers (the responder is created once).
  const live = useRef({ view, img: { w: 1, h: 1 }, zoom, pan, frame, ratio, chip });
  live.current.view = view;
  if (working) live.current.img = { w: working.width, h: working.height };

  function commit(next: { zoom?: number; pan?: Pt; frame?: Rect; ratio?: number | null; chip?: string }) {
    const l = live.current;
    if (next.zoom !== undefined) { l.zoom = next.zoom; setZoom(next.zoom); }
    if (next.pan !== undefined) { l.pan = next.pan; setPan(next.pan); }
    if (next.frame !== undefined) { l.frame = next.frame; setFrame(next.frame); }
    if (next.ratio !== undefined) { l.ratio = next.ratio; setRatio(next.ratio); }
    if (next.chip !== undefined) { l.chip = next.chip; setChip(next.chip); }
  }

  function reset(p: EditablePhoto) {
    const v = live.current.view;
    const img = { w: p.width, h: p.height };
    live.current.img = img;
    setWorking(p);
    commit({ zoom: 1, pan: { x: 0, y: 0 }, ratio: null, chip: "Original", frame: fitFrame(visibleBounds(v, imageRect(v, img, 1, { x: 0, y: 0 })), null) });
  }

  useEffect(() => {
    if (photo) reset(photo);
    else setWorking(null);
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo]);

  const gesture = useRef<{ mode: Mode; start: { frame: Rect; zoom: number; pan: Pt }; pinch?: { zoom: number; pan: Pt; mid: Pt; dist: number } }>({
    mode: "none",
    start: { frame: { x: 0, y: 0, w: 0, h: 0 }, zoom: 1, pan: { x: 0, y: 0 } },
  });

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (evt) => {
        const l = live.current;
        const g = gesture.current;
        g.start = { frame: l.frame, zoom: l.zoom, pan: l.pan };
        const touches = evt.nativeEvent.touches;
        if (touches.length >= 2) {
          g.mode = "pinch";
          g.pinch = { zoom: l.zoom, pan: l.pan, ...touchInfo(touches) };
          return;
        }
        const x = evt.nativeEvent.locationX;
        const y = evt.nativeEvent.locationY;
        const hit = CORNERS.find((c) => {
          const p = cornerPoint(l.frame, c);
          return Math.hypot(p.x - x, p.y - y) <= HANDLE_HIT;
        });
        if (hit) g.mode = { resize: hit };
        else if (x >= l.frame.x && x <= l.frame.x + l.frame.w && y >= l.frame.y && y <= l.frame.y + l.frame.h) g.mode = "move";
        else g.mode = "pan";
      },
      onPanResponderMove: (evt, gs) => {
        const l = live.current;
        const g = gesture.current;
        const touches = evt.nativeEvent.touches;
        const photoRect = (z: number, p: Pt) => imageRect(l.view, l.img, z, p);

        if (touches.length >= 2) {
          if (g.mode !== "pinch" || !g.pinch) {
            g.mode = "pinch";
            g.pinch = { zoom: l.zoom, pan: l.pan, ...touchInfo(touches) };
          }
          const now = touchInfo(touches);
          const t = pinchTransform(l.view, g.pinch, now.mid, now.dist);
          const c = clampImage(l.view, l.img, t.zoom, t.pan, l.frame);
          commit({ zoom: c.zoom, pan: c.pan });
          return;
        }
        if (g.mode === "pinch" || g.mode === "none") return; // a finger lifted mid-pinch: wait for a fresh touch

        if (g.mode === "pan") {
          const c = clampImage(l.view, l.img, g.start.zoom, { x: g.start.pan.x + gs.dx, y: g.start.pan.y + gs.dy }, l.frame);
          commit({ zoom: c.zoom, pan: c.pan });
          return;
        }
        const bounds = visibleBounds(l.view, photoRect(l.zoom, l.pan));
        if (g.mode === "move") {
          commit({ frame: moveFrame(g.start.frame, gs.dx, gs.dy, bounds) });
        } else {
          commit({ frame: resizeFrame(g.start.frame, g.mode.resize, gs.dx, gs.dy, l.ratio, bounds) });
          if (!l.ratio && l.chip === "Original") commit({ chip: "Free" });
        }
      },
      onPanResponderRelease: () => { gesture.current.mode = "none"; },
      onPanResponderTerminate: () => { gesture.current.mode = "none"; },
    }),
  ).current;

  if (!photo || !working) return null;

  const img = { w: working.width, h: working.height };
  const photoRect = imageRect(view, img, zoom, pan);
  const bounds = visibleBounds(view, photoRect);

  function pickShape(label: string, value: number | null, lock: boolean) {
    const l = live.current;
    const b = visibleBounds(l.view, imageRect(l.view, l.img, l.zoom, l.pan));
    if (lock) commit({ frame: fitFrame(b, value), ratio: value, chip: label });
    else if (label === "Original") commit({ frame: fitFrame(b, null), ratio: null, chip: label });
    else commit({ ratio: null, chip: label });
  }

  async function rotate(degrees: number) {
    if (busy || !working) return;
    setBusy(true);
    try {
      const out = await ImageManipulator.manipulateAsync(working.uri, [{ rotate: degrees }], { format: ImageManipulator.SaveFormat.JPEG, compress: 0.9 });
      reset({ uri: out.uri, width: out.width, height: out.height });
    } catch {
      Alert.alert("Couldn't rotate", "Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (busy || !working) return;
    setBusy(true);
    try {
      const crop = toCropPixels(frame, photoRect, img);
      const whole = crop.originX === 0 && crop.originY === 0 && crop.width >= img.w - 1 && crop.height >= img.h - 1;
      const out = await ImageManipulator.manipulateAsync(working.uri, whole ? [] : [{ crop }], {
        format: ImageManipulator.SaveFormat.JPEG,
        compress: 0.6,
        base64: true,
      });
      onSave({ uri: out.uri, width: out.width, height: out.height, base64: out.base64 });
    } catch {
      Alert.alert("Couldn't save", "Please try again.");
      setBusy(false);
    }
  }

  const shapes: { label: string; value: number | null; lock: boolean }[] = [
    ...RATIOS.map((r) => ({ label: r.label, value: r.value, lock: r.value !== null })),
    { label: "Free", value: null, lock: false },
  ];
  const dims = [
    { left: 0, top: 0, width: view.w, height: frame.y },
    { left: 0, top: frame.y + frame.h, width: view.w, height: view.h - (frame.y + frame.h) },
    { left: 0, top: frame.y, width: frame.x, height: frame.h },
    { left: frame.x + frame.w, top: frame.y, width: view.w - (frame.x + frame.w), height: frame.h },
  ];

  return (
    <Modal visible animationType="slide" onRequestClose={onCancel}>
      <View style={[s.screen, { backgroundColor: colors.background }]}>
        <Text style={[s.title, { color: colors.foreground }]}>Edit photo</Text>
        <Text style={[s.hint, { color: colors.mutedForeground }]}>
          Drag the corners to resize the crop, drag inside it to move it. Pinch or drag the photo to zoom and reposition.
        </Text>

        <View style={s.stage}>
          <View style={[s.viewport, { width: view.w, height: view.h }]} {...responder.panHandlers}>
            <Image
              pointerEvents="none"
              source={{ uri: working.uri }}
              style={{ position: "absolute", left: photoRect.x, top: photoRect.y, width: photoRect.w, height: photoRect.h }}
              resizeMode="stretch"
            />
            {dims.map((d, i) => (
              <View key={i} pointerEvents="none" style={{ position: "absolute", backgroundColor: "rgba(0,0,0,0.6)", ...d }} />
            ))}
            <View
              pointerEvents="none"
              style={{ position: "absolute", left: frame.x, top: frame.y, width: frame.w, height: frame.h, borderWidth: 3, borderColor: colors.primary }}
            >
              {[1, 2].map((n) => (
                <React.Fragment key={n}>
                  <View style={{ position: "absolute", left: (frame.w * n) / 3, top: 0, bottom: 0, width: StyleSheet.hairlineWidth, backgroundColor: "rgba(255,255,255,0.5)" }} />
                  <View style={{ position: "absolute", top: (frame.h * n) / 3, left: 0, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: "rgba(255,255,255,0.5)" }} />
                </React.Fragment>
              ))}
            </View>
            {CORNERS.map((c) => {
              const p = cornerPoint(frame, c);
              return (
                <View
                  key={c}
                  pointerEvents="none"
                  style={{ position: "absolute", left: p.x - HANDLE_SIZE / 2, top: p.y - HANDLE_SIZE / 2, width: HANDLE_SIZE, height: HANDLE_SIZE, borderRadius: 6, backgroundColor: "#fff", borderWidth: 3, borderColor: colors.primary }}
                />
              );
            })}
            {busy ? (
              <View pointerEvents="none" style={[StyleSheet.absoluteFill, s.busy]}>
                <ActivityIndicator color="#fff" />
              </View>
            ) : null}
          </View>
        </View>

        <View style={s.row}>
          <Pressable style={[s.tool, { borderColor: colors.border }]} onPress={() => rotate(-90)} accessibilityLabel="Rotate left">
            <Feather name="rotate-ccw" size={16} color={colors.foreground} />
            <Text style={{ color: colors.foreground }}>Rotate Left</Text>
          </Pressable>
          <Pressable style={[s.tool, { borderColor: colors.border }]} onPress={() => rotate(90)} accessibilityLabel="Rotate right">
            <Feather name="rotate-cw" size={16} color={colors.foreground} />
            <Text style={{ color: colors.foreground }}>Rotate Right</Text>
          </Pressable>
        </View>

        <View style={s.row}>
          {shapes.map((r) => {
            const active = r.label === chip;
            return (
              <Pressable
                key={r.label}
                onPress={() => pickShape(r.label, r.value, r.lock)}
                accessibilityState={{ selected: active }}
                style={[s.chip, { borderWidth: 2, borderColor: active ? colors.primary : colors.border, backgroundColor: active ? colors.primary : "transparent" }]}
              >
                {active ? <Feather name="check" size={14} color="#fff" /> : null}
                <Text style={{ color: active ? "#fff" : colors.mutedForeground, fontSize: 13, fontWeight: active ? "700" : "400" }}>{r.label}</Text>
              </Pressable>
            );
          })}
        </View>

        <View style={s.row}>
          <Pressable style={[s.action, { borderColor: colors.border }]} onPress={onCancel}>
            <Text style={{ color: colors.foreground }}>Cancel</Text>
          </Pressable>
          <Pressable style={[s.action, { backgroundColor: colors.primary, borderColor: colors.primary }]} onPress={save}>
            <Text style={{ color: "#fff", fontWeight: "600" }}>Save</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, padding: 16, paddingTop: 56, gap: 14 },
  title: { fontSize: 20, fontWeight: "700" },
  hint: { fontSize: 13 },
  stage: { alignItems: "center", justifyContent: "center", paddingVertical: 8 },
  viewport: { overflow: "hidden", backgroundColor: "#111", borderRadius: 4 },
  busy: { backgroundColor: "rgba(0,0,0,0.4)", alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" },
  tool: { flexDirection: "row", gap: 6, alignItems: "center", borderWidth: 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14 },
  chip: { flexDirection: "row", gap: 4, alignItems: "center", borderWidth: 1, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 12 },
  action: { flex: 1, alignItems: "center", borderWidth: 1, borderRadius: 10, paddingVertical: 12 },
});
