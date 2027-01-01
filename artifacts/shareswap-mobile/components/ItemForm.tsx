import { Feather } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { ActivityIndicator, AppState, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { showAlert } from "@/lib/showAlert";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Sparkles } from "lucide-react-native";
import { useColors } from "@/hooks/useColors";
import { createValuationRequests, STILL_WORKING_MESSAGE, TRY_AGAIN_LABEL, VALUE_FAILED_MESSAGE, VALUE_OFFLINE_MESSAGE } from "@workspace/api-client-react/valuation-request";
import { isPhoneOffline } from "@/lib/offline";
import { apiRequest, photoUrl } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { isLocked } from "@/lib/verificationCapabilities";
import { ShareCoinIcon } from "@/components/ShareCoinIcon";
import { ShareCoinValueCard } from "@/components/ShareCoinValueCard";
import { useAiConsent } from "@/components/AiConsent";
import { PhotoEditorModal } from "@/components/PhotoEditorModal";
import { ReorderablePhotoGrid } from "@/components/ReorderablePhotoGrid";
import { moveItem } from "@/lib/photoReorder";
import { capDepositAtValue } from "@/lib/rental-calculator";
import { formatMoney } from "@/lib/money";
import { shareCoinTier, shareCoinsForTier, usePricingBands } from "@/lib/pricing-bands";
import { depositBelowMinimum, depositLoweredMessage, rentalDepositMinimum, rentalDepositMinimumMessage } from "@/lib/rentalDepositMinimum";
import {
  AVAILABILITY_OPTIONS,
  CONDITIONS,
  DATE_RE,
  FUZZY_CONDITIONS,
  ITEM_TYPES,
  LOW_CONFIDENCE_NOTE,
  ORIGINAL_VALUES,
  SHARE_MODES,
  TIER_SUBTITLES,
  WEB_GREEN,
  appendImageUpload,
  autoDetectCategory,
  getImageMimeType,
  isoDate,
  mapOriginalPrice,
  maxChargeInfo,
  overCapMessage,
  type AvailabilityOption,
  type ShareMode,
  type ValuationPreview,
  type ValuationText,
} from "@/lib/itemFormConstants";

export type ItemFormInitial = {
  id: number;
  name: string;
  description: string;
  itemType: string;
  condition: string;
  originalValue: string;
  modes: Record<ShareMode, boolean>;
  brand: string;
  swapDesiredItem: string;
  postalCode: string;
  coords: { lat: number; lon: number } | null;
  locality: string;
  country: string;
  availableFrom: string;
  availableTo: string;
  /** The owner's own weekly rate and security deposit, as text. */
  rentalRate: string;
  rentalDeposit: string;
  existingPhotos: string[];
  /** The item's stored value and maximum charge; null when it has never been valued. */
  replacementValue: number | null;
  maxCharge: number | null;
  /** The server sets this once a request on the item has been accepted and until the return (and any claim) is finished, or for good once a swap or gift is done. */
  editLocked: boolean;
  /** Requests still waiting for the owner's answer: a change to what they asked about declines them. */
  pendingRequestCount: number;
};

/** What the owner is told before saving a change that declines their pending requests. */
export const declinePendingMessage = (count: number) => `Saving these changes will decline ${count} pending request${count === 1 ? "" : "s"}.`;
export const EDIT_LOCKED_MESSAGE = "This item can't be edited while it has an active request.";

/**
 * All the state and rules of the list-an-item form, shared by "List an item" (mode "create") and "Edit item" (mode "edit", pre-filled
 * from `initial`). The screens only add what is theirs: the create screen its choice menu, import and wishlist match; the edit screen its
 * loading and delete.
 */
