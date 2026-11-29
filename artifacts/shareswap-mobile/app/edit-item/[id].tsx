import { Feather } from "@expo/vector-icons";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { showAlert } from "@/lib/showAlert";
import { ItemForm, declinePendingMessage, useItemForm, type ItemFormInitial } from "@/components/ItemForm";
import { useColors } from "@/hooks/useColors";
import { apiGet, apiRequest } from "@/lib/api";
import { formatMoney } from "@/lib/money";

/**
 * Leave the edit screen. Going back needs somewhere to go back to: opened straight from a link or after a page reload there is no screen
 * before this one, and a plain back does nothing. Then the owner's list of items is where they land.
 */
function leaveEdit(router: { back: () => void; replace: (href: never) => void; canGoBack?: () => boolean }) {
  if (router.canGoBack?.() ?? true) router.back();
  else router.replace("/my-shared-items" as never);
}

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

function EditItemBody({ item }: { item: ItemDetail }) {
  const router = useRouter();
  const colors = useColors();
  const queryClient = useQueryClient();
  const initial = React.useMemo(() => toFormInitial(item), [item]);
  const form = useItemForm({ mode: "edit", initial });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/my-items"] });
    queryClient.invalidateQueries({ queryKey: [`/api/items/${item.id}`] });
    queryClient.invalidateQueries({ queryKey: ["/api/items"] });
  };

  const [saving, setSaving] = React.useState(false);

  const saved = (result: { borrowRentPending?: boolean } | undefined) => {
    refresh();
    showAlert(
      "Saved!",
      result?.borrowRentPending
        ? "Your item has been updated. We can't estimate its value right now, so borrowing and renting stay off. We'll let you know when it's been valued."
        : "Your item has been updated.",
      [{ text: "OK", onPress: () => leaveEdit(router) }],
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
        showAlert("Decline pending requests?", declinePendingMessage(count), [
          { text: "Cancel", style: "cancel" },
          { text: "Save changes", onPress: () => void save({ ...options, confirmDeclinePending: true }) },
        ]);
      } else if (failure.code === "VALUATION_CHANGED" && Number.isFinite(Number(failure.maxCharge))) {
        const next = Number(failure.maxCharge);
        const before = Number(failure.previousMaxCharge);
        showAlert(
          "Maximum charge changed",
          `The maximum charge is now ${formatMoney(Math.round(next))}${Number.isFinite(before) ? ` (it was ${formatMoney(Math.round(before))})` : ""}. Save with the new value?`,
          [
            { text: "Cancel", style: "cancel" },
            { text: "Save", onPress: () => { form.acceptMaxCharge(next); void save({ ...options, expectedMaxCharge: next }); } },
          ],
        );
      } else {
        // The server's own words are shown, including "This item can't be edited while it has an active request." when it refuses.
        showAlert("Couldn't save changes", failure.message);
      }
    } finally {
      setSaving(false);
    }
  }

  // Before saving a change that declines the requests still waiting, say so.
  function submit() {
    if (form.pendingRequestCount > 0 && form.affectsPendingRequests()) {
      showAlert("Decline pending requests?", declinePendingMessage(form.pendingRequestCount), [
        { text: "Cancel", style: "cancel" },
        { text: "Save changes", onPress: () => void save({ confirmDeclinePending: true }) },
      ]);
      return;
    }
    void save();
  }

  const deleteMutation = useMutation({
    mutationFn: () => apiRequest("DELETE", `/api/items/${item.id}`),
    onSuccess: () => {
      refresh();
      router.replace("/my-shared-items" as never);
    },
    onError: (error: Error) => showAlert("Couldn't delete the item", error.message),
  });

  const confirmDelete = () =>
    showAlert("Delete this item?", "This permanently removes the listing. It can't be undone.", [
      { text: "Keep it", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => deleteMutation.mutate() },
    ]);

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <ItemForm
        form={form}
        mode="edit"
        submitLabel="Save changes"
        submitting={saving}
        onSubmit={submit}
        onDelete={confirmDelete}
        busy={deleteMutation.isPending}
      />
    </View>
  );
}

export default function EditItemScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const colors = useColors();
  const navigation = useNavigation();
  // The header's own back button, so it works with no history too (see leaveEdit).
  React.useEffect(() => {
    navigation.setOptions({
      headerLeft: () => (
        <Pressable onPress={() => leaveEdit(router)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Back" testID="edit-back">
          <Feather name="chevron-left" size={26} color={colors.foreground} />
        </Pressable>
      ),
    });
  }, [navigation, router, colors.foreground]);
  const { data: item, isLoading, isError } = useQuery<ItemDetail>({
    queryKey: [`/api/items/${id}`],
    queryFn: () => apiGet<ItemDetail>(`/api/items/${id}`),
    enabled: !!id,
  });

  if (isLoading) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      </View>
    );
  }

  if (isError || !item) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <View style={styles.centered}>
          <Feather name="alert-circle" size={40} color={colors.mutedForeground} />
          <Text style={[styles.errorText, { color: colors.mutedForeground }]}>Couldn't load item</Text>
          <Pressable style={[styles.backBtn, { backgroundColor: colors.primary }]} onPress={() => leaveEdit(router)}>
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
  centered: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  errorText: { fontSize: 15, fontFamily: "Inter_500Medium" },
  backBtn: { borderRadius: 12, paddingHorizontal: 22, paddingVertical: 12 },
  backBtnText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
});
