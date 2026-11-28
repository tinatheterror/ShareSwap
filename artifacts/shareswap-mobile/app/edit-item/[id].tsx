import { Feather } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import React from "react";
import { ActivityIndicator, Alert, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ItemForm, declinePendingMessage, useItemForm, type ItemFormInitial } from "@/components/ItemForm";
import { NotificationBell } from "@/components/NotificationBell";
import { useColors } from "@/hooks/useColors";
import { apiGet, apiRequest } from "@/lib/api";
import { formatMoney } from "@/lib/money";

/** What GET /api/items/:id returns to the owner that the edit form needs. Everything is optional: the server fills what it has. */
interface ItemDetail {
  id: number;
  name: string;
  description?: string | null;
  itemType?: string | null;
  condition?: string | null;
  originalValue?: string | null;
  brand?: string | null;
  photos: string[];
  isLendable?: boolean;
  isRentable?: boolean;
  isSwappable?: boolean;
  isGift?: boolean;
  isAvailable?: boolean;
  swapDesiredItem?: string | null;
  postalCode?: string | null;
  city?: string | null;
  country?: string | null;
  latitude?: string | number | null;
  longitude?: string | number | null;
  availableFromDate?: string | null;
  availableToDate?: string | null;
  dollarsPrice?: string | number | null;
  securityDeposit?: string | number | null;
  rentalSecurityDeposit?: string | number | null;
  replacementValue?: string | number | null;
  maxCharge?: string | number | null;
  /** The server sets this for the owner once a request on the item is accepted, until the return (and any claim) is done, or for good after a swap or gift. Missing means no. */
  editLocked?: boolean;
  /** Requests still waiting for the owner's answer. Missing means none. */
  pendingRequestCount?: number;
}

const dateOnly = (value: string | null | undefined) => (value ? String(value).slice(0, 10) : "");
const text = (value: string | number | null | undefined) => (value === null || value === undefined || value === "" ? "" : String(Math.round(Number(value))));
const positive = (value: string | number | null | undefined) => (Number(value) > 0 ? Number(value) : null);

function toFormInitial(item: ItemDetail): ItemFormInitial {
  const lat = Number(item.latitude);
  const lon = Number(item.longitude);
  return {
    id: item.id,
    name: item.name ?? "",
    description: item.description ?? "",
    itemType: item.itemType ?? "",
    condition: item.condition ?? "",
    originalValue: item.originalValue ?? "",
    modes: {
      isLendable: !!item.isLendable,
      isSwappable: !!item.isSwappable,
      isRentable: !!item.isRentable,
      isGift: !!item.isGift,
    },
    brand: item.brand ?? "",
    swapDesiredItem: item.swapDesiredItem ?? "",
    postalCode: item.postalCode ?? "",
    coords: Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0) ? { lat, lon } : null,
    locality: item.city ?? "",
    country: item.country || "Canada",
    availableFrom: dateOnly(item.availableFromDate),
    availableTo: dateOnly(item.availableToDate),
    rentalRate: text(item.dollarsPrice),
    rentalDeposit: text(item.rentalSecurityDeposit ?? item.securityDeposit),
    existingPhotos: item.photos ?? [],
    replacementValue: positive(item.replacementValue),
    maxCharge: positive(item.maxCharge) ?? positive(item.replacementValue),
    editLocked: !!item.editLocked,
    pendingRequestCount: Number(item.pendingRequestCount) || 0,
  };
}