export function useItemForm({ mode, initial }: { mode: "create" | "edit"; initial?: ItemFormInitial }) {
  const isEdit = mode === "edit";
  const { user } = useAuth();
  const { ensureAiConsent } = useAiConsent();
  // The server's numbers (deposit bands, rates, ShareCoin tiers); nothing below keeps a copy.
  const bands = usePricingBands();
  // Once a request is accepted (or a swap or gift is done) the whole form is read-only; the server refuses edits then too.
  const readOnly = isEdit && !!initial?.editLocked;
  const aiConsented = (user?.aiConsents ?? []).includes("ai_listings");

  const [photos, setPhotos] = useState<ImagePicker.ImagePickerAsset[]>([]);
  // Editing: the photos already on the listing (storage keys), kept unless removed.
  const [existingPhotos, setExistingPhotos] = useState<string[]>(initial?.existingPhotos ?? []);
  const totalPhotos = existingPhotos.length + photos.length;
  const [editingPhotoIndex, setEditingPhotoIndex] = useState<number | null>(null);
  const [photoDragging, setPhotoDragging] = useState(false);
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [itemType, setItemType] = useState<string>(initial?.itemType ?? "");
  const [condition, setCondition] = useState<string>(initial?.condition ?? "");
  const [originalValue, setOriginalValue] = useState<string>(initial?.originalValue ?? "");
  const [modes, setModes] = useState<Record<ShareMode, boolean>>(
    // Borrow and rent start off when listing: choosing either is what asks for the AI consent (swap and gift never need it).
    initial?.modes ?? { isLendable: false, isSwappable: false, isRentable: false, isGift: false },
  );
  const [brand, setBrand] = useState(initial?.brand ?? "");
  const [swapDesiredItem, setSwapDesiredItem] = useState(initial?.swapDesiredItem ?? "");
  const [postalCode, setPostalCode] = useState(initial?.postalCode ?? "");
  const [locality, setLocality] = useState(initial?.locality ?? "");
  const [locationVisible, setLocationVisible] = useState(false);
  const [availability, setAvailability] = useState<AvailabilityOption>(initial && (initial.availableFrom || initial.availableTo) ? "custom" : "indefinitely");
  const [availableFrom, setAvailableFrom] = useState(initial?.availableFrom ?? "");
  const [availableTo, setAvailableTo] = useState(initial?.availableTo ?? "");
  const [rateInput, setRateInput] = useState<string | null>(initial?.rentalRate ? initial.rentalRate : null);
  const [rateInputX, setRateInputX] = useState(0);
  const [depositInputX, setDepositInputX] = useState(0);
  const [depositOverMax, setDepositOverMax] = useState(false);
  // A listing saved with no deposit (0 or blank) starts on the suggestion; only a typed amount is checked against the minimum.
  const [depositInput, setDepositInput] = useState<string | null>(initial?.rentalDeposit && Number(initial.rentalDeposit) > 0 ? initial.rentalDeposit : null);
  const [showSwapTooltip, setShowSwapTooltip] = useState(false);
  const [showMaxChargeInfo, setShowMaxChargeInfo] = useState<"borrower" | "renter" | null>(null);
  const [valuation, setValuation] = useState<ValuationPreview | null>(null);
  // The AI could not be reached (or the hourly limit is used): the item can still be listed; borrow and rent are saved off and valued later.
  const [valuationUnavailable, setValuationUnavailable] = useState(false);
  const [valuationError, setValuationError] = useState<string | null>(null);
  const valuationTokenRef = React.useRef<string | null>(null);
  // What the current token (or the "unavailable" answer) was made for, so a publish only asks again if the details moved on.
  const valuationKeyRef = React.useRef("");
  const valuationUnavailableRef = React.useRef(false);
  // One request at a time for what is on the form, tried again once, asked again after the app was away (see valuation-request.ts).
  const [valuationRequests] = useState(() => createValuationRequests<ValuationPreview>(isPhoneOffline));
  // Both tries failed: the message shown with "Try again".
  const [valuationFailed, setValuationFailed] = useState<string | null>(null);
  const valuationErrorRef = React.useRef<string | null>(null);
  // An answer was ignored because the text moved on; if the owner then puts it back, the value is asked for again.
  const valuationDroppedRef = React.useRef(false);
  const [valuationRetryTick, setValuationRetryTick] = useState(0);
  // The maximum charge of the estimate the owner is looking at (what the server is told to expect on save).
  const valuationMaxChargeRef = React.useRef<number | null>(null);
  // The estimate in flight (the newest one), so publishing can wait for it. A web-search estimate can take a minute.
  const valuationPromiseRef = React.useRef<Promise<void> | null>(null);
  const [valuationCanadaOnly, setValuationCanadaOnly] = useState(false);
  const [isLoadingValuation, setIsLoadingValuation] = useState(false);
  const [committed, setCommitted] = useState<ValuationText>(
    initial ? { name: initial.name.trim(), description: initial.description.trim(), brand: initial.brand.trim() } : { name: "", description: "", brand: "" },
  );
  // Bumped when ShareScan fills fields in: that is a finished edit, so the estimate may look at the new text.
  const [autofillTick, setAutofillTick] = useState(0);
  const [country, setCountry] = useState(initial?.country ?? "Canada");
  const [aiScanEnabled, setAiScanEnabled] = useState(false);
  const [isAiGenerating, setIsAiGenerating] = useState(false);
  const [isFromImport, setIsFromImport] = useState(false);
  const [itemTypeVisible, setItemTypeVisible] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const lastDetectedName = React.useRef("");

  // Start with the member's saved postal area, as the web form does. The server places the listing at that area's centre.
  React.useEffect(() => {
    if (postalCode || !user?.defaultPostalCode) return;
    setPostalCode(user.defaultPostalCode);
    if (user.defaultCity) setLocality(user.defaultCity);
  }, [user?.defaultPostalCode, user?.defaultCity]);

  // Category from the name, asked for when the name field is left (web does the same on blur).
  async function detectItemCategory(itemName: string) {
    // Editing an item never silently re-categorises it from a new name: the owner picks the category.
    if (isEdit) return;
    const trimmed = itemName.trim();
    if (trimmed.length < 3 || trimmed === lastDetectedName.current) return;
    // The name is only remembered once the question is actually asked: after a "Not now" (or a failed answer) the same name is tried again.
    if (!(await ensureAiConsent("category_suggestion", { askOnce: true }))) {
      const guess = autoDetectCategory(trimmed);
      if (guess && !itemType) setItemType(guess);
      return;
    }
    lastDetectedName.current = trimmed;
    try {
      const res = await apiRequest("POST", "/api/detect-category", { itemName: trimmed });
      if (res.ok === false) { lastDetectedName.current = ""; return; }
      const data = await res.json();
      if (data.category && (ITEM_TYPES as readonly string[]).includes(data.category)) setItemType(data.category);
    } catch {
      // The category stays as it is; the member can pick one. The same name may be tried again.
      lastDetectedName.current = "";
    }
  }

  function resetForm() {
    setPhotos([]);
    setExistingPhotos([]);
    setName("");
    setDescription("");
    setItemType("");
    setCondition("");
    setOriginalValue("");
    setBrand("");
    setSwapDesiredItem("");
    setModes({ isLendable: false, isSwappable: false, isRentable: false, isGift: false });
    setAvailability("indefinitely");
    setAvailableFrom("");
    setAvailableTo("");
    setRateInput(null);
    setDepositInput(null);
    setValuation(null);
    setValuationUnavailable(false);
    setValuationError(null);
    valuationTokenRef.current = null;
    valuationKeyRef.current = "";
    valuationUnavailableRef.current = false;
    valuationRequests.cancel();
    setValuationFailed(null);
    setIsLoadingValuation(false);
    valuationPromiseRef.current = null;
    setCommitted({ name: "", description: "", brand: "" });
    setAiScanEnabled(false);
    setIsFromImport(false);
    setShowErrors(false);
    lastDetectedName.current = "";
  }

  // "Have It" (gift) stands alone: choosing it clears the other three and they stay off until it is switched off.
  // The first time the owner turns on borrow or rent (or ShareScan) they are asked about "AI for listings" (the AI works out the maximum
  // charge). "Not now" leaves it unselected; swap and gift never need it.
  async function toggleMode(key: ShareMode) {
    if (readOnly) return;
    if ((key === "isLendable" || key === "isRentable") && !modes[key] && !modes.isGift) {
      if (!aiConsented && !(await ensureAiConsent("ai_listings"))) return;
      commitText();
    }
    setModes((prev) => {
      if (key === "isGift") {
        const next = !prev.isGift;
        return next
          ? { isLendable: false, isSwappable: false, isRentable: false, isGift: true }
          : { ...prev, isGift: false };
      }
      if (prev.isGift) return prev;
      return { ...prev, [key]: !prev[key] };
    });
  }

  function chooseAvailability(option: AvailabilityOption) {
    setAvailability(option);
    if (option === "indefinitely") {
      setAvailableFrom("");
      setAvailableTo("");
    } else if (option !== "custom") {
      const months = AVAILABILITY_OPTIONS.find((o) => o.key === option)!.months;
      const today = new Date();
      const end = new Date(today);
      end.setMonth(end.getMonth() + months);
      setAvailableFrom(isoDate(today));
      setAvailableTo(isoDate(end));
    }
  }

  async function pickPhoto() {
    if (totalPhotos >= 5) return;
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      showAlert("Permission needed", "Please allow photo access to add a picture of your item.");
      return;
    }
    const remaining = 5 - totalPhotos;
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.6,
      base64: true,
      allowsMultipleSelection: true,
      selectionLimit: remaining,
      presentationStyle: ImagePicker.UIImagePickerPresentationStyle.FULL_SCREEN,
    });
    if (!result.canceled && result.assets.length > 0) {
      setPhotos((prev) => [...prev, ...result.assets].slice(0, 5 - existingPhotos.length));
    }
  }


  // The photo grid shows the listing's own photos first, then the new ones; reordering stays within each kind.
  const gridPhotos = [
    ...existingPhotos.map((key) => ({ key: `remote:${key}`, uri: photoUrl(key) ?? "" })),
    ...photos.map((p) => ({ key: p.assetId ?? p.uri, uri: p.uri })),
  ];
  function editPhotoAt(index: number) {
    if (index >= existingPhotos.length) setEditingPhotoIndex(index - existingPhotos.length);
  }
  function removePhotoAt(index: number) {
    if (index < existingPhotos.length) setExistingPhotos((prev) => prev.filter((_, i) => i !== index));
    else setPhotos((prev) => prev.filter((_, i) => i !== index - existingPhotos.length));
  }
  function reorderPhotos(from: number, to: number) {
    const kept = existingPhotos.length;
    if (from < kept && to < kept) setExistingPhotos((prev) => moveItem(prev, from, to));
    else if (from >= kept && to >= kept) setPhotos((prev) => moveItem(prev, from - kept, to - kept));
  }

  // The server's numbers (deposit bands, rates, ShareCoin tiers); nothing below keeps a copy.
  const wantsBorrowRent = modes.isLendable || modes.isRentable;

  // The ShareCoin tier comes only from the owner's original price range and the condition, never from the AI value.
  const tier = name.trim() && originalValue && condition && itemType && totalPhotos > 0
    ? shareCoinTier(bands, originalValue, condition)
    : null;
  const tierCoins = tier ? shareCoinsForTier(bands, tier) : null;

  // The first three photos as data URLs, for AI auto-fill and the valuation (photos picked as screenshots have none).
  function photoDataUrls(): string[] {
    return photos
      .slice(0, 3)
      .filter((p) => !!p.base64)
      .map((p) => `data:${getImageMimeType(p)};base64,${p.base64}`);
  }

  const currentText = (): ValuationText => ({ name: name.trim(), description: description.trim(), brand: brand.trim() });
  // The owner has finished editing a field (or made a choice): the estimate may now look at the new text.
  function commitText() {
    if (valuationDroppedRef.current) {
      valuationDroppedRef.current = false;
      setValuationRetryTick((n) => n + 1);
    }
    setCommitted((prev) => {
      const next = currentText();
      return prev.name === next.name && prev.description === next.description && prev.brand === next.brand ? prev : next;
    });
  }
  const photoKey = [...existingPhotos, ...photos.map((p) => p.uri)].sort().join("|");
  // Editing: the estimate is only redone when something it is made from changed since the item was loaded (or the item has no value yet).
  // An item that is unchanged keeps its stored value, and requests already made keep the snapshot they were made with.
  const initialPhotoKey = [...(initial?.existingPhotos ?? [])].sort().join("|");
  const editChanged = isEdit && !!initial && (
    committed.name !== initial.name.trim() || committed.description !== initial.description.trim() || committed.brand !== initial.brand.trim() ||
    condition !== initial.condition || itemType !== initial.itemType || originalValue !== initial.originalValue || photoKey !== initialPhotoKey
  );
  const valuationActive = !isEdit || editChanged || !initial?.replacementValue;
  const valuationKey = (text: ValuationText) =>
    JSON.stringify([text.name, text.description, text.brand, condition, originalValue, itemType, modes.isLendable, modes.isRentable, photoKey, country]);

  // Asks the server for the item's replacement value. Used once the borrow or rent details are in place, and again, automatically, while
  // the value is the fallback and the owner has finished editing brand, details or photos (the server stops after its limit). Passing the
  // previous token lets the server count those re-estimates.
  function requestValuation(text: ValuationText): Promise<void> {
    const promise = runValuation(text);
    valuationPromiseRef.current = promise;
    return promise;
  }

  // The details on the form right now: an answer for anything else is ignored.
  const liveValuationKeyRef = React.useRef("");
  liveValuationKeyRef.current = valuationKey(currentText());

  async function runValuation(text: ValuationText): Promise<void> {
    const key = valuationKey(text);
    const body = {
      name: text.name,
      description: text.description,
      itemType,
      category: itemType,
      brand: text.brand || undefined,
      condition,
      originalValue,
      country,
      photos: photoDataUrls(),
      isLendable: modes.isLendable,
      isRentable: modes.isRentable,
      valuationToken: valuationTokenRef.current || undefined,
    };
    setIsLoadingValuation(true);
    setValuationFailed(null);
    const result = await valuationRequests.run(key, async () => (await (await apiRequest("POST", "/api/valuation/preview", body)).json()) as ValuationPreview);
    if (result.status === "superseded") return;
    setIsLoadingValuation(false);
    if (liveValuationKeyRef.current !== key) {
      valuationDroppedRef.current = true;
      return;
    }
    if (result.status === "ok") {
      const data = result.value;
      valuationTokenRef.current = data.valuationToken;
      valuationMaxChargeRef.current = Number(data.maxCharge);
      valuationKeyRef.current = key;
      valuationUnavailableRef.current = false;
      valuationErrorRef.current = null;
      setValuation(data);
      setValuationUnavailable(false);
      setValuationError(null);
      setValuationCanadaOnly(false);
      return;
    }
    const { code, message } = result.error as { code?: string; message?: string };
    setValuationCanadaOnly(code === "BORROW_RENT_CANADA_ONLY");
    valuationTokenRef.current = null;
    valuationMaxChargeRef.current = null;
    setValuation(null);
    const failed = result.retryable ? (result.offline ? VALUE_OFFLINE_MESSAGE : VALUE_FAILED_MESSAGE) : null;
    setValuationFailed(failed);
    // The AI is down or the hourly limit is used: the item can still be listed, with borrow and rent valued later.
    const unavailable = code === "VALUATION_UNAVAILABLE" || code === "VALUATION_RATE_LIMITED";
    valuationKeyRef.current = unavailable ? key : "";
    valuationUnavailableRef.current = unavailable;
    setValuationUnavailable(unavailable);
    valuationErrorRef.current = failed ?? message ?? "Couldn't estimate the value. Please try again.";
    setValuationError(unavailable || failed ? null : valuationErrorRef.current);
  }

  // Back from the background or a locked screen with the value still missing: ask again.
  const askAgainRef = React.useRef<() => void>(() => {});
  askAgainRef.current = () => { void requestValuation(currentText()); };
  React.useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") valuationRequests.appHidden();
      else if (state === "active" && valuationRequests.appShown()) askAgainRef.current();
    });
    return () => {
      subscription.remove();
      valuationRequests.cancel();
    };
  }, [valuationRequests]);

  React.useEffect(() => {
    if (autofillTick > 0) commitText();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autofillTick]);

  // The estimate runs only when borrow or rent is part of the listing, on committed text (field blur) and discrete choices (photos,
  // condition, price range, category), debounced, never per keystroke. Swap and gift listings never call it.
  React.useEffect(() => {
    if (!wantsBorrowRent || !aiConsented || !committed.name || !condition || !originalValue || !itemType || totalPhotos === 0 || !valuationActive) {
      valuationRequests.cancel();
      setValuationFailed(null);
      setValuation(null);
      setValuationUnavailable(false);
      setValuationError(null);
      setValuationCanadaOnly(false);
      setIsLoadingValuation(false);
      valuationPromiseRef.current = null;
      valuationTokenRef.current = null;
      valuationMaxChargeRef.current = null;
      valuationKeyRef.current = "";
      valuationUnavailableRef.current = false;
      return;
    }
    const timer = setTimeout(() => { void requestValuation(committed); }, 800);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsBorrowRent, aiConsented, committed, condition, originalValue, itemType, photoKey, country, valuationActive, valuationRetryTick]);

  const retryValuation = () => { void requestValuation(currentText()); };

  // What the server says the item is worth (its maximum charge) and what follows from it. Nothing is worked out here.
  const maxNonReturnCharge = valuation
    ? formatMoney(Math.round(valuation.maxCharge))
    : isEdit && initial?.replacementValue
      ? formatMoney(Math.round(initial.maxCharge ?? initial.replacementValue))
      : null;
  // Over the borrow and rent limit: the pricing is hidden and one message says so (swap and gift still work).
  const overBorrowRentCap = !!valuation?.borrowRentBlocked;
  const rentalDefaultRate = valuation?.rentalWeeklyRate ?? null;
  const rentalDefaultDeposit = valuation?.rentalDeposit ?? null;
  const parsedRate = rateInput !== null ? parseInt(rateInput, 10) : NaN;
  const parsedDeposit = depositInput !== null ? parseInt(depositInput, 10) : NaN;
  const rentalRate = !isNaN(parsedRate) && parsedRate >= 1 ? parsedRate : rentalDefaultRate;
  const rentalDeposit = !isNaN(parsedDeposit) && parsedDeposit >= 0
    ? (valuation ? capDepositAtValue(parsedDeposit, valuation.replacementValue) : parsedDeposit)
    : rentalDefaultDeposit;
  // A rental deposit can't be lower than a borrow's minimum (the server's number), even if the item is worth less: a typed amount below it,
  // including 0, can't be saved. A blank field goes back to the suggestion.
  const depositMinimum = rentalDepositMinimum(bands);
  const depositUnderMinimum = !!modes.isRentable && !isNaN(parsedDeposit) && depositBelowMinimum(parsedDeposit, depositMinimum);
  // A new estimate never erases a deposit the owner typed (it stays in the box). If the item is now worth less than that, the amount shown and
  // sent is lowered to its value, and the owner is told.
  const depositLoweredNotice = valuation && rentalDeposit !== null && !isNaN(parsedDeposit) && parsedDeposit >= depositMinimum && rentalDeposit < parsedDeposit
    ? depositLoweredMessage(rentalDeposit, Math.round(valuation.replacementValue))
    : null;

  // Editing: would saving change something the pending requests were made about? The price range, rental rate, deposit, condition, photos,
  // description or listing types do; the name and category do not. Saving such a change declines every pending request.
  function affectsPendingRequests(): boolean {
    if (!isEdit || !initial) return false;
    if (originalValue !== initial.originalValue || condition !== initial.condition) return true;
    if (description.trim() !== initial.description.trim()) return true;
    if (photoKey !== initialPhotoKey) return true;
    if ((Object.keys(modes) as ShareMode[]).some((key) => !!modes[key] !== !!initial.modes[key])) return true;
    if (modes.isRentable) {
      const before = (text: string) => { const n = parseInt(text, 10); return Number.isNaN(n) ? null : n; };
      if (rentalRate !== before(initial.rentalRate) || rentalDeposit !== before(initial.rentalDeposit)) return true;
    }
    return false;
  }

  // The owner accepted the maximum charge the server re-valued to: show it, and send it as the one to expect.
  function acceptMaxCharge(value: number) {
    valuationMaxChargeRef.current = value;
    setValuation((prev) => (prev ? { ...prev, maxCharge: value } : prev));
  }

  function applyAiData(data: {
    title?: string;
    description?: string;
    condition?: string;
    category?: string;
    brand?: string;
    model?: string;
    originalPrice?: string;
  }) {
    if (data.title) {
      let nameWithBrand = data.title;
      if (data.brand && !data.title.toLowerCase().startsWith(data.brand.toLowerCase())) {
        nameWithBrand = `${data.brand} ${data.title}`;
      }
      setName(nameWithBrand.split(/\s+/).slice(0, 5).join(" ").toLowerCase());
    }
    if (data.brand) setBrand(data.brand);
    if (data.description) {
      const prefix = data.model ? (data.brand ? `${data.brand} ${data.model}` : data.model) : "";
      setDescription(prefix ? `${prefix} — ${data.description}` : data.description);
    }
    if (data.condition) {
      const trimmed = data.condition.trim();
      const resolved = (CONDITIONS as readonly string[]).includes(trimmed)
        ? trimmed
        : FUZZY_CONDITIONS[trimmed.toLowerCase()] || "Good";
      setCondition(resolved);
    }
    if (data.category && (ITEM_TYPES as readonly string[]).includes(data.category)) setItemType(data.category);
    if (data.originalPrice) {
      const mapped = mapOriginalPrice(data.originalPrice);
      if (mapped) setOriginalValue(mapped);
    }
  }

  function clearAiFields() {
    setName("");
    setDescription("");
    setCondition("");
    setItemType("");
    setOriginalValue("");
    setBrand("");
  }

  async function handleAiAutofill() {
    const urls = photoDataUrls();
    if (urls.length === 0) {
      showAlert("ShareScan", "Add a photo from your library or camera first.");
      setAiScanEnabled(false);
      return;
    }
    // Names OpenAI and what is shared before the first photo leaves the device.
    if (!(await ensureAiConsent("ai_listings"))) {
      setAiScanEnabled(false);
      return;
    }
    setIsAiGenerating(true);
    try {
      const res = await apiRequest("POST", "/api/listings/ai-generate", { imageDataUrls: urls });
      const data = await res.json();
      applyAiData(data);
      if (data.catalogMatch?.msrp > 0) {
        const mapped = mapOriginalPrice(String(data.catalogMatch.msrp));
        if (mapped) setOriginalValue(mapped);
      }
      setAutofillTick((n) => n + 1);
      showAlert("Listing details generated", "Review and edit before publishing.");
    } catch {
      showAlert("Couldn't generate listing details. Try again.");
      setAiScanEnabled(false);
    } finally {
      setIsAiGenerating(false);
    }
  }

  const hasLocation = !!postalCode.trim();
  const errors: Record<string, string> = {};
  if (!name.trim()) errors.name = "Name is required";
  if (!itemType) errors.itemType = "Item type is required";
  if (description.trim().length < 10) errors.description = "Please provide a detailed description";
  if (!originalValue) errors.originalValue = "Original value is required";
  if (!condition) errors.condition = "Condition is required";
  if (totalPhotos === 0) errors.photos = "Please add at least one photo";
  if (!Object.values(modes).some(Boolean)) errors.modes = "Please select at least one option";
  if (wantsBorrowRent && valuationCanadaOnly && valuationError) errors.value = valuationError;
  if (wantsBorrowRent && valuation?.borrowRentBlocked) errors.value = overCapMessage(valuation.borrowRentCap);
  if (!hasLocation) errors.location = "Location is required - please enter a postal code";
  if (depositUnderMinimum) errors.deposit = rentalDepositMinimumMessage(depositMinimum);
  if (availability === "custom" && (availableFrom && !DATE_RE.test(availableFrom) || availableTo && !DATE_RE.test(availableTo))) {
    errors.dates = "Use the format YYYY-MM-DD";
  }

  async function buildFormData(options: { confirmDeclinePending?: boolean; expectedMaxCharge?: number } = {}): Promise<FormData> {
      const firstError = Object.values(errors)[0];
      if (firstError) throw new Error(firstError);

      const formData = new FormData();
      formData.append("name", name.trim());
      formData.append("description", description.trim());
      formData.append("itemType", itemType);
      formData.append("category", itemType);
      formData.append("condition", condition);
      formData.append("originalValue", originalValue);
      if (brand) formData.append("brand", brand);
      formData.append("country", country);
      Object.entries(modes).forEach(([key, value]) => {
        formData.append(key, String(value));
      });

      // Borrow and rent: make sure the estimate is for exactly what is being published (a field may not have been left yet), then send its
      // signed token. The owner never sends a value. If the AI could not be reached, borrow and rent are saved off and valued later.
      if (wantsBorrowRent && valuationActive) {
        // An estimate still running (it can take a minute) is waited for, not abandoned; a newer one that started meanwhile is waited for too.
        const settled = async () => {
          while (valuationPromiseRef.current) {
            const running = valuationPromiseRef.current;
            await running;
            if (valuationPromiseRef.current === running) break;
          }
        };
        await settled();
        const text = currentText();
        if (valuationKeyRef.current !== valuationKey(text)) {
          void requestValuation(text);
          await settled();
        }
        if (valuationTokenRef.current) {
          formData.append("valuationToken", valuationTokenRef.current);
          // The maximum charge the owner saw: the server refuses to save if its own valuation came out differently.
          const expected = options.expectedMaxCharge ?? valuationMaxChargeRef.current;
          if (isEdit && expected !== null && expected !== undefined && Number.isFinite(expected)) formData.append("expectedMaxCharge", String(expected));
        } else if (!valuationUnavailableRef.current) {
          throw new Error(valuationErrorRef.current || "We couldn't estimate the item's value. Please try again, or turn off Borrow and Rent.");
        }
      }

      if (postalCode.trim()) formData.append("postalCode", postalCode.trim());

      // Swapping: what the owner would like in return, and a heads-up when a match is listed.
      if (modes.isSwappable && swapDesiredItem.trim()) {
        formData.append("swapDesiredItem", swapDesiredItem.trim());
        formData.append("swapNotifyOnMatch", "true");
      }

      if (!modes.isGift) {
        if (availableFrom) formData.append("availableFromDate", availableFrom);
        if (availableTo) formData.append("availableToDate", availableTo);
      }

      if (modes.isRentable) {
        if (rentalRate !== null) formData.append("dollarsPrice", String(rentalRate));
        if (rentalDeposit !== null) formData.append("rentalSecurityDeposit", String(Math.max(depositMinimum, rentalDeposit)));
      }

      // The owner agreed to decline the requests still waiting for an answer.
      if (isEdit && options.confirmDeclinePending) formData.append("confirmDeclinePending", "true");

      // Editing: the photos kept from the listing go as existingPhotos, new ones as files.
      if (isEdit && existingPhotos.length > 0) formData.append("existingPhotos", JSON.stringify(existingPhotos));

      await Promise.all(
        photos.map((photo, index) =>
          appendImageUpload(formData, "photos", photo, index, "photo"),
        ),
      );
    return formData;
  }

  return {
    user, bands, isEdit, readOnly, pendingRequestCount: initial?.pendingRequestCount ?? 0, affectsPendingRequests, acceptMaxCharge, aiConsented, photos, setPhotos, existingPhotos, setExistingPhotos, totalPhotos, gridPhotos, editPhotoAt, removePhotoAt, reorderPhotos, editingPhotoIndex, setEditingPhotoIndex, photoDragging, setPhotoDragging, name, setName, description, setDescription, itemType, setItemType, condition, setCondition, originalValue, setOriginalValue, modes, brand, setBrand, swapDesiredItem, setSwapDesiredItem, postalCode, setPostalCode, locality, setLocality, locationVisible, setLocationVisible, availability, setAvailability, availableFrom, setAvailableFrom, availableTo, setAvailableTo, rateInput, setRateInput, rateInputX, setRateInputX, depositInputX, setDepositInputX, depositOverMax, setDepositOverMax, depositUnderMinimum, depositMinimum, depositLoweredNotice, depositInput, setDepositInput, showSwapTooltip, setShowSwapTooltip, showMaxChargeInfo, setShowMaxChargeInfo, valuation, valuationUnavailable, valuationError, valuationFailed, retryValuation, isLoadingValuation, autofillTick, setAutofillTick, country, aiScanEnabled, setAiScanEnabled, isAiGenerating, isFromImport, setIsFromImport, itemTypeVisible, setItemTypeVisible, showErrors, setShowErrors, tier, tierCoins, commitText, detectItemCategory, resetForm, toggleMode, chooseAvailability, pickPhoto, wantsBorrowRent, maxNonReturnCharge, overBorrowRentCap, rentalDefaultRate, rentalDefaultDeposit, rentalRate, rentalDeposit, applyAiData, clearAiFields, handleAiAutofill, errors, buildFormData,
  };
}

