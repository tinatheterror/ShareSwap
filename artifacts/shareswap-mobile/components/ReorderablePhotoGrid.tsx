import React, { useEffect, useRef, useState } from "react";
import { Animated, Image, PanResponder, Pressable, StyleSheet, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useColors } from "@/hooks/useColors";
import { dropIndex, shiftedIndex, slotPosition } from "@/lib/photoReorder";

export interface GridPhoto {
  key: string;
  uri: string;
}

const SIZE = 64;
const GAP = 10;

interface Props {
  photos: GridPhoto[];
  /** Rendered in the slot after the last photo (e.g. the "add photo" button). */
  trailing?: React.ReactNode;
  onReorder: (from: number, to: number) => void;
  onEdit: (index: number) => void;
  onRemove: (index: number) => void;
  /** True while a photo is being dragged, so the parent can lock its scrolling. */
  onDragActive?: (active: boolean) => void;
}

/**
 * A wrapping grid of photo thumbnails. Press and hold a photo, then drag it to a new place; the
 * others slide out of the way. A quick tap edits the photo, the ✕ removes it.
 */
export function ReorderablePhotoGrid({ photos, trailing, onReorder, onEdit, onRemove, onDragActive }: Props) {
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const cols = Math.max(1, Math.floor((width + GAP) / (SIZE + GAP)) || 1);
  const slots = photos.length + (trailing ? 1 : 0);
  const rows = Math.ceil(slots / cols);

  return (
    <View
      style={{ height: rows * (SIZE + GAP) - GAP, alignSelf: "stretch" }}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      {photos.map((p, i) => (
        <Thumb
          key={p.key}
          photo={p}
          index={i}
          count={photos.length}
          cols={cols}
          shown={drag && drag.from !== i ? shiftedIndex(i, drag.from, drag.to) : i}
          dragging={drag?.from === i}
          onHover={(to) => setDrag((d) => (d && d.to !== to ? { ...d, to } : d))}
          onStart={() => {
            setDrag({ from: i, to: i });
            onDragActive?.(true);
          }}
          onDrop={(to) => {
            setDrag(null);
            onDragActive?.(false);
            if (to !== i) onReorder(i, to);
          }}
          onEdit={() => onEdit(i)}
          onRemove={() => onRemove(i)}
        />
      ))}
      {trailing ? (
        <View style={{ position: "absolute", ...slotPosition(photos.length, cols, SIZE, GAP) }}>{trailing}</View>
      ) : null}
    </View>
  );
}

interface ThumbProps {
  photo: GridPhoto;
  index: number;
  count: number;
  cols: number;
  /** Slot this thumb currently occupies (shifts while another photo is dragged past it). */
  shown: number;
  dragging: boolean;
  onHover: (to: number) => void;
  onStart: () => void;
  onDrop: (to: number) => void;
  onEdit: () => void;
  onRemove: () => void;
}

/** Animated values want {x, y}; slotPosition gives CSS-style {left, top}. */
function xy(slot: { left: number; top: number }) {
  return { x: slot.left, y: slot.top };
}

function Thumb(props: ThumbProps) {
  const colors = useColors();
  const { photo, index, cols, shown, dragging } = props;
  const slot = slotPosition(shown, cols, SIZE, GAP);
  const pos = useRef(new Animated.ValueXY(xy(slot))).current;
  const lift = useRef(new Animated.Value(1)).current;
  const armed = useRef(false); // long press done, next move drags
  const latest = useRef(props);
  latest.current = props;

  // Slide to the slot whenever it changes (not while this thumb follows the finger).
  useEffect(() => {
    if (dragging) return;
    Animated.timing(pos, { toValue: xy(slotPosition(shown, cols, SIZE, GAP)), duration: 160, useNativeDriver: false }).start();
  }, [shown, cols, dragging, pos]);

  function settle() {
    armed.current = false;
    Animated.spring(lift, { toValue: 1, useNativeDriver: false }).start();
  }

  const responder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponderCapture: () => armed.current,
      onPanResponderGrant: () => {
        latest.current.onStart();
      },
      onPanResponderMove: (_e, gs) => {
        const p = latest.current;
        const home = slotPosition(p.index, p.cols, SIZE, GAP);
        pos.setValue({ x: home.left + gs.dx, y: home.top + gs.dy });
        p.onHover(dropIndex(home.left + gs.dx + SIZE / 2, home.top + gs.dy + SIZE / 2, p.cols, p.count, SIZE, GAP));
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderRelease: (_e, gs) => {
        const p = latest.current;
        const home = slotPosition(p.index, p.cols, SIZE, GAP);
        const to = dropIndex(home.left + gs.dx + SIZE / 2, home.top + gs.dy + SIZE / 2, p.cols, p.count, SIZE, GAP);
        Animated.timing(pos, { toValue: xy(slotPosition(to, p.cols, SIZE, GAP)), duration: 120, useNativeDriver: false }).start();
        settle();
        p.onDrop(to);
      },
      onPanResponderTerminate: () => {
        const p = latest.current;
        Animated.timing(pos, { toValue: xy(slotPosition(p.index, p.cols, SIZE, GAP)), duration: 120, useNativeDriver: false }).start();
        settle();
        p.onDrop(p.index);
      },
    }),
  ).current;

  return (
    <Animated.View
      {...responder.panHandlers}
      style={{
        position: "absolute",
        width: SIZE,
        height: SIZE,
        left: pos.x,
        top: pos.y,
        zIndex: dragging ? 10 : 0,
        transform: [{ scale: lift }],
        opacity: dragging ? 0.9 : 1,
        shadowColor: "#000",
        shadowOpacity: dragging ? 0.3 : 0,
        shadowRadius: 8,
        shadowOffset: { width: 0, height: 4 },
        elevation: dragging ? 8 : 0,
      }}
    >
      <Pressable
        onPress={props.onEdit}
        delayLongPress={250}
        onLongPress={() => {
          armed.current = true;
          Animated.spring(lift, { toValue: 1.1, useNativeDriver: false }).start();
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        }}
        onPressOut={() => {
          // Released after a long press without moving: nothing was dragged.
          if (armed.current && !latest.current.dragging) settle();
        }}
        accessibilityLabel="Edit photo. Press and hold, then drag to reorder."
      >
        <Image source={{ uri: photo.uri }} style={s.thumb} />
        <View style={[s.cropBadge, { backgroundColor: colors.card }]}>
          <Feather name="crop" size={12} color={colors.foreground} />
        </View>
      </Pressable>
      <Pressable
        style={[s.remove, { backgroundColor: colors.card }]}
        onPress={props.onRemove}
        accessibilityLabel="Delete photo"
        hitSlop={6}
      >
        <Feather name="x" size={12} color={colors.foreground} />
      </Pressable>
      {index === 0 ? (
        <View style={s.firstBadge}>
          <Feather name="check" size={10} color="#fff" />
        </View>
      ) : null}
    </Animated.View>
  );
}

const s = StyleSheet.create({
  thumb: { width: SIZE, height: SIZE, borderRadius: 8, borderWidth: 1, borderColor: "#e5e7eb" },
  cropBadge: { position: "absolute", left: 4, bottom: 4, width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  remove: { position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  firstBadge: { position: "absolute", top: -4, left: -4, width: 16, height: 16, borderRadius: 8, backgroundColor: "#22c55e", alignItems: "center", justifyContent: "center" },
});