function Header({ onBack }: { onBack: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const topPad = Platform.OS === "web" ? 67 : insets.top;
  return (
    <View style={[styles.header, { paddingTop: topPad + 12, backgroundColor: colors.primary }]}>
      <View style={styles.headerRow}>
        <Pressable onPress={onBack} hitSlop={8} accessibilityRole="button" accessibilityLabel="Back">
          <Feather name="chevron-left" size={24} color={colors.foreground} />
        </Pressable>
        <Text style={[styles.headerTitle, { color: colors.foreground, flex: 1 }]}>Edit item</Text>
        <NotificationBell />
      </View>
    </View>
  );
}

function EditItemBody({ item }: { item: ItemDetail }) {
  const router = useRouter();
  const colors = useColors();
  const queryClient = useQueryClient();
  const initial = React.useMemo(() => toFormInitial(item), [item]);
  const form = useItemForm({ mode: "edit", initial });
  const [paused, setPaused] = React.useState(item.isAvailable === false);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/my-items"] });
    queryClient.invalidateQueries({ queryKey: [`/api/items/${item.id}`] });
    queryClient.invalidateQueries({ queryKey: ["/api/items"] });
  };

  const [saving, setSaving] = React.useState(false);

  const saved = (result: { borrowRentPending?: boolean } | undefined) => {
    refresh();
    Alert.alert(
      "Saved!",
      result?.borrowRentPending
        ? "Your item has been updated. We can't estimate its value right now, so borrowing and renting stay off. We'll let you know when it's been valued."
        : "Your item has been updated.",
      [{ text: "OK", onPress: () => router.back() }],
    );
  };

  // One save attempt. The server may answer 409 with something the owner has to decide: requests still waiting that the change declines,
  // or a maximum charge that came out different from the estimate they saw. Each is put to them, and the save is tried again with their answer.
  async function save(options: { confirmDeclinePending?: boolean; expectedMaxCharge?: number } = {}): Promise<void> {
    setSaving(true);
    try {
      const formData = await form.buildFormData(options);
      const res = await apiRequest("PATCH", `/api/items/${item.id}`, formData);
      saved(await res.json());
    } catch (error) {
      const failure = error as Error & { code?: string; count?: number; maxCharge?: number; previousMaxCharge?: number };
      if (failure.code === "PENDING_REQUESTS_WILL_BE_DECLINED") {
        const count = Number(failure.count) || form.pendingRequestCount || 1;
        Alert.alert("Decline pending requests?", declinePendingMessage(count), [
          { text: "Cancel", style: "cancel" },
          { text: "Save changes", onPress: () => void save({ ...options, confirmDeclinePending: true }) },
        ]);
      } else if (failure.code === "VALUATION_CHANGED" && Number.isFinite(Number(failure.maxCharge))) {
        const next = Number(failure.maxCharge);
        const before = Number(failure.previousMaxCharge);
        Alert.alert(
          "Maximum charge changed",
          `The maximum charge is now ${formatMoney(Math.round(next))}${Number.isFinite(before) ? ` (it was ${formatMoney(Math.round(before))})` : ""}. Save with the new value?`,
          [
            { text: "Cancel", style: "cancel" },
            { text: "Save", onPress: () => { form.acceptMaxCharge(next); void save({ ...options, expectedMaxCharge: next }); } },
          ],
        );
      } else {
        // The server's own words are shown, including "This item can't be edited while it has an active request." when it refuses.
        Alert.alert("Couldn't save changes", failure.message);
      }
    } finally {
      setSaving(false);
    }
  }

  // Before saving a change that declines the requests still waiting, say so.
  function submit() {
    if (form.pendingRequestCount > 0 && form.affectsPendingRequests()) {
      Alert.alert("Decline pending requests?", declinePendingMessage(form.pendingRequestCount), [
        { text: "Cancel", style: "cancel" },
        { text: "Save changes", onPress: () => void save({ confirmDeclinePending: true }) },
      ]);
      return;
    }
    void save();
  }

  // Pause takes the listing off the map and search without deleting it; resuming relists it with no end date.
  const pauseMutation = useMutation({
    mutationFn: async () => {
      if (paused) await apiRequest("POST", `/api/items/${item.id}/relist`, {});
      else await apiRequest("POST", `/api/items/${item.id}/pause`, {});
    },
    onSuccess: () => {
      setPaused((value) => !value);
      refresh();
    },
    onError: (error: Error) => Alert.alert(paused ? "Couldn't resume the listing" : "Couldn't pause the listing", error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: () => apiRequest("DELETE", `/api/items/${item.id}`),
    onSuccess: () => {
      refresh();
      router.replace("/my-shared-items" as never);
    },
    onError: (error: Error) => Alert.alert("Couldn't delete the item", error.message),
  });

  const confirmDelete = () =>
    Alert.alert("Delete this item?", "This permanently removes the listing. It can't be undone.", [
      { text: "Keep it", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => deleteMutation.mutate() },
    ]);

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <Header onBack={() => router.back()} />
      <ItemForm
        form={form}
        mode="edit"
        submitLabel="Save changes"
        submitting={saving}
        onSubmit={submit}
        paused={paused}
        onPause={() => pauseMutation.mutate()}
        onDelete={confirmDelete}
        busy={pauseMutation.isPending || deleteMutation.isPending}
      />
    </View>
  );
}

export default function EditItemScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const colors = useColors();
  const { data: item, isLoading, isError } = useQuery<ItemDetail>({
    queryKey: [`/api/items/${id}`],
    queryFn: () => apiGet<ItemDetail>(`/api/items/${id}`),
    enabled: !!id,
  });

  if (isLoading) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <Header onBack={() => router.back()} />
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      </View>
    );
  }

  if (isError || !item) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <Header onBack={() => router.back()} />
        <View style={styles.centered}>
          <Feather name="alert-circle" size={40} color={colors.mutedForeground} />
          <Text style={[styles.errorText, { color: colors.mutedForeground }]}>Couldn't load item</Text>
          <Pressable style={[styles.backBtn, { backgroundColor: colors.primary }]} onPress={() => router.back()}>
            <Text style={[styles.backBtnText, { color: colors.primaryForeground }]}>Go Back</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // The form's state starts from the loaded item, so it is only mounted once the item is here (and again for another item).
  return <EditItemBody key={item.id} item={item} />;
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { paddingHorizontal: 16, paddingBottom: 14 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  headerTitle: { fontSize: 20, fontFamily: "Inter_700Bold" },
  centered: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  errorText: { fontSize: 15, fontFamily: "Inter_500Medium" },
  backBtn: { borderRadius: 12, paddingHorizontal: 22, paddingVertical: 12 },
  backBtnText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
});