export type ItemFormState = ReturnType<typeof useItemForm>;

export function ItemForm({
  form,
  mode,
  submitLabel,
  onSubmit,
  submitting,
  showShareScan = false,
  onDelete,
  busy = false,
}: {
  form: ItemFormState;
  mode: "create" | "edit";
  submitLabel: string;
  onSubmit: () => void;
  submitting: boolean;
  /** ShareScan (generate the listing from photos) is for listing a new item only. */
  showShareScan?: boolean;
  onDelete?: () => void;
  busy?: boolean;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const isWeb = Platform.OS === "web";
  const {
    user, bands, isEdit, readOnly, aiConsented, photos, setPhotos, existingPhotos, setExistingPhotos, totalPhotos, gridPhotos, editPhotoAt, removePhotoAt, reorderPhotos, editingPhotoIndex, setEditingPhotoIndex, photoDragging, setPhotoDragging, name, setName, description, setDescription, itemType, setItemType, condition, setCondition, originalValue, setOriginalValue, modes, brand, setBrand, swapDesiredItem, setSwapDesiredItem, postalCode, setPostalCode, locality, setLocality, locationVisible, setLocationVisible, availability, setAvailability, availableFrom, setAvailableFrom, availableTo, setAvailableTo, rateInput, setRateInput, rateInputX, setRateInputX, depositInputX, setDepositInputX, depositOverMax, setDepositOverMax, depositUnderMinimum, depositMinimum, depositLoweredNotice, depositInput, setDepositInput, showSwapTooltip, setShowSwapTooltip, showMaxChargeInfo, setShowMaxChargeInfo, valuation, valuationUnavailable, valuationError, valuationFailed, retryValuation, isLoadingValuation, autofillTick, setAutofillTick, country, aiScanEnabled, setAiScanEnabled, isAiGenerating, isFromImport, setIsFromImport, itemTypeVisible, setItemTypeVisible, showErrors, setShowErrors, tier, tierCoins, commitText, detectItemCategory, resetForm, toggleMode, chooseAvailability, pickPhoto, wantsBorrowRent, maxNonReturnCharge, overBorrowRentCap, rentalDefaultRate, rentalDefaultDeposit, rentalRate, rentalDeposit, applyAiData, clearAiFields, handleAiAutofill, errors, buildFormData,
  } = form;
  // "Maximum charge if not returned" on the Borrow and Rental cards: the server's value only, with a note when it is the fallback, and
  // a brief state while an automatic re-estimate runs. The owner cannot edit it; they accept it or turn borrow and rent off.
  const maxChargeBlock = (borderColor: string, paddingLeft: number, who: "borrower" | "renter") =>
    maxNonReturnCharge || isLoadingValuation || valuationUnavailable || valuationError || valuationFailed ? (
      <View style={[wf.infoDivider, { borderTopColor: borderColor, paddingLeft, gap: 4 }]}>
        {maxNonReturnCharge ? (
          <View style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
              <Text style={wf.infoLabel}>
                Maximum charge if not returned: <Text testID="max-charge" style={wf.infoValueSm}>{maxNonReturnCharge}</Text>
              </Text>
              <Pressable testID="max-charge-info" onPress={() => setShowMaxChargeInfo((v) => (v === who ? null : who))} hitSlop={8} accessibilityRole="button" accessibilityLabel="About the maximum charge. Tap for details.">
                <Feather name="info" size={13} color="#6b7280" />
              </Pressable>
            </View>
            {showMaxChargeInfo === who ? <Text testID="max-charge-info-text" style={wf.infoNote}>{maxChargeInfo(who)}</Text> : null}
          </View>
        ) : null}
        {isLoadingValuation ? (
          <View testID="updating-estimate" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={wf.infoNote}>{STILL_WORKING_MESSAGE}</Text>
          </View>
        ) : null}
        {valuation?.valuationSource === "fallback" && !isLoadingValuation ? (
          <Text testID="low-confidence-note" style={wf.infoNote}>{LOW_CONFIDENCE_NOTE}</Text>
        ) : null}
        {valuationFailed && !isLoadingValuation ? (
          <View testID="valuation-failed" style={{ gap: 6 }}>
            <Text style={wf.error}>{valuationFailed}</Text>
            <Pressable testID="valuation-retry" onPress={retryValuation} accessibilityRole="button" hitSlop={8}>
              <Text style={[wf.infoValueSm, { color: colors.primary }]}>{TRY_AGAIN_LABEL}</Text>
            </Pressable>
          </View>
        ) : null}
        {valuationUnavailable && !isLoadingValuation ? (
          <Text testID="valuation-unavailable" style={wf.infoNote}>
            We can't estimate the value right now. You can still list this item: borrowing and renting will stay off until it has been valued, and we'll let you know.
          </Text>
        ) : null}
        {valuationError && !isLoadingValuation ? <Text style={wf.error}>{valuationError}</Text> : null}
      </View>
    ) : null;

  return (
    <>
      <PhotoEditorModal
        photo={editingPhotoIndex !== null && photos[editingPhotoIndex] ? photos[editingPhotoIndex] : null}
        onCancel={() => setEditingPhotoIndex(null)}
        onSave={(edited) => {
          const at = editingPhotoIndex;
          setEditingPhotoIndex(null);
          if (at === null) return;
          setPhotos((prev) => prev.map((p, i) => (i === at ? { ...p, ...edited, fileName: undefined, mimeType: "image/jpeg" } : p)));
        }}
      />
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + (isWeb ? 34 : 0) + 100 }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          scrollEnabled={!photoDragging}
        >
          {readOnly ? (
            <View testID="edit-locked-banner" accessibilityRole="alert" style={[wf.card, { backgroundColor: "#fffbeb", borderColor: "#fcd34d", flexDirection: "row", alignItems: "center", gap: 10 }]}>
              <Feather name="lock" size={16} color="#92400e" />
              <Text style={{ flex: 1, fontSize: 13, fontFamily: "Inter_500Medium", color: "#92400e" }}>{EDIT_LOCKED_MESSAGE}</Text>
            </View>
          ) : null}

          {/* Photos card */}
          <View style={[wf.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[wf.heading, { color: colors.foreground }]}>Photos</Text>
            <Text style={[wf.helper, { color: colors.mutedForeground, marginTop: -11 }]}>
              Minimum 1 photo required
            </Text>
            {readOnly ? (
              <View testID="readonly-photos" style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {gridPhotos.map((photo) => (
                  <Image key={photo.key} source={{ uri: photo.uri }} style={{ width: 64, height: 64, borderRadius: 8 }} />
                ))}
              </View>
            ) : totalPhotos === 0 ? (
              <Pressable
                style={[styles.photoBox, { borderColor: colors.border, backgroundColor: colors.muted }]}
                onPress={pickPhoto}
              >
                <View style={styles.photoPlaceholder}>
                  <Feather name="upload" size={28} color={colors.mutedForeground} />
                  <Text style={[styles.photoText, { color: colors.mutedForeground }]}>Tap to upload photos</Text>
                </View>
              </Pressable>
            ) : (
              <View style={{ gap: 12 }}>
                <View style={wf.rowCenter}>
                  <Feather name="check" size={16} color="#16a34a" />
                  <Text style={{ color: "#16a34a", fontSize: 13, fontFamily: "Inter_500Medium" }}>
                    {totalPhotos} photo{totalPhotos > 1 ? "s" : ""} added
                  </Text>
                </View>
                <ReorderablePhotoGrid
                  photos={gridPhotos}
                  onEdit={editPhotoAt}
                  onRemove={removePhotoAt}
                  onReorder={reorderPhotos}
                  onDragActive={setPhotoDragging}
                  trailing={
                    totalPhotos < 5 ? (
                      <Pressable style={[wf.thumbAdd, { borderColor: colors.border }]} onPress={pickPhoto}>
                        <Feather name="plus" size={20} color={colors.mutedForeground} />
                      </Pressable>
                    ) : null
                  }
                />
              </View>
            )}
                {showShareScan && !isFromImport ? (
                  <View style={[wf.scanRow, { marginTop: 12 }, photos.length === 0 && { opacity: 0.5 }]}>
                    <View style={[wf.rowCenter, { flex: 1 }]}>
                      <Sparkles size={16} color="#F97316" />
                      <View style={{ flex: 1 }}>
                        <Text style={wf.scanTitle}>ShareScan</Text>
                        <Text style={[wf.scanSub, { color: colors.mutedForeground }]}>Generate your listing with AI</Text>
                      </View>
                    </View>
                    {isAiGenerating ? (
                      <ActivityIndicator color="#14b8a6" />
                    ) : (
                      <Switch
                        disabled={photos.length === 0}
                        value={aiScanEnabled}
                        onValueChange={(checked) => {
                          setAiScanEnabled(checked);
                          if (checked) handleAiAutofill();
                          else clearAiFields();
                        }}
                        trackColor={{ true: WEB_GREEN }}
                      />
                    )}
                  </View>
                ) : null}
            {showErrors && errors.photos ? <Text style={wf.error}>{errors.photos}</Text> : null}
          </View>


          {/* Details card */}
          <View style={[wf.card, { backgroundColor: colors.card, borderColor: colors.border, gap: 20 }]}>
            {/* What are you sharing? */}
            <View style={{ gap: 12 }}>
              <Text style={[wf.heading, { color: colors.foreground }]}>What are you sharing?</Text>
              <TextInput
                style={[styles.input, { borderColor: colors.border, color: colors.foreground, backgroundColor: colors.card }]}
                placeholder="e.g., Baby Stroller, Power Drill..."
                placeholderTextColor={colors.mutedForeground}
                value={name}
                editable={!readOnly}
                onChangeText={setName}
                onBlur={() => { commitText(); detectItemCategory(name); }}
              />
              {showErrors && errors.name ? <Text style={wf.error}>{errors.name}</Text> : null}
              <Pressable
                style={[wf.select, { borderColor: colors.border, backgroundColor: colors.card }]}
                disabled={readOnly}
                onPress={() => setItemTypeVisible(true)}
              >
                <Text style={{ flex: 1, fontSize: 15, fontFamily: "Inter_400Regular", color: itemType ? colors.foreground : colors.mutedForeground }}>
                  {itemType || "Item type"}
                </Text>
                <Feather name="chevron-down" size={18} color={colors.mutedForeground} />
              </Pressable>
              {showErrors && errors.itemType ? <Text style={wf.error}>{errors.itemType}</Text> : null}
            </View>

            {/* Features and Details */}
            <View style={[wf.section, { borderTopColor: colors.border }]}>
              <Text style={[wf.heading, { color: colors.foreground }]}>Features and Details</Text>
              <TextInput
                style={[
                  styles.input,
                  styles.textArea,
                  { borderColor: colors.border, color: colors.foreground, backgroundColor: colors.card },
                ]}
                value={description}
                editable={!readOnly}
                onChangeText={setDescription}
                onBlur={commitText}
                multiline
                numberOfLines={4}
              />
              {showErrors && errors.description ? <Text style={wf.error}>{errors.description}</Text> : null}
            </View>

            {/* Original Price */}
            <View style={[wf.section, { borderTopColor: colors.border }]}>
              <Text style={[wf.heading, { color: colors.foreground }]}>Original Price</Text>
              <View style={wf.grid4}>
                {ORIGINAL_VALUES.map((v) => {
                  const active = originalValue === v;
                  return (
                    <Pressable
                      key={v}
                      style={[wf.gridBtn, active ? wf.gridBtnActive : { backgroundColor: colors.card, borderColor: colors.border }]}
                      disabled={readOnly}
                      onPress={() => setOriginalValue(v)}
                    >
                      <Text style={[wf.gridBtnText, { color: active ? "#000" : colors.foreground }]}>{v}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {showErrors && errors.originalValue ? <Text style={wf.error}>{errors.originalValue}</Text> : null}
            </View>

            {/* Condition */}
            <View style={[wf.section, { borderTopColor: colors.border }]}>
              <Text style={[wf.heading, { color: colors.foreground }]}>Condition</Text>
              <View style={wf.grid4}>
                {CONDITIONS.map((c) => {
                  const active = condition === c;
                  return (
                    <Pressable
                      key={c}
                      style={[wf.gridBtn, active ? wf.gridBtnActive : { backgroundColor: colors.card, borderColor: colors.border }]}
                      disabled={readOnly}
                      onPress={() => setCondition(c)}
                    >
                      <Text style={[wf.gridBtnText, { color: active ? "#000" : colors.foreground }]}>{c}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {showErrors && errors.condition ? <Text style={wf.error}>{errors.condition}</Text> : null}
            </View>

            {/* ShareCoin tier preview */}
            {tier ? (
              <View style={[wf.section, { borderTopColor: colors.border }]}>
                {tierCoins !== null ? <ShareCoinValueCard tier={tier} value={tierCoins} /> : null}
              </View>
            ) : null}

            {/* Location */}
            <View style={wf.locationRow}>
              <Text style={[wf.heading, { color: colors.foreground }]}>Location</Text>
              <Pressable
                style={[wf.pill, { borderColor: colors.border }]}
                disabled={readOnly}
                onPress={() => setLocationVisible(true)}
              >
                <Feather name="map-pin" size={14} color={colors.foreground} />
                <Text style={{ fontSize: 13, color: colors.foreground, fontFamily: "Inter_500Medium" }} numberOfLines={1}>
                  {locality || postalCode || "Set location"}
                </Text>
              </Pressable>
            </View>
            {showErrors && errors.location ? <Text style={wf.error}>{errors.location}</Text> : null}

            {/* Neighbours can */}
            <View style={[wf.section, { borderTopColor: colors.border }]}>
              <View>
                <Text style={[wf.heading, { color: colors.foreground }]}>Neighbours can</Text>
                <Text style={[wf.helper, { color: colors.mutedForeground, marginTop: 2 }]}>Select one or more options</Text>
                </View>
              <View style={wf.grid2}>
                {SHARE_MODES.map((m) => {
                  const active = modes[m.key];
                  const isGiftBtn = m.key === "isGift";
                  const disabled = !isGiftBtn && modes.isGift;
                  return (
                    <Pressable
                      key={m.key}
                      disabled={disabled || readOnly}
                      style={[
                        wf.modeBtn,
                        active
                          ? isGiftBtn
                            ? { backgroundColor: "#ec4899", borderColor: "#ec4899" }
                            : wf.gridBtnActive
                          : { backgroundColor: colors.card, borderColor: colors.border },
                        disabled ? { opacity: 0.5 } : null,
                      ]}
                      onPress={() => toggleMode(m.key)}
                    >
                      <Feather name={m.icon} size={16} color={active ? (isGiftBtn ? "#fff" : "#000") : colors.foreground} />
                      <Text style={[wf.modeText, { color: active ? (isGiftBtn ? "#fff" : "#000") : colors.foreground }]}>{m.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {showErrors && errors.modes ? <Text style={wf.error}>{errors.modes}</Text> : null}

              {(modes.isLendable || modes.isRentable || modes.isSwappable) && tier ? (
                <View style={{ gap: 12, marginTop: 4 }}>
                  {/* Borrow card */}
                  {overBorrowRentCap && (modes.isLendable || modes.isRentable) ? (
                    <Text testID="over-cap-message" style={wf.error}>{overCapMessage(valuation?.borrowRentCap)}</Text>
                  ) : null}

                  {modes.isLendable && !overBorrowRentCap ? (
                    <View style={[wf.infoCard, { backgroundColor: "#f0fdfa", borderColor: "#ccfbf1" }]}>
                      <View style={[wf.rowCenter, { flexWrap: "wrap" }]}>
                        <ShareCoinIcon size={14} />
                        <Text style={{ fontSize: 14, color: "#0f766e", fontFamily: "Inter_700Bold" }}>Borrow Rate:</Text>
                        <Text style={wf.infoValue}>
                          {tierCoins ?? "—"}
                          <Text style={{ fontFamily: "Inter_400Regular", color: "#000" }}> ShareCoins<Text style={{ fontFamily: "Inter_300Light", fontSize: 12 }}>/week</Text></Text>
                        </Text>
                      </View>
                      <View style={[wf.infoDivider, { borderTopColor: "#ccfbf1", paddingLeft: 20 }]}>
                        <Text style={wf.infoLabel}>
                          Trust Deposit:{" "}
                          <Text style={wf.infoValueSm}>{valuation ? formatMoney(Math.round(valuation.borrowDepositBase)) : "—"}</Text>
                        </Text>
                        <Text style={wf.infoNote} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>Amount varies based on borrower's trust score.</Text>
                      </View>
                      {maxChargeBlock("#ccfbf1", 20, "borrower")}
                    </View>
                  ) : null}

                  {/* Rental card */}
                  {modes.isRentable && !overBorrowRentCap ? (
                    <View style={[wf.infoCard, { backgroundColor: "#ecfdf5", borderColor: "#d1fae5" }]}>
                      <View style={[wf.rowCenter, { flexWrap: "wrap" }]}>
                        <Feather name="dollar-sign" size={16} color="#059669" />
                        <Text style={{ fontSize: 14, color: "#047857", fontFamily: "Inter_700Bold" }}>Rental Rate:</Text>
                        <Text style={{ color: "#6b7280" }}>$</Text>
                        <TextInput
                          style={[wf.smallInput, { width: 64 }]}
                          editable={!readOnly}
                          onLayout={(e) => setRateInputX(e.nativeEvent.layout.x)}
                          keyboardType="number-pad"
                          value={rateInput !== null ? rateInput : rentalRate !== null ? String(rentalRate) : ""}
                          placeholder="—"
                          onFocus={() => setRateInput(rentalRate !== null ? String(rentalRate) : "")}
                          onChangeText={setRateInput}
                          onBlur={() => {
                            const val = parseInt(rateInput ?? "", 10);
                            if (isNaN(val) || val < 1) setRateInput(null);
                          }}
                        />
                        <Text style={{ fontSize: 12, color: "#6b7280" }}>/week</Text>
                      </View>
                      <View style={[wf.suggestRow, { marginLeft: rateInputX }]}>
                        <Sparkles size={12} color="#F97316" style={{ flexShrink: 0 }} />
                        <Text style={wf.suggestAi}>
                          Suggested: {rentalDefaultRate !== null ? `${formatMoney(rentalDefaultRate)}/wk` : "—"}
                        </Text>
                      </View>
                      <View style={[wf.infoDivider, { borderTopColor: "#d1fae5" }]}>
                        <View style={wf.rowCenter}>
                          <Text style={wf.infoLabel}>Security Deposit:</Text>
                          <Text style={{ color: "#6b7280" }}>$</Text>
                          <TextInput
                            style={[wf.smallInput, { width: 80 }]}
                            editable={!readOnly}
                            onLayout={(e) => setDepositInputX(e.nativeEvent.layout.x)}
                            keyboardType="number-pad"
                            value={depositInput !== null && !depositLoweredNotice ? depositInput : rentalDeposit !== null ? String(rentalDeposit) : ""}
                            placeholder="—"
                            onFocus={() => setDepositInput(rentalDeposit !== null ? String(rentalDeposit) : "")}
                            onChangeText={(text) => {
                              // Never more than the item is worth.
                              const val = parseInt(text, 10);
                              const over = !!valuation && !isNaN(val) && val > valuation.replacementValue;
                              setDepositOverMax(over);
                              setDepositInput(over && valuation ? String(Math.round(valuation.replacementValue)) : text);
                            }}
                            onBlur={() => {
                              const val = parseInt(depositInput ?? "", 10);
                              if (isNaN(val) || val < 0) setDepositInput(null);
                            }}
                          />
                        </View>
                        <View style={[wf.suggestRow, { marginLeft: depositInputX }]}>
                          <Sparkles size={12} color="#F97316" style={{ flexShrink: 0 }} />
                          <Text style={wf.suggestAi}>
                            Suggested: {rentalDefaultDeposit !== null ? formatMoney(rentalDefaultDeposit) : "—"}
                          </Text>
                        </View>
                        {depositLoweredNotice ? <Text testID="deposit-lowered-notice" style={wf.error}>{depositLoweredNotice}</Text> : null}
                        {depositUnderMinimum ? <Text testID="deposit-under-minimum" style={wf.error}>{rentalDepositMinimumMessage(depositMinimum)}</Text> : null}
                        {depositOverMax ? <Text testID="deposit-over-max" style={wf.error}>Cannot exceed the maximum charge if not returned.</Text> : null}
                      </View>
                      {maxChargeBlock("#d1fae5", 0, "renter")}
                      <View style={[wf.infoDivider, { borderTopColor: "#d1fae5", gap: 4 }]}>
                        <View style={wf.feeRow}>
                          <Text style={wf.feeLabel}>Platform fee</Text>
                          <Text style={[wf.feeValue, { color: "#059669" }]}>0% until June 1, 2027</Text>
                        </View>
                        <View style={wf.feeRow}>
                          <Text style={wf.feeLabel}>Multi-week rentals (14–27 days)</Text>
                          <Text style={[wf.feeValue, { color: "#0d9488" }]}>10% off</Text>
                        </View>
                        <View style={wf.feeRow}>
                          <Text style={wf.feeLabel}>Monthly rentals (28+ days)</Text>
                          <Text style={[wf.feeValue, { color: "#0d9488" }]}>20% off</Text>
                        </View>
                      </View>
                    </View>
                  ) : null}

                  {/* Swap card */}
                  {modes.isSwappable ? (
                    <View style={[wf.infoCard, { backgroundColor: "#e6fbf5", borderColor: "rgba(13,206,161,0.2)" }]}>
                      <View style={[wf.rowCenter, { flexWrap: "wrap" }]}>
                        <Feather name="repeat" size={16} color={WEB_GREEN} />
                        <Text style={{ fontSize: 14, color: "#0BB88C", fontFamily: "Inter_700Bold" }}>Swap Value:</Text>
                      <Pressable style={wf.swapBadge} onPress={() => setShowSwapTooltip((v) => !v)} accessibilityRole="button" accessibilityLabel="Swap value. Tap for details.">
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                          <Text style={{ fontSize: 12, color: "#0f766e", fontFamily: "Inter_500Medium" }}>{TIER_SUBTITLES[tier]}:</Text>
                          <ShareCoinIcon size={12} />
                          <Text style={{ fontSize: 12, color: "#0f766e", fontFamily: "Inter_500Medium" }}>{tierCoins ?? "—"}</Text>
                          <Feather name="info" size={11} color="#0f766e" />
                        </View>
                      </Pressable>
                      </View>
                      {showSwapTooltip ? (
                        <Text style={[wf.suggest, { color: "#6b7280", alignSelf: "flex-start" }]}>
                          ShareCoins cover the difference in value.
                        </Text>
                      ) : null}
                      <View style={[wf.infoDivider, { borderTopColor: "rgba(13,206,161,0.2)", gap: 8 }]}>
                        <Text style={{ fontSize: 12, color: "#0BB88C", fontFamily: "Inter_400Regular" }}>
                          What would you like to trade for?
                        </Text>
                        <TextInput
                          style={[wf.smallInput, { width: "100%", paddingVertical: 8 }]}
                          placeholder="e.g. baby monitor, stroller, or similar"
                          placeholderTextColor="#9ca3af"
                          value={swapDesiredItem}
                          editable={!readOnly}
                          onChangeText={setSwapDesiredItem}
                        />
                        {swapDesiredItem ? (
                          <View style={wf.rowCenter}>
                            <Feather name="bell" size={14} color="#6b7280" />
                            <Text style={{ flex: 1, fontSize: 12, color: "#6b7280" }}>
                              You'll be notified when a matching item is listed
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>

            {/* Availability Period — not for gifts */}
            {!modes.isGift ? (
              <View style={[wf.section, { borderTopColor: colors.border }]}>
                <Text style={[wf.heading, { color: colors.foreground }]}>Availability Period</Text>
                <View style={wf.availRow}>
                  {([{ key: "indefinitely", label: "Indefinitely" }, ...AVAILABILITY_OPTIONS] as { key: AvailabilityOption; label: string }[]).map((o) => {
                    const active = availability === o.key;
                    return (
                      <Pressable
                        key={o.key}
                        disabled={readOnly}
                        style={[wf.availBtn, active ? { backgroundColor: colors.primary, borderColor: colors.primary } : { borderColor: colors.border }]}
                        onPress={() => chooseAvailability(o.key)}
                      >
                        <Text style={{ fontSize: 13, fontFamily: "Inter_500Medium", color: active ? colors.primaryForeground : colors.foreground }}>
                          {o.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Pressable
                  style={[wf.customBtn, availability === "custom" ? { backgroundColor: colors.primary } : null]}
                  disabled={readOnly}
                  onPress={() => setAvailability("custom")}
                >
                  <Text style={{ fontSize: 12, fontFamily: "Inter_500Medium", color: availability === "custom" ? colors.primaryForeground : colors.mutedForeground }}>
                    Custom dates
                  </Text>
                </Pressable>
                {availability === "custom" ? (
                  <View style={[wf.customBox, { borderColor: colors.border, backgroundColor: colors.muted }]}>
                    <View style={{ flex: 1, gap: 6 }}>
                      <Text style={[styles.label, { color: colors.foreground }]}>Available From</Text>
                      <TextInput
                        style={[styles.input, { borderColor: colors.border, color: colors.foreground, backgroundColor: colors.card }]}
                        placeholder="YYYY-MM-DD"
                        placeholderTextColor={colors.mutedForeground}
                        value={availableFrom}
                        editable={!readOnly}
                        onChangeText={setAvailableFrom}
                        autoCapitalize="none"
                        keyboardType="numbers-and-punctuation"
                      />
                    </View>
                    <View style={{ flex: 1, gap: 6 }}>
                      <Text style={[styles.label, { color: colors.foreground }]}>Available Until</Text>
                      <TextInput
                        style={[styles.input, { borderColor: colors.border, color: colors.foreground, backgroundColor: colors.card }]}
                        placeholder="YYYY-MM-DD"
                        placeholderTextColor={colors.mutedForeground}
                        value={availableTo}
                        editable={!readOnly}
                        onChangeText={setAvailableTo}
                        autoCapitalize="none"
                        keyboardType="numbers-and-punctuation"
                      />
                    </View>
                  </View>
                ) : null}
                {showErrors && errors.dates ? <Text style={wf.error}>{errors.dates}</Text> : null}
              </View>
            ) : null}
          </View>


          {/* A locked item is read-only: there is nothing to save. */}
          {readOnly ? null : (
          <Pressable
            testID="item-form-submit"
            style={[styles.submitBtn, { backgroundColor: colors.primary, opacity: submitting ? 0.7 : 1 }]}
            onPress={() => {
              if (isLocked(user, "canList")) {
                showAlert("Verify your email first", `Please verify your email address to ${mode === "edit" ? "edit" : "list"} items.`, [
                  { text: "Not now", style: "cancel" },
                  { text: "Verify email", onPress: () => router.push("/verify-email-prompt" as never) },
                ]);
                return;
              }
              setShowErrors(true);
              onSubmit();
            }}
            disabled={submitting || (wantsBorrowRent && isLoadingValuation)}
          >
            {submitting ? (
              <ActivityIndicator color={colors.primaryForeground} />
            ) : wantsBorrowRent && isLoadingValuation ? (
              <Text testID="publish-waiting" style={[styles.submitBtnText, { color: colors.primaryForeground }]}>{STILL_WORKING_MESSAGE}</Text>
            ) : (
              <Text style={[styles.submitBtnText, { color: colors.primaryForeground }]}>{submitLabel}</Text>
            )}
          </Pressable>
          )}

          {mode === "edit" ? (
            <View style={{ gap: 10, marginTop: 8 }}>
              <Pressable
                testID="delete-item"
                accessibilityRole="button"
                style={[wf.outlineBtn, { borderColor: "#fecaca", opacity: busy ? 0.6 : 1 }]}
                onPress={onDelete}
                disabled={busy}
              >
                <Feather name="trash-2" size={16} color="#dc2626" />
                <Text style={{ fontSize: 14, fontFamily: "Inter_500Medium", color: "#dc2626" }}>Delete item</Text>
              </Pressable>
            </View>
          ) : null}
        </ScrollView>

      {/* Item type picker (the web form's Select) */}
      <Modal visible={itemTypeVisible} transparent animationType="fade" onRequestClose={() => setItemTypeVisible(false)}>
        <Pressable style={wf.overlay} onPress={() => setItemTypeVisible(false)}>
          <View style={[wf.sheet, { backgroundColor: colors.card }]}>
            {ITEM_TYPES.map((type) => (
              <Pressable
                key={type}
                style={wf.sheetRow}
                onPress={() => {
                  setItemType(type);
                  setItemTypeVisible(false);
                }}
              >
                <Text style={{ flex: 1, fontSize: 15, color: colors.foreground, fontFamily: itemType === type ? "Inter_600SemiBold" : "Inter_400Regular" }}>
                  {type}
                </Text>
                {itemType === type ? <Feather name="check" size={16} color={colors.primary} /> : null}
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>

      {/* Change location */}
      <Modal visible={locationVisible} transparent animationType="fade" onRequestClose={() => setLocationVisible(false)}>
        <Pressable style={wf.overlay} onPress={() => setLocationVisible(false)}>
          <Pressable style={[wf.sheet, { backgroundColor: colors.card, gap: 14, padding: 18 }]} onPress={() => {}}>
            <Text style={[wf.heading, { color: colors.foreground }]}>Change location</Text>
            <Text style={[wf.helper, { color: colors.mutedForeground }]}>Postal code: the first three characters are enough (e.g. V6B).</Text>
            <TextInput
              style={[styles.input, { borderColor: colors.border, color: colors.foreground, backgroundColor: colors.card }]}
              value={postalCode}
              onChangeText={(text) => {
                setPostalCode(text.toUpperCase());
                setLocality("");
              }}
              placeholder="Postal code (e.g. V6B)"
              placeholderTextColor={colors.mutedForeground}
              autoCapitalize="characters"
            />
            <Pressable style={[styles.submitBtn, { backgroundColor: colors.primary, marginTop: 0 }]} onPress={() => setLocationVisible(false)}>
              <Text style={[styles.submitBtnText, { color: colors.primaryForeground }]}>Apply</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

    </>
  );
}

const styles = StyleSheet.create({
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    fontFamily: "Inter_400Regular",
  },
  textArea: {
    minHeight: 90,
    textAlignVertical: "top",
  },
  photoBox: {
    height: 96,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "dashed",
    overflow: "hidden",
  },
  photoPlaceholder: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  photoText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
  },
  label: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
  },
  submitBtn: {
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: "center",
    marginTop: 4,
  },
  submitBtnText: {
    color: "#fff",
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
  scroll: {
    padding: 16,
    gap: 18,
  },
});

const wf = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 14, padding: 16, gap: 12 },
  heading: { fontSize: 16, fontFamily: "Inter_600SemiBold" },
  helper: { fontSize: 12, fontFamily: "Inter_400Regular" },
  error: { fontSize: 13, fontFamily: "Inter_500Medium", color: "#dc2626" },
  rowCenter: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  section: { gap: 12, borderTopWidth: 1, paddingTop: 16 },
  thumbRow: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  thumbWrap: { width: 64, height: 64 },
  thumb: { width: 64, height: 64, borderRadius: 8, borderWidth: 1, borderColor: "#e5e7eb" },
  thumbAdd: { width: 64, height: 64, borderRadius: 8, borderWidth: 2, borderStyle: "dashed", alignItems: "center", justifyContent: "center" },
  firstBadge: { position: "absolute", top: -4, left: -4, width: 16, height: 16, borderRadius: 8, backgroundColor: "#22c55e", alignItems: "center", justifyContent: "center" },
  scanRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, padding: 12, borderRadius: 10, backgroundColor: "#f0fdfa" },
  scanTitle: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: "#1f2937" },
  scanSub: { fontSize: 12, fontFamily: "Inter_400Regular" },
  select: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 13 },
  grid4: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  gridBtn: { flexGrow: 1, flexBasis: "22%", minHeight: 48, borderWidth: 1, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 4, alignItems: "center", justifyContent: "center" },
  gridBtnActive: { backgroundColor: "#0DCEA1", borderColor: "#0DCEA1" },
  gridBtnText: { fontSize: 11, fontFamily: "Inter_500Medium", textAlign: "center" },
  tierBox: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, gap: 2 },
  tierSub: { fontSize: 10, fontFamily: "Inter_500Medium", color: "#0d9488" },
  tierValue: { fontSize: 14, fontFamily: "Inter_700Bold" },
  locationRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  pill: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, maxWidth: "60%" },
  grid2: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  modeBtn: { flexGrow: 1, flexBasis: "45%", minHeight: 56, borderWidth: 1, borderRadius: 8, paddingVertical: 8, alignItems: "center", justifyContent: "center", gap: 4 },
  modeText: { fontSize: 13, fontFamily: "Inter_500Medium" },
  infoCard: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 6 },
  infoValue: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: "#1f2937" },
  infoValueSm: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#1f2937" },
  infoLabel: { fontSize: 12, fontFamily: "Inter_500Medium", color: "#374151" },
  infoNote: { fontSize: 10, fontFamily: "Inter_400Regular", color: "#9ca3af", marginTop: 2 },
  infoDivider: { borderTopWidth: 1, paddingTop: 8, marginTop: 4, gap: 2 },
  smallInput: { borderWidth: 1, borderColor: "#e5e7eb", borderRadius: 6, paddingHorizontal: 6, paddingVertical: 4, fontSize: 14, fontFamily: "Inter_600SemiBold", color: "#1f2937", backgroundColor: "#fff" },
  suggest: { fontSize: 10, fontFamily: "Inter_400Regular", color: "#047857" },
  suggestAi: { fontSize: 11, fontFamily: "Inter_400Regular", color: "#F59E0B" },
  suggestRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  feeRow: { flexDirection: "row", justifyContent: "space-between" },
  feeLabel: { fontSize: 12, color: "#4b5563", fontFamily: "Inter_400Regular" },
  feeValue: { fontSize: 12, fontFamily: "Inter_400Regular" },
  swapBadge: { alignSelf: "flex-start", backgroundColor: "#fff", borderWidth: 1, borderColor: "#0f766e", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  availRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  availBtn: { flexGrow: 1, borderWidth: 1, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 10, alignItems: "center" },
  customBtn: { alignItems: "center", paddingVertical: 8, borderRadius: 8, marginTop: -8 },
  customBox: { flexDirection: "row", gap: 12, padding: 12, borderWidth: 1, borderRadius: 10 },
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.5)", alignItems: "center", justifyContent: "center", padding: 24 },
  sheet: { width: "100%", maxWidth: 400, borderRadius: 16, overflow: "hidden" },
  sheetRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 18, paddingVertical: 14 },
  outlineBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderWidth: 1, borderRadius: 12, paddingVertical: 12 },
});
