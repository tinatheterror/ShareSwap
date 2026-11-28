import { Navbar } from "@/components/shared/navbar";
import { useAiConsent } from "@/components/ai-consent";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Slider } from "@/components/ui/slider";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { WishlistFulfillmentPopup } from "@/components/wishlist-fulfillment-popup";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { formatDisplayName } from "@/lib/utils";
import { getImportedPhotos, clearImportedPhotos } from "@/lib/import-store";
import {
  calculateSecurityDeposit,
  formatDeposit,
} from "@/lib/deposit-calculator";
import {
  calculateRentalRate,
  calculateRentalDeposit,
  validateRentalRate,
  validateRentalDeposit,
  formatCurrency,
} from "@/lib/rental-calculator";
import { usePricingBands, shareCoinTierFor, shareCoinsForTierFromBands } from "@/lib/pricing-bands";
import { formatMoney } from "@/lib/money";

const overCapMessage = (cap: number | null | undefined) => `Items valued over ${cap ? formatMoney(cap) : "the limit"} can't be borrowed or rented yet. You can still list it for swap or gift.`;
import { MaxChargeNote } from "@/components/shared/max-charge-note";
import { shouldStartValuation, publishValuationStep } from "@/lib/valuation-flow";
import {
  getSwapEligibility,
  getAcceptableSwapsLabel,
} from "@/lib/swap-calculator";
import { useLocation, useSearch } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { useVerification } from "@/hooks/use-verification";
import { isLocked } from "@/lib/verification-capabilities";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import * as z from "zod";
import {
  Upload,
  MapPin,
  X,
  CheckCircle,
  Download,
  HandHeart,
  DollarSign,
  ArrowLeftRight,
  Gift,
  Sparkles,
  Calendar,
  ChevronDown,
  Lightbulb,
  Coins,
  AlertTriangle,
  Info,
  Plus,
  Check,
  Bell,
  RotateCcw,
  RotateCw,
  Pencil,
  Package,
} from "lucide-react";
import { useState, useEffect, useRef, useCallback } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { ShareCoinValueCard } from "@/components/sharecoin-value-card";
import ReactCrop, { type Crop, type PixelCrop } from "react-image-crop";
import "react-image-crop/dist/ReactCrop.css";
import sharesmartIcon from "@/assets/sharesmart-icon.png";
import { Switch } from "@/components/ui/switch";
import { motion, AnimatePresence } from "framer-motion";

const ITEM_TYPES = [
  "Baby & Kids",
  "Clothing & Accessories",
  "Electronics",
  "Hobbies & Collectibles",
  "Home & Kitchen",
  "Tools & Equipment",
] as const;

const CONDITIONS = ["New / Like New", "Good", "Fair", "Well Loved"] as const;

const ORIGINAL_VALUES = [
  "Under $50",
  "$50–$199",
  "$200–$499",
  "$500+",
] as const;

const TIER_NAMES: Record<number, string> = {
  1: "Tier 1 – Budget Friendly",
  2: "Tier 2 – Everyday Household Item",
  3: "Tier 3 – Premium Item",
  4: "Tier 4 – High Value Item",
};

const TIER_LABELS: Record<number, string> = {
  1: "Tier 1",
  2: "Tier 2",
  3: "Tier 3",
  4: "Tier 4",
};

const TIER_SUBTITLES: Record<number, string> = {
  1: "Budget Friendly",
  2: "Everyday Household Item",
  3: "Premium Item",
  4: "High Value Item",
};

const baseFormSchema = z
  .object({
    name: z.string().min(1, "Name is required"),
    brand: z.string().optional(),
    description: z.string().min(10, "Please provide a detailed description"),
    itemType: z.string().min(1, "Item type is required"),
    condition: z.string().min(1, "Condition is required"),
    originalValue: z.string().min(1, "Original value is required"),
    isLendable: z.boolean().default(true),
    isSwappable: z.boolean().default(false),
    isRentable: z.boolean().default(false),
    isGift: z.boolean().default(false),
    swapDesiredItem: z.string().optional(),
    swapNotifyOnMatch: z.boolean().default(false),
    availableFromDate: z.string().optional(),
    availableToDate: z.string().optional(),
    securityDeposit: z.coerce
      .number()
      .min(0, "Security deposit must be positive")
      .optional(),
    postalCode: z.string().optional(),
    latitude: z.number().optional(),
    longitude: z.number().optional(),
  })
  .refine(
    (data) =>
      data.isLendable || data.isSwappable || data.isRentable || data.isGift,
    { message: "Please select at least one option", path: ["isLendable"] },
  );

const formSchema = baseFormSchema.refine(
  (data) => {
    return data.postalCode || (data.latitude && data.longitude);
  },
  {
    message: "Location is required - please enter a postal code",
    path: ["postalCode"],
  },
);

interface LendPageProps {
  isModal?: boolean;
  onClose?: () => void;
}

// ─── Confetti data (deterministic, no Math.random) ───────────────────────────
const CONFETTI_PALETTE = [
  "#FF6B6B", "#FFD93D", "#6BCB77", "#4D96FF",
  "#FF6B9D", "#A78BFA", "#0DCEA1", "#FB923C",
];
const CONFETTI_PIECES = Array.from({ length: 24 }, (_, i) => ({
  left: 5 + ((i * 37 + 11) % 90),
  delay: ((i * 60) % 550) / 1000,
  w: 7 + (i % 4) * 2,
  h: 5 + (i % 3) * 2,
  color: CONFETTI_PALETTE[i % CONFETTI_PALETTE.length],
  rotate: i % 2 === 0 ? 720 : -720,
  duration: 1.8 + (i % 5) * 0.2,
}));

// ─── Inline puzzle-people SVG (same geometry as mobile) ──────────────────────
function PuzzlePeopleIcon() {
  return (
    <svg width="88" height="55" viewBox="0 0 80 50" xmlns="http://www.w3.org/2000/svg">
      {/* Left piece – slate blue */}
      <path d="M1,1 L40,1 L40,17 C40,17 50,17 50,25 C50,33 40,33 40,33 L40,49 L1,49 Z" fill="#6E82C8" />
      {/* Right piece – yellow */}
      <path d="M40,1 L79,1 L79,49 L40,49 L40,33 C40,33 50,33 50,25 C50,17 40,17 40,17 Z" fill="#F5C542" />
      {/* Left person – head */}
      <circle cx="20" cy="13" r="6" fill="#FAB87F" />
      {/* Left person – body */}
      <path d="M10,38 Q10,26 20,26 Q30,26 30,38 L30,46 L10,46 Z" fill="#2B5FD9" />
      {/* Right person – head */}
      <circle cx="59" cy="13" r="6" fill="#FAB87F" />
      {/* Right person – body */}
      <path d="M50,38 Q50,26 59,26 Q68,26 68,38 L68,46 L50,46 Z" fill="#1F2937" />
      {/* Outer border */}
      <rect x="1" y="1" width="78" height="48" rx="3" fill="none" stroke="#1F2937" strokeWidth="2" />
      {/* Connector outline */}
      <path d="M40,1 L40,17 C40,17 50,17 50,25 C50,33 40,33 40,33 L40,49" fill="none" stroke="#1F2937" strokeWidth="2" />
    </svg>
  );
}

function MatchModal({
  match,
  listedItemData,
  onDone,
}: {
  match: any;
  listedItemData: any;
  onDone: () => void;
}) {
  const { toast } = useToast();
  const requesterName =
    formatDisplayName(match.username) || match.firstName || "your neighbour";

  // Auto-notify the wishlist owner as soon as the modal appears
  useEffect(() => {
    if (!listedItemData?.id) return;
    apiRequest("POST", "/api/wishlist-match-notification", {
      itemId: listedItemData.id,
      wishlistId: match.id,
      wishlistOwnerId: match.userId,
    }).catch(() => {
      // Notification failed silently — listing still succeeded
    });
  }, []);

  const coins = (() => {
    if (match.neededDate && match.returnDate) {
      const days =
        Math.ceil(
          (new Date(match.returnDate).getTime() -
            new Date(match.neededDate).getTime()) /
            (1000 * 60 * 60 * 24),
        ) + 1;
      return 10 + Math.min(days, 10);
    }
    return 10;
  })();

  return (
    <motion.div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      {/* Confetti burst */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        {CONFETTI_PIECES.map((piece, i) => (
          <motion.div
            key={i}
            className="absolute rounded-sm"
            style={{
              left: `${piece.left}%`,
              top: 0,
              width: piece.w,
              height: piece.h,
              backgroundColor: piece.color,
            }}
            initial={{ y: -50, opacity: 0, rotate: 0 }}
            animate={{ y: 520, opacity: [0, 1, 1, 0], rotate: piece.rotate }}
            transition={{ duration: piece.duration, delay: piece.delay, ease: "easeIn" }}
          />
        ))}
      </div>

      <motion.div
        className="bg-white rounded-2xl max-w-md w-full shadow-2xl overflow-hidden"
        initial={{ scale: 0.8, opacity: 0, y: 50 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.8, opacity: 0, y: 50 }}
        transition={{ type: "spring", damping: 20, stiffness: 300 }}
      >
        {/* Header */}
        <div className="bg-gradient-to-r from-teal-500 to-teal-600 p-6 text-white text-center relative">
          <motion.div
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            transition={{ type: "spring", delay: 0.2, damping: 10 }}
            className="mb-3 flex justify-center"
          >
            <PuzzlePeopleIcon />
          </motion.div>
          <motion.h2
            className="text-2xl font-bold"
            initial={{ y: 20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.3 }}
          >
            It's a Match!
          </motion.h2>
          <motion.p
            className="text-white/90 mt-1"
            initial={{ y: 20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.35 }}
          >
            You matched with {requesterName}
          </motion.p>
        </div>

        {/* Match details */}
        <div className="p-6">
          <motion.div
            initial={{ y: 30, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.5 }}
            className="border-2 border-teal-400 bg-gradient-to-br from-teal-50 to-white rounded-xl p-4 shadow-lg mb-5"
          >
            <div className="flex items-center gap-2 mb-3">
              <h3 className="font-bold text-lg text-gray-900">{match.itemName}</h3>
              <CheckCircle className="h-5 w-5 text-teal-500 shrink-0" />
            </div>

            {match.description && (
              <p className="text-gray-600 text-sm mb-4">{match.description}</p>
            )}

            <div className="flex items-center flex-wrap gap-3 text-sm text-gray-600 mb-4">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 bg-gradient-to-r from-teal-400 to-teal-500 rounded-full flex items-center justify-center">
                  <span className="text-white font-bold text-sm">
                    {requesterName.charAt(0).toUpperCase()}
                  </span>
                </div>
                <span className="font-medium">{requesterName}</span>
              </div>
              {match.distance && (
                <span className="flex items-center gap-1 text-gray-500">
                  <MapPin className="h-4 w-4" />
                  {match.distance}
                </span>
              )}
              {match.neededDate && (
                <span className="flex items-center gap-1 text-teal-600">
                  <Calendar className="h-4 w-4" />
                  <span className="font-medium">
                    {new Date(match.neededDate).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                    })}
                    {match.returnDate &&
                      ` – ${new Date(match.returnDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`}
                  </span>
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-2xl">🪙</span>
              <span style={{ color: "#0D9488" }} className="font-semibold">
                Earn {coins} ShareCoins for helping!
              </span>
            </div>
          </motion.div>

          {/* Confirmation copy */}
          <motion.p
            className="text-gray-600 text-center text-sm mb-6"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.65 }}
          >
            We've let them know your item matches what they're looking for. If
            they want it, they'll send you a request.
          </motion.p>

          <motion.div
            initial={{ y: 20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.7 }}
          >
            <Button
              onClick={onDone}
              className="w-full h-12 bg-gradient-to-r from-teal-500 to-teal-600 hover:from-teal-600 hover:to-teal-700 text-white font-semibold shadow-lg"
            >
              Got it
            </Button>
          </motion.div>
        </div>
      </motion.div>
    </motion.div>
  );
}

export default function LendPage({ isModal, onClose }: LendPageProps = {}) {
  const { toast } = useToast();
  const { user } = useAuth();
  const { requireCapability } = useVerification();
  const listingLocked = isLocked(user as any, "canList");
  const [, navigate] = useLocation();
  const searchString = useSearch();
  const searchParams = new URLSearchParams(searchString);
  const editItemId = searchParams.get("edit");
  const prefillItemName = searchParams.get("prefill");
  const swapReturnTo = searchParams.get("swapReturnTo");
  const isEditMode = !!editItemId;

  const [selectedPhotos, setSelectedPhotos] = useState<File[]>([]);
  const [photoPreviewUrls, setPhotoPreviewUrls] = useState<string[]>([]);
  const [existingPhotos, setExistingPhotos] = useState<string[]>([]);
  const [isLoadingLocation, setIsLoadingLocation] = useState(false);
  const [showLocationModal, setShowLocationModal] = useState(false);
  const [detectedLocality, setDetectedLocality] = useState<string>("");
  const [matchedWishlists, setMatchedWishlists] = useState<any[]>([]);
  const [showMatchingModal, setShowMatchingModal] = useState(false);
  const [selectedWishlistMatch, setSelectedWishlistMatch] = useState<any>(null);
  const [listedItemData, setListedItemData] = useState<any>(null);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<"user" | "environment">(
    "environment",
  );
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const isMobileDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

  const startCamera = useCallback(async () => {
    try {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: cameraFacing } },
        audio: false,
      });
      streamRef.current = stream;
      setIsCameraOpen(true);
      // Delay to ensure video element is mounted after state update
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          // iOS Safari requires explicit play() call after setting srcObject
          videoRef.current.onloadedmetadata = () => {
            videoRef.current?.play().catch(() => {});
          };
          // Fallback: some iOS versions don't fire onloadedmetadata reliably
          videoRef.current.play().catch(() => {});
        }
      }, 50);
    } catch (err) {
      toast({
        title: "Camera unavailable",
        description:
          "Could not access camera. Please check your browser permissions.",
        variant: "destructive",
      });
    }
  }, [cameraFacing, toast]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setIsCameraOpen(false);
  }, []);

  const capturePhoto = useCallback(() => {
    if (!videoRef.current || !canvasRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], `camera-${Date.now()}.jpg`, {
          type: "image/jpeg",
        });
        setSelectedPhotos((prev) => [...prev, file]);
        const reader = new FileReader();
        reader.onload = () =>
          setPhotoPreviewUrls((prev) => [...prev, reader.result as string]);
        reader.readAsDataURL(file);
        toast({
          title: "Photo captured!",
          description: "You can take more or proceed.",
        });
      },
      "image/jpeg",
      0.85,
    );
  }, [toast]);

  const handleMobileCameraCapture = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      if (e.target.files && e.target.files.length > 0) {
        const file = e.target.files[0];
        setSelectedPhotos((prev) => [...prev, file]);
        const reader = new FileReader();
        reader.onload = () =>
          setPhotoPreviewUrls((prev) => [...prev, reader.result as string]);
        reader.readAsDataURL(file);
        toast({
          title: "Photo captured!",
          description: "You can take more or proceed.",
        });
      }
      if (e.target) e.target.value = "";
    },
    [toast],
  );

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const [isAiGenerating, setIsAiGenerating] = useState(false);
  const [aiScanEnabled, setAiScanEnabled] = useState(false);
  const [isFromImport, setIsFromImport] = useState(false);
  const [isFromSwap, setIsFromSwap] = useState(false);


  // Photo editor state
  const [editingPhotoIdx, setEditingPhotoIdx] = useState<number | null>(null);
  const [editOriginalSrc, setEditOriginalSrc] = useState<string>("");
  const [editPhotoSrc, setEditPhotoSrc] = useState<string>("");
  const [editRotation, setEditRotation] = useState<number>(0);
  const [editCrop, setEditCrop] = useState<Crop | undefined>(undefined);
  const [editCompletedCrop, setEditCompletedCrop] = useState<PixelCrop | null>(
    null,
  );
  const [isApplyingRotation, setIsApplyingRotation] = useState(false);
  const editImgRef = useRef<HTMLImageElement>(null);

  const applyRotationToImage = (
    src: string,
    rotation: number,
  ): Promise<string> =>
    new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const swapped = rotation === 90 || rotation === 270;
        const w = swapped ? img.naturalHeight : img.naturalWidth;
        const h = swapped ? img.naturalWidth : img.naturalHeight;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d")!;
        ctx.save();
        ctx.translate(w / 2, h / 2);
        ctx.rotate((rotation * Math.PI) / 180);
        ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
        ctx.restore();
        resolve(canvas.toDataURL("image/jpeg", 0.95));
      };
      img.src = src;
    });

  const defaultCrop = (): Crop => ({
    unit: "%",
    x: 5,
    y: 5,
    width: 90,
    height: 90,
  });

  const openPhotoEditor = (idx: number) => {
    const src = photoPreviewUrls[idx];
    setEditingPhotoIdx(idx);
    setEditOriginalSrc(src);
    setEditPhotoSrc(src);
    setEditRotation(0);
    setEditCrop(defaultCrop());
    setEditCompletedCrop(null);
  };

  const handleRotate = async (dir: "cw" | "ccw") => {
    const next = (editRotation + (dir === "cw" ? 90 : -90) + 360) % 360;
    setEditRotation(next);
    setIsApplyingRotation(true);
    const rotated = await applyRotationToImage(editOriginalSrc, next);
    setEditPhotoSrc(rotated);
    setEditCrop(defaultCrop());
    setEditCompletedCrop(null);
    setIsApplyingRotation(false);
  };

  const saveEditedPhoto = () => {
    if (editingPhotoIdx === null || !editImgRef.current) return;
    const img = editImgRef.current;
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    let finalCanvas: HTMLCanvasElement;
    if (
      editCompletedCrop &&
      editCompletedCrop.width > 0 &&
      editCompletedCrop.height > 0
    ) {
      const sx = nw / img.width;
      const sy = nh / img.height;
      finalCanvas = document.createElement("canvas");
      finalCanvas.width = Math.round(editCompletedCrop.width * sx);
      finalCanvas.height = Math.round(editCompletedCrop.height * sy);
      finalCanvas
        .getContext("2d")!
        .drawImage(
          img,
          Math.round(editCompletedCrop.x * sx),
          Math.round(editCompletedCrop.y * sy),
          Math.round(editCompletedCrop.width * sx),
          Math.round(editCompletedCrop.height * sy),
          0,
          0,
          finalCanvas.width,
          finalCanvas.height,
        );
    } else {
      finalCanvas = document.createElement("canvas");
      finalCanvas.width = nw;
      finalCanvas.height = nh;
      finalCanvas.getContext("2d")!.drawImage(img, 0, 0);
    }
    finalCanvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], `edited-${Date.now()}.jpg`, {
          type: "image/jpeg",
        });
        const url = URL.createObjectURL(blob);
        setSelectedPhotos((prev) => {
          const n = [...prev];
          n[editingPhotoIdx!] = file;
          return n;
        });
        setPhotoPreviewUrls((prev) => {
          const n = [...prev];
          n[editingPhotoIdx!] = url;
          return n;
        });
        setEditingPhotoIdx(null);
      },
      "image/jpeg",
      0.92,
    );
  };
  const [showWishlistFulfillmentPopup, setShowWishlistFulfillmentPopup] =
    useState(false);
  const [availabilityOption, setAvailabilityOption] = useState<
    "indefinitely" | "1month" | "3months" | "6months" | "1year" | "custom"
  >("indefinitely");

  // Fetch existing item data if in edit mode
  const { data: editItem, isLoading: isLoadingEditItem } = useQuery({
    queryKey: [`/api/items/${editItemId}`],
    enabled: isEditMode && !!editItemId,
  });
  // From the moment a request is accepted until its return (or handoff) is over and every claim is settled, the whole form is read-only.
  const formLocked = isEditMode && !!(editItem as any)?.editLocked;
  // Requests only asked for: changing what they were made against declines them, after the owner confirms.
  const pendingRequestCount = isEditMode ? Number((editItem as any)?.pendingRequestCount ?? 0) : 0;

  // Auto-detect location on page load if not already set
  useEffect(() => {
    const currentPostalCode = form.getValues("postalCode");
    if (!currentPostalCode) {
      // First try user's saved location preferences
      if (user?.defaultPostalCode) {
        form.setValue("postalCode", user.defaultPostalCode);
        if (user?.defaultCity) {
          setDetectedLocality(user.defaultCity);
        }
        // Geocode the postal code to get coordinates
        const geocodePostalCode = async () => {
          try {
            const response = await fetch(
              `/api/geo/geocode?query=${encodeURIComponent(user.defaultPostalCode || "")}`,
            );
            if (response.ok) {
              const data = await response.json();
              if (data.lat && data.lon) {
                form.setValue("latitude", data.lat);
                form.setValue("longitude", data.lon);
              }
            }
          } catch (e) {
            console.log("Geocoding saved postal code failed:", e);
          }
        };
        geocodePostalCode();
        // GPS disabled — no fallback to browser geolocation
      }
    }
  }, [user?.defaultPostalCode, user?.defaultCity]);

  const [isDetectingCategory, setIsDetectingCategory] = useState(false);
  const [itemTypeGlow, setItemTypeGlow] = useState(false);
  const [tierGlow, setTierGlow] = useState(false);
  const lastDetectedName = useRef("");
  const previousTier = useRef<number | null>(null);

  const form = useForm<z.input<typeof baseFormSchema>, unknown, z.output<typeof baseFormSchema>>({
    resolver: zodResolver(isEditMode ? baseFormSchema : formSchema),
    defaultValues: {
      name: "",
      description: "",
      itemType: "",
      condition: "",
      originalValue: "",
      isLendable: false,
      isSwappable: false,
      isRentable: false,
      isGift: false,
      swapDesiredItem: "",
      swapNotifyOnMatch: false,
      availableFromDate: undefined,
      availableToDate: undefined,
      securityDeposit: undefined,
      postalCode: "",
      latitude: undefined,
      longitude: undefined,
    },
  });

  const watchItemType = form.watch("itemType");
  const watchCondition = form.watch("condition");
  const watchOriginalValue = form.watch("originalValue");
  const watchName = form.watch("name");
  const watchDescription = form.watch("description");

  // Check if we have at least one photo (used for tier calculation and validation)
  const hasPhotos = selectedPhotos.length > 0 || existingPhotos.length > 0;

  // The ShareCoin tier comes only from the owner's price range and the condition, read from the server's table (the same one
  // the server uses): never from the AI value.
  const bands = usePricingBands();
  const calculatedTier =
    watchCondition && watchOriginalValue && watchItemType && hasPhotos
      ? shareCoinTierFor(watchOriginalValue, watchCondition, bands)
      : null;
  const shareCoinValue = shareCoinsForTierFromBands(calculatedTier, bands);

  // The replacement value (the maximum charge if the item is not returned) exists for borrow and rent only. The server works it out
  // (the AI's estimate, or the fallback) and signs it; the owner cannot change it.
  type ListingValue = {
    token: string;
    currency: string;
    valuationSource: "ai" | "fallback";
    maxCharge: number;
    borrowDepositBase: number;
    rentalDeposit: number;
    rentalWeeklyRate: number;
    borrowRentBlocked: boolean;
    borrowRentCap: number | null;
    borrowRentMessage: string | null;
  };
  const [listingValue, setListingValue] = useState<ListingValue | null>(null);
  const [valuationStatus, setValuationStatus] = useState<"idle" | "loading" | "unavailable" | "error">("idle");
  // The signed value, handed back when the listing is created.
  const valuationTokenRef = useRef<string | null>(null);
  const valuedKeyRef = useRef<string | null>(null);
  const valuationSeq = useRef(0);
  // The newest request still running, and the last value it (or an earlier one) delivered: publishing waits on the first and uses the second.
  const valuationInFlightRef = useRef<Promise<ListingValue | null> | null>(null);
  const latestValueRef = useRef<ListingValue | null>(null);
  const [valuationMessage, setValuationMessage] = useState<string | null>(null);
  const valuationTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  // What the owner has finished typing (set on blur, never per keystroke).
  const [committedName, setCommittedName] = useState("");
  const [committedDescription, setCommittedDescription] = useState("");
  const watchBorrow = form.watch("isLendable");
  const watchRent = form.watch("isRentable");
  const wantsBorrowRent = !!(watchBorrow || watchRent);

  // Rental rate state
  const [customRentalRate, setCustomRentalRate] = useState<number | null>(null);
  const [rentalRateInput, setRentalRateInput] = useState<string>("");
  const [rentalDepositInput, setRentalDepositInput] = useState<string>("");
  const [rentalRateWarning, setRentalRateWarning] = useState<string | null>(
    null,
  );
  const [customRentalDeposit, setCustomRentalDeposit] = useState<number | null>(
    null,
  );
  const [rentalDepositWarning, setRentalDepositWarning] = useState<
    string | null
  >(null);

  // Populate form when editing an existing item
  useEffect(() => {
    if (editItem && isEditMode) {
      const item = editItem as any;
      const lat = item.latitude ? parseFloat(item.latitude) : undefined;
      const lng = item.longitude ? parseFloat(item.longitude) : undefined;
      const originalVal = item.originalValue || "";
      form.reset({
        name: item.name || "",
        description: item.description || "",
        itemType: item.itemType || "",
        brand: item.brand || "",
        condition: item.condition || "",
        originalValue: originalVal,
        isLendable: item.isLendable || false,
        isSwappable: item.isSwappable || false,
        isRentable: item.isRentable || false,
        isGift: item.isGift || false,
        swapDesiredItem: item.swapDesiredItem || "",
        swapNotifyOnMatch: item.swapNotifyOnMatch || false,
        availableFromDate: item.availableFromDate || undefined,
        availableToDate: item.availableToDate || undefined,
        securityDeposit: item.securityDeposit || undefined,
        postalCode: item.address || "",
        latitude: lat,
        longitude: lng,
      });
      // What the AI looks at starts as the saved item, so only a real change starts a new valuation.
      setCommittedName(item.name || "");
      setCommittedDescription(item.description || "");
      if (item.dollarsPrice) {
        setCustomRentalRate(Number(item.dollarsPrice));
      }
      if (item.securityDeposit && Number(item.securityDeposit) > 0) {
        setCustomRentalDeposit(Number(item.securityDeposit));
      }
      setTimeout(() => {
        if (originalVal) {
          form.setValue("originalValue", originalVal, {
            shouldDirty: false,
            shouldValidate: false,
          });
        }
        if (item.condition) {
          form.setValue("condition", item.condition, {
            shouldDirty: false,
            shouldValidate: false,
          });
        }
        if (item.itemType) {
          form.setValue("itemType", item.itemType, {
            shouldDirty: false,
            shouldValidate: false,
          });
        }
      }, 100);
      if (item.photos && item.photos.length > 0) {
        setExistingPhotos(item.photos);
      }
      // If we have coordinates but no address, reverse geocode to get the address
      if (lat && lng && !item.address) {
        (async () => {
          try {
            const response = await fetch(
              `https://api-bdc.net/data/reverse-geocode?latitude=${lat}&longitude=${lng}&localityLanguage=en&key=bdc_4ab1a85e94d34be09afcd6d3c03f8bd3`,
            );
            if (response.ok) {
              const data = await response.json();
              const postcode = data.postcode || "";
              const locality = data.locality || data.city || "";
              if (postcode) {
                form.setValue("postalCode", postcode);
              }
              if (locality) {
                setDetectedLocality(locality);
              }
            }
          } catch (e) {
            console.log("Reverse geocoding for edit failed");
          }
        })();
      }
    }
  }, [editItem, isEditMode]);

  // Pre-fill item name when coming from wishlist "I Have This Item!" button
  useEffect(() => {
    if (prefillItemName && !isEditMode) {
      form.setValue("name", prefillItemName);
      // Also detect the item category for prefilled names
      detectItemCategory(prefillItemName);
    }
  }, [prefillItemName, isEditMode]);

  // Pre-fill from marketplace import (screenshot analysis)
  useEffect(() => {
    if (isEditMode) return;
    const raw = sessionStorage.getItem("shareswap_import_data");
    if (!raw) return;
    try {
      const data = JSON.parse(raw);
      sessionStorage.removeItem("shareswap_import_data");
      if (data.name) form.setValue("name", data.name);
      if (data.description) form.setValue("description", data.description);
      if (data.condition) {
        const conditionMap: Record<string, string> = {
          "Like New": "New / Like New",
          New: "New / Like New",
          "New / Like New": "New / Like New",
          Good: "Good",
          Fair: "Fair",
          "Well Loved": "Well Loved",
        };
        const mapped = conditionMap[data.condition] || data.condition;
        form.setValue("condition", mapped);
      }
      if (data.itemType) form.setValue("itemType", data.itemType);
      if (data.originalValue) form.setValue("originalValue", data.originalValue);
      if (data.name) detectItemCategory(data.name);
      setIsFromImport(true);
    } catch {}
  }, [isEditMode]);

  // Pre-fill from completed swap (item the user just received)
  useEffect(() => {
    if (isEditMode) return;
    const raw = sessionStorage.getItem("shareswap_swap_prefill");
    if (!raw) return;
    try {
      const data = JSON.parse(raw);
      sessionStorage.removeItem("shareswap_swap_prefill");
      if (data.name) {
        form.setValue("name", data.name);
        detectItemCategory(data.name);
      }
      if (data.description) form.setValue("description", data.description);
      if (data.originalValue) form.setValue("originalValue", data.originalValue);
      if (data.condition) {
        const conditionMap: Record<string, string> = {
          "Like New": "New / Like New",
          "New": "New / Like New",
          "New / Like New": "New / Like New",
          "Good": "Good",
          "Fair": "Fair",
          "Well Loved": "Well Loved",
        };
        const mapped = conditionMap[data.condition] || data.condition;
        form.setValue("condition", mapped);
      }
      if (Array.isArray(data.photos) && data.photos.length > 0) {
        setExistingPhotos(data.photos);
      }
      setIsFromSwap(true);
    } catch {}
  }, [isEditMode]);

  // Pre-fill photos from marketplace import (selected screenshots)
  useEffect(() => {
    if (isEditMode) return;
    const files = getImportedPhotos();
    if (files.length === 0) return;
    clearImportedPhotos();
    setIsFromImport(true);
    setSelectedPhotos((prev) => [...prev, ...files]);
    const readAsDataURL = (file: File): Promise<string> =>
      new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => resolve("");
        reader.readAsDataURL(file);
      });
    Promise.all(files.map(readAsDataURL)).then((urls) => {
      setPhotoPreviewUrls((prev) => [...prev, ...urls]);
    });
  }, [isEditMode]);

  // Resize and compress a File to a JPEG data URL (max 1024px, 80% quality)
  const compressPhoto = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        // Fall back: read as data URL directly
        const reader = new FileReader();
        reader.onerror = reject;
        reader.onload = () => resolve(reader.result as string);
        reader.readAsDataURL(file);
      };
      img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        try {
          const MAX = 1024;
          let { width, height } = img;
          if (width > MAX || height > MAX) {
            if (width > height) { height = Math.round((height * MAX) / width); width = MAX; }
            else { width = Math.round((width * MAX) / height); height = MAX; }
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          canvas.getContext("2d")!.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL("image/jpeg", 0.8));
        } catch {
          // Canvas failed (e.g. tainted) — fall back to full FileReader
          const reader = new FileReader();
          reader.onerror = reject;
          reader.onload = () => resolve(reader.result as string);
          reader.readAsDataURL(file);
        }
      };
      img.src = objectUrl;
    });

  // Convert files to compressed base64 for AI valuation / autofill
  const getPhotoDataUrls = async (): Promise<string[]> => {
    if (isEditMode && existingPhotos.length > 0) {
      // Editing: the kept photos come first, then the new ones, as they are saved, so the estimate is of the same three photos.
      const kept = await Promise.all(existingPhotos.slice(0, 3).map(async (url, index) => {
        try {
          const blob = await (await fetch(url, { credentials: "include" })).blob();
          return new File([blob], `existing-${index}.jpg`, { type: blob.type || "image/jpeg" });
        } catch {
          return null;
        }
      }));
      const files = [...kept.filter((file): file is File => !!file), ...selectedPhotos].slice(0, 3);
      return Promise.all(files.map(compressPhoto));
    }
    return Promise.all(selectedPhotos.slice(0, 3).map(compressPhoto));
  };

  const mapOriginalPrice = (priceStr: string): string => {
    const price = parseFloat(priceStr.replace(/[^0-9.]/g, ""));
    if (isNaN(price)) return "";
    if (price < 50) return "Under $50";
    if (price < 200) return "$50–$199";
    if (price < 500) return "$200–$499";
    return "$500+";
  };

  const applyAiData = (data: {
    title: string;
    description: string;
    condition: string;
    category: string;
    brand?: string;
    model?: string;
    originalPrice: string;
  }) => {
    if (data.title) {
      // Prepend brand to name only if the title doesn't already start with it
      let nameWithBrand = data.title;
      if (data.brand) {
        const titleLower = data.title.toLowerCase();
        const brandLower = data.brand.toLowerCase();
        if (!titleLower.startsWith(brandLower)) {
          nameWithBrand = `${data.brand} ${data.title}`;
        }
      }
      form.setValue("name", nameWithBrand.split(/\s+/).slice(0, 5).join(" ").toLowerCase());
    }
    if (data.brand) form.setValue("brand", data.brand);
    if (data.description) {
      // If a model was detected, prepend "Brand Model — " to the description
      if (data.model) {
        const prefix = data.brand ? `${data.brand} ${data.model}` : data.model;
        const descWithModel = `${prefix} — ${data.description}`;
        form.setValue("description", descWithModel);
      } else {
        form.setValue("description", data.description);
      }
    }
    if (data.condition) {
      const fuzzyConditionMap: Record<string, string> = {
        new: "New / Like New",
        "like new": "New / Like New",
        "new/like new": "New / Like New",
        "new / like new": "New / Like New",
        excellent: "New / Like New",
        good: "Good",
        "very good": "Good",
        fair: "Fair",
        okay: "Fair",
        used: "Fair",
        "well loved": "Well Loved",
        poor: "Well Loved",
        worn: "Well Loved",
      };
      const normalised = data.condition.trim().toLowerCase();
      const resolved = (CONDITIONS as readonly string[]).includes(
        data.condition.trim(),
      )
        ? data.condition.trim()
        : fuzzyConditionMap[normalised] || "Good";
      form.setValue("condition", resolved);
    }
    if (
      data.category &&
      (ITEM_TYPES as readonly string[]).includes(data.category)
    ) {
      form.setValue("itemType", data.category);
    }
    if (data.originalPrice) {
      const mapped = mapOriginalPrice(data.originalPrice);
      if (mapped) form.setValue("originalValue", mapped);
    }
    if (data.title) detectItemCategory(data.title);
    commitDetails();
  };

  const clearAiFields = () => {
    form.setValue("name", "");
    form.setValue("description", "");
    form.setValue("condition", "");
    form.setValue("itemType", "");
    form.setValue("originalValue", "");
    commitDetails();
  };

  const { ensureAiConsent } = useAiConsent();

  // ShareScan is optional. Turning it on names OpenAI and what is shared first (the one "AI for listings" consent); on "Not now" it stays off.
  const handleScanToggle = async (checked: boolean) => {
    if (checked) {
      if (!(await ensureAiConsent("ai_listings"))) return;
      setAiScanEnabled(true);
      void handleAiAutofill();
    } else {
      setAiScanEnabled(false);
      clearAiFields();
    }
  };

  const handleAiAutofill = async () => {
    if (selectedPhotos.length === 0) return;
    setIsAiGenerating(true);
    try {
      const dataUrls = await getPhotoDataUrls();
      const response = await apiRequest("POST", "/api/listings/ai-generate", {
        imageDataUrls: dataUrls,
      });
      const aiData = await response.json();
      if (!response.ok) throw new Error(aiData.error || "Failed");
      applyAiData(aiData);
      // Auto-apply catalog MSRP if a confident match was found
      if (aiData.catalogMatch?.msrp > 0) {
        const mapped = mapOriginalPrice(String(aiData.catalogMatch.msrp));
        if (mapped) form.setValue("originalValue", mapped);
      }
      toast({
        title: "Listing details generated",
        description: "Review and edit before publishing.",
      });
    } catch (err) {
      console.error("ShareScan error:", err);
      toast({
        title: "Couldn't generate listing details. Try again.",
        variant: "destructive",
      });
      setAiScanEnabled(false);
    } finally {
      setIsAiGenerating(false);
    }
  };

  // The details the value is worked out from, as one key: what was valued is compared with what is about to be published.
  const liveValuationKey = () =>
    JSON.stringify([
      form.getValues("name"), form.getValues("description"), form.getValues("brand") ?? "", form.getValues("itemType"),
      form.getValues("condition"), form.getValues("originalValue"),
      selectedPhotos.map((photo) => `${photo.name}:${photo.size}`), existingPhotos,
    ]);

  // Asks the server for the value (borrow and rent only). It hands back the previous signed value, so the server can tell a repeat from
  // an automatic re-estimate (it limits those, and only re-estimates while the value is the fallback).
  const requestListingValue = (): Promise<ListingValue | null> => {
    const run = fetchListingValue();
    valuationInFlightRef.current = run;
    void run.finally(() => {
      if (valuationInFlightRef.current === run) valuationInFlightRef.current = null;
    });
    return run;
  };

  // Waits for any estimate still running (it can take about a minute when the AI searches the web), then returns the value for exactly
  // what is on the form, asking again only if the details moved on since.
  const ensureListingValue = async (): Promise<ListingValue | null> => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const running = valuationInFlightRef.current;
      const step = publishValuationStep({
        inFlight: !!running,
        hasToken: !!valuationTokenRef.current,
        tokenMatchesForm: valuedKeyRef.current === liveValuationKey(),
      });
      if (step === "wait") {
        await running!.catch(() => null);
        continue; // a newer request may have replaced it while it ran
      }
      if (step === "use") return latestValueRef.current;
      return requestListingValue();
    }
    return latestValueRef.current;
  };

  const fetchListingValue = async (): Promise<ListingValue | null> => {
    const seq = ++valuationSeq.current;
    setValuationMessage(null);
    const key = liveValuationKey();
    setValuationStatus("loading");
    try {
      const photos = await getPhotoDataUrls();
      const response = await apiRequest("POST", "/api/valuation/preview", {
        name: form.getValues("name"),
        description: form.getValues("description") || "",
        itemType: form.getValues("itemType") || "",
        category: form.getValues("itemType") || "",
        brand: form.getValues("brand") || undefined,
        condition: form.getValues("condition"),
        originalValue: form.getValues("originalValue"),
        photos,
        isLendable: !!form.getValues("isLendable"),
        isRentable: !!form.getValues("isRentable"),
        valuationToken: valuationTokenRef.current || undefined,
      });
      const data = await response.json();
      if (seq !== valuationSeq.current) return null; // a newer request is the one that counts
      const next: ListingValue = {
        token: data.valuationToken,
        currency: data.currency,
        valuationSource: data.valuationSource,
        maxCharge: Number(data.maxCharge ?? data.replacementValue),
        borrowDepositBase: Number(data.borrowDepositBase),
        rentalDeposit: Number(data.rentalDeposit),
        rentalWeeklyRate: Number(data.rentalWeeklyRate),
        borrowRentBlocked: !!data.borrowRentBlocked,
        borrowRentCap: data.borrowRentCap ?? null,
        borrowRentMessage: data.borrowRentMessage ?? null,
      };
      valuationTokenRef.current = next.token;
      valuedKeyRef.current = key;
      latestValueRef.current = next;
      setListingValue((previous) => {
        // A different value means the rental rate and deposit start again from the server's numbers.
        if ((!previous || previous.maxCharge !== next.maxCharge) && !(isEditMode && Number((editItem as any)?.replacementValue) === next.maxCharge)) {
          setCustomRentalRate(null);
          setCustomRentalDeposit(null);
          setRentalRateWarning(null);
        }
        return next;
      });
      setValuationStatus("idle");
      return next;
    } catch (error: any) {
      if (seq !== valuationSeq.current) return null;
      valuationTokenRef.current = null;
      valuedKeyRef.current = null;
      latestValueRef.current = null;
      setListingValue(null);
      if (error?.code === "BORROW_RENT_CANADA_ONLY") {
        // Borrowing and renting are for items in Canada for now: say so, and keep swap and gift publishable.
        setValuationStatus("idle");
        setValuationMessage(error.message || "Borrowing and renting are only available for items in Canada for now. You can still list this item for swap or gift.");
        return null;
      }
      if (error?.code === "AI_CONSENT_REQUIRED") {
        // Consent was withdrawn: borrow and rent go back to unselected unless it is given again.
        setValuationStatus("idle");
        if (!(await ensureAiConsent("ai_listings")) && !isEditMode) {
          form.setValue("isLendable", false);
          form.setValue("isRentable", false);
        }
        return null;
      }
      setValuationStatus(error?.code === "VALUATION_UNAVAILABLE" ? "unavailable" : "error");
      if (error?.code !== "VALUATION_UNAVAILABLE") console.error("Failed to get the item's value:", error);
      return null;
    }
  };

  // The value is worked out when the listing has what it needs and borrow or rent is selected, and again, by itself, when the owner
  // finishes editing: a field's blur, a photo added or removed, a choice made. Never per keystroke; the short wait only lets several of
  // those settle into one request. The server counts the automatic re-estimates and stops at its limit.
  const valuationTrigger = JSON.stringify([
    committedName, committedDescription, watchItemType, watchCondition, watchOriginalValue,
    selectedPhotos.map((photo) => `${photo.name}:${photo.size}`), existingPhotos,
  ]);
  // Editing: the value is worked out again, by itself, when something the AI looks at differs from the saved item (photos, condition,
  // category, name or details), or when the item has no value yet. An item with a live request keeps its value and is never re-valued.
  const savedItem = isEditMode ? (editItem as any) : null;
  const editValuationDue = !savedItem ? false : !formLocked && (
    !(Number(savedItem.replacementValue) > 0)
    || selectedPhotos.length > 0
    || JSON.stringify(existingPhotos) !== JSON.stringify(savedItem.photos || [])
    || committedName !== (savedItem.name || "")
    || committedDescription !== (savedItem.description || "")
    || (!!watchItemType && watchItemType !== (savedItem.itemType || ""))
    || (!!watchCondition && watchCondition !== (savedItem.condition || ""))
  );
  useEffect(() => {
    if (isEditMode && (!savedItem || !editValuationDue)) return; // nothing the AI looks at changed: the saved item keeps its value
    if (valuationTimeoutRef.current) {
      clearTimeout(valuationTimeoutRef.current);
      valuationTimeoutRef.current = null;
    }
    if (!wantsBorrowRent) {
      // Swap and gift listings have no value and never call the AI.
      valuationSeq.current += 1;
      valuationTokenRef.current = null;
      valuedKeyRef.current = null;
      latestValueRef.current = null;
      setListingValue(null);
      setValuationMessage(null);
      setValuationStatus("idle");
      return;
    }
    // It starts in the background as soon as these are filled in, so it is ready by publish.
    if (!shouldStartValuation({ wantsBorrowRent, name: committedName, condition: watchCondition, originalValue: watchOriginalValue, hasPhotos })) return;
    if (valuationTokenRef.current && valuedKeyRef.current === liveValuationKey()) return; // already valued exactly this
    valuationTimeoutRef.current = setTimeout(() => {
      valuationTimeoutRef.current = null;
      void requestListingValue();
    }, 800);
    return () => {
      if (valuationTimeoutRef.current) {
        clearTimeout(valuationTimeoutRef.current);
        valuationTimeoutRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsBorrowRent, valuationTrigger, isEditMode, editValuationDue]);

  // Takes what the owner has typed so far as final (after ShareScan fills fields, or a field loses focus).
  const commitDetails = () => {
    setCommittedName(form.getValues("name") || "");
    setCommittedDescription(form.getValues("description") || "");
  };

  // What the owner sees for the item's value: the one just worked out, or an existing item's stored one (edit mode).
  const editValue = isEditMode && editItem ? Number((editItem as any).replacementValue) : 0;
  const effectiveValue: {
    currency: string;
    valuationSource: "ai" | "fallback" | null;
    maxCharge: number;
    borrowDepositBase: number | null;
    rentalDeposit: number | null;
    rentalWeeklyRate: number | null;
    blockedMessage: string | null;
  } | null = listingValue
    ? {
        currency: listingValue.currency,
        valuationSource: listingValue.valuationSource,
        maxCharge: listingValue.maxCharge,
        borrowDepositBase: listingValue.borrowDepositBase,
        rentalDeposit: listingValue.rentalDeposit,
        rentalWeeklyRate: listingValue.rentalWeeklyRate,
        blockedMessage: valuationMessage ?? null,
      }
    : editValue > 0
      ? {
          currency: (editItem as any).valuationCurrency || "CAD",
          valuationSource: (editItem as any).valuationSource ?? null,
          maxCharge: editValue,
          borrowDepositBase: calculateSecurityDeposit(editValue, 0, bands)?.baseDeposit ?? null,
          rentalDeposit: calculateRentalDeposit(editValue, bands)?.deposit ?? null,
          rentalWeeklyRate: calculateRentalRate(editValue, watchItemType || "", bands)?.weeklyRate ?? null,
          blockedMessage: null,
        }
      : null;

  const overBorrowRentCap = !!listingValue?.borrowRentBlocked;
  const [depositOverMax, setDepositOverMax] = useState(false);

  // Trigger tier glow animation when tier first appears
  useEffect(() => {
    if (calculatedTier && previousTier.current === null) {
      setTierGlow(true);
      setTimeout(() => setTierGlow(false), 1500);
    }
    previousTier.current = calculatedTier;
  }, [calculatedTier]);

  const detectItemCategory = async (itemName: string) => {
    if (
      !itemName ||
      itemName.length < 3 ||
      itemName === lastDetectedName.current
    )
      return;

    lastDetectedName.current = itemName;
    // Starts by itself as the name is typed, so a "Not now" is remembered until the page reloads.
    if (!(await ensureAiConsent("category_suggestion", { askOnce: true }))) return;
    setIsDetectingCategory(true);

    try {
      const response = await apiRequest("POST", "/api/detect-category", {
        itemName,
      });
      const data = await response.json();
      if (data.category && ITEM_TYPES.includes(data.category)) {
        form.setValue("itemType", data.category);
        setItemTypeGlow(true);
        setTimeout(() => setItemTypeGlow(false), 1500);
      }
    } catch (error) {
      console.error("Failed to detect category:", error);
    } finally {
      setIsDetectingCategory(false);
    }
  };

  // Get all community wishlists for matching
  const { data: allWishlists = [] } = useQuery({
    queryKey: ["/api/all-wishlists"],
  });

  // Smart matching function: requires substantial word coverage before showing match
  const isGoodMatch = (typed: string, wishlistName: string): boolean => {
    const typedWords = typed
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 0);
    const wishlistWords = wishlistName
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 0);

    // Check if any typed word substantially matches a wishlist word
    for (const typedWord of typedWords) {
      for (const wishlistWord of wishlistWords) {
        // Word must match at least 60% of the wishlist word OR be 5+ chars matching
        if (wishlistWord.startsWith(typedWord)) {
          const coverage = typedWord.length / wishlistWord.length;
          if (coverage >= 0.6 || typedWord.length >= 5) {
            return true;
          }
        }
        // Also check if wishlist word is fully contained in typed word
        if (typedWord.includes(wishlistWord) && wishlistWord.length >= 4) {
          return true;
        }
      }
    }
    return false;
  };

  // Check for wishlist matches when item name changes (for background tracking, no popup during typing)
  useEffect(() => {
    const itemName = form.watch("name");

    if (itemName && itemName.length >= 4 && Array.isArray(allWishlists)) {
      const matches = allWishlists.filter((wishlist: any) =>
        isGoodMatch(itemName, wishlist.itemName),
      );
      setMatchedWishlists(matches);
    } else {
      setMatchedWishlists([]);
    }
  }, [form.watch("name"), allWishlists]);

  const getCurrentLocation = async () => {
    setIsLoadingLocation(true);

    let latitude: number | null = null;
    let longitude: number | null = null;
    let postcode: string | null = null;
    let locality: string | null = null;
    let region: string | null = null;

    // Step 1: GPS disabled — skip browser geolocation

    // Step 2: Fallback to IP-based geolocation if browser geolocation failed
    if (!latitude && !longitude) {
      try {
        console.log("Trying IP-based geolocation...");
        const ipResponse = await fetch(
          "https://api.bigdatacloud.net/data/reverse-geocode-client",
        );
        if (ipResponse.ok) {
          const ipData = await ipResponse.json();
          console.log("IP geolocation response:", ipData);

          if (ipData.latitude && ipData.longitude) {
            latitude = ipData.latitude;
            longitude = ipData.longitude;
          }
          postcode = ipData.postcode || null;
          locality = ipData.locality || ipData.city || null;
          region = ipData.principalSubdivision || null;
        } else {
          console.log("IP geolocation failed with status:", ipResponse.status);
        }
      } catch (e) {
        console.log("IP-based geolocation failed:", e);
      }
    }

    // Step 3: If we have coordinates but no postal code, try reverse geocoding
    if (latitude && longitude && !postcode) {
      try {
        const bdcResponse = await fetch(
          `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${latitude}&longitude=${longitude}&localityLanguage=en`,
        );
        if (bdcResponse.ok) {
          const bdcData = await bdcResponse.json();
          console.log("Reverse geocode response:", bdcData);
          postcode = bdcData.postcode || postcode;
          locality = bdcData.locality || bdcData.city || locality;
          region = bdcData.principalSubdivision || region;
        }
      } catch (e) {
        console.log("Reverse geocoding failed");
      }
    }

    // Step 4: Determine success - coordinates OR city/region is enough
    const hasCoordinates = latitude !== null && longitude !== null;
    const hasLocation = hasCoordinates || locality || region;

    if (hasLocation) {
      // Save coordinates if we have them
      if (hasCoordinates) {
        form.setValue("latitude", latitude!);
        form.setValue("longitude", longitude!);
      }

      // Save postal code if we have it (enhancement, not required)
      if (postcode) {
        form.setValue("postalCode", postcode);
      }

      // Save locality for display
      const displayLocality = locality || region || "";
      if (displayLocality) {
        setDetectedLocality(displayLocality);
      }

      // No toast - auto-fill silently, UI shows the detected location
    } else {
      // Only show error if we truly have nothing (low confidence)
      toast({
        title: "Could Not Find Location",
        description: "Please enter your postal code manually.",
        variant: "destructive",
      });
    }

    setIsLoadingLocation(false);
  };

  const queryClient = useQueryClient();

  // The form's fields plus what the server needs to value and price a borrow or rent: the signed value, and the owner's rate and deposit
  // (which start at the server's numbers; the deposit is never more than the item is worth).
  const buildItemFormData = (data: z.infer<typeof formSchema>, latest: ListingValue | null) => {
    const formData = new FormData();
    selectedPhotos.forEach((photo) => {
      formData.append("photos", photo);
    });
    Object.entries(data).forEach(([key, value]) => {
      if (value !== null && value !== undefined) {
        formData.append(key, String(value));
      }
    });
    // Auto-enable notifications whenever a desired swap item is entered
    if (data.swapDesiredItem?.trim()) {
      formData.set("swapNotifyOnMatch", "true");
    }
    if ((data.isLendable || data.isRentable) && latest?.token) formData.append("valuationToken", latest.token);
    if (data.isRentable && latest) {
      formData.append("dollarsPrice", String(customRentalRate !== null ? customRentalRate : latest.rentalWeeklyRate));
      const deposit = customRentalDeposit !== null ? customRentalDeposit : latest.rentalDeposit;
      formData.append("rentalSecurityDeposit", String(Math.min(deposit, latest.maxCharge)));
    }
    return formData;
  };

  const createItemMutation = useMutation({
    mutationFn: async (data: z.infer<typeof formSchema>) => {
      // Require at least 1 photo
      if (selectedPhotos.length === 0 && existingPhotos.length === 0) {
        throw new Error("Please upload at least one photo of your item");
      }

      // Anything the owner changed since the value was worked out is valued again first, so what is published is what they saw.
      let latest = listingValue;
      const borrowOrRent = !!(data.isLendable || data.isRentable);
      if (borrowOrRent) {
        if (valuationTimeoutRef.current) {
          clearTimeout(valuationTimeoutRef.current);
          valuationTimeoutRef.current = null;
        }
        latest = await ensureListingValue();
      }
      try {
        const res = await apiRequest("POST", "/api/items", buildItemFormData(data, latest));
        return await res.json();
      } catch (error: any) {
        if (borrowOrRent && error?.code === "VALUATION_STALE") {
          valuationTokenRef.current = null;
          latest = await ensureListingValue();
          const res = await apiRequest("POST", "/api/items", buildItemFormData(data, latest));
          return await res.json();
        }
        throw error;
      }
    },
    onSuccess: (data) => {
      // Invalidate item queries to refresh lists
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/nearby-items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/user-items"] });
      // Refresh user so wallet balance updates and coin animation fires
      queryClient.invalidateQueries({ queryKey: ["/api/user"] });

      if (data?.borrowRentPending) {
        toast({
          title: "Listed. Borrowing and renting are waiting",
          description: "We couldn't estimate the value just now. We'll value it automatically and let you know so you can confirm and turn borrowing and renting on.",
        });
      }
      // Check if there are wishlist matches - show modal after listing
      setListedItemData(data);
      if (matchedWishlists.length > 0) {
        setSelectedWishlistMatch(matchedWishlists[0]);
        setShowMatchingModal(true);
      } else {
        toast({
          title: "Successfully Listed!",
          description: "Your item has been added to the ShareChest.",
        });
        // Show wishlist fulfillment popup after successful listing
        setShowWishlistFulfillmentPopup(true);
      }
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to list item",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // Saving an edit: warn first when it would decline pending requests, and ask again when the maximum charge came out different.
  type SaveRequest = { data: z.infer<typeof formSchema>; confirmDecline?: boolean; expectedMaxCharge?: number | null };
  const [declineWarning, setDeclineWarning] = useState<{ count: number; request: SaveRequest } | null>(null);
  const [valuationChange, setValuationChange] = useState<{ maxCharge: number; previous: number; request: SaveRequest } | null>(null);
  const changedPendingTriggers = (data: z.infer<typeof formSchema>): string[] => {
    const saved = (editItem as any) ?? {};
    const changed: string[] = [];
    if (data.originalValue && data.originalValue !== (saved.originalValue ?? "")) changed.push("originalValue");
    if (data.condition && data.condition !== (saved.condition ?? "")) changed.push("condition");
    if (data.description && data.description !== (saved.description ?? "")) changed.push("description");
    if (selectedPhotos.length > 0 || JSON.stringify(existingPhotos) !== JSON.stringify(saved.photos || [])) changed.push("photos");
    for (const flag of ["isLendable", "isRentable", "isSwappable", "isGift"] as const) {
      if (Boolean((data as any)[flag]) !== Boolean(saved[flag])) changed.push(flag);
    }
    if (data.isRentable && customRentalRate !== null && Number(customRentalRate) !== Number(saved.dollarsPrice ?? 0)) changed.push("dollarsPrice");
    if (data.isRentable && customRentalDeposit !== null && Number(customRentalDeposit) !== Number(saved.securityDeposit ?? 0)) changed.push("securityDeposit");
    return changed;
  };
  const submitEdit = (data: z.infer<typeof formSchema>) => {
    if (pendingRequestCount > 0 && changedPendingTriggers(data).length > 0) {
      setDeclineWarning({ count: pendingRequestCount, request: { data } });
      return;
    }
    updateItemMutation.mutate({ data });
  };

  // Update item mutation for edit mode
  const updateItemMutation = useMutation({
    mutationFn: async ({ data, confirmDecline, expectedMaxCharge: expectedOverride }: SaveRequest) => {
      if (selectedPhotos.length === 0 && existingPhotos.length === 0) {
        throw new Error("Please upload at least one photo of your item");
      }
      // Borrow or rent, with something the AI looks at changed: the new maximum charge is worked out (and was on the form) before saving.
      // The server works it out again from the same details and photos, so what is saved is what the owner saw. Over the cap blocks the save.
      let expectedMaxCharge: number | null = effectiveValue?.maxCharge ?? null;
      if (!formLocked && (data.isLendable || data.isRentable) && editValuationDue) {
        if (valuationTimeoutRef.current) {
          clearTimeout(valuationTimeoutRef.current);
          valuationTimeoutRef.current = null;
        }
        const latest = await ensureListingValue();
        if (latest?.borrowRentBlocked) throw new Error(overCapMessage(latest.borrowRentCap));
        if (latest && Number(latest.maxCharge) > 0) expectedMaxCharge = Number(latest.maxCharge);
      }
      if (expectedOverride !== undefined && expectedOverride !== null) expectedMaxCharge = expectedOverride;
      const formData = new FormData();

      // The photos the owner kept stay, and new ones are added after them (five at most).
      formData.append("existingPhotos", JSON.stringify(existingPhotos));
      selectedPhotos.forEach((photo) => {
        formData.append("photos", photo);
      });

      Object.entries(data).forEach(([key, value]) => {
        if (value !== null && value !== undefined) {
          formData.append(key, String(value));
        }
      });

      // Auto-enable notifications whenever a desired swap item is entered
      if (data.swapDesiredItem?.trim()) {
        formData.set("swapNotifyOnMatch", "true");
      }

      // The owner's rental rate and deposit (the deposit is never more than the item is worth). The value itself is the server's:
      // it works it out when borrow or rent is turned on, and again, by itself, when a fallback item's details change.
      // While a request is live the rate and deposit cannot change, so they are not sent.
      if (data.isRentable && effectiveValue && !formLocked) {
        formData.append("dollarsPrice", String(customRentalRate !== null ? customRentalRate : effectiveValue.rentalWeeklyRate ?? ""));
        const deposit = customRentalDeposit !== null ? customRentalDeposit : effectiveValue.rentalDeposit;
        if (deposit !== null) formData.append("rentalSecurityDeposit", String(Math.min(deposit, effectiveValue.maxCharge)));
      }

      // What the owner saw as the maximum charge: the server works it out again and refuses to save if it came out different.
      if (!formLocked && (data.isLendable || data.isRentable) && expectedMaxCharge !== null && expectedMaxCharge > 0) {
        formData.append("expectedMaxCharge", String(expectedMaxCharge));
      }
      if (confirmDecline) formData.append("confirmDeclinePending", "true");

      const res = await apiRequest(
        "PATCH",
        `/api/items/${editItemId}`,
        formData,
      );
      const result = await res.json();
      return result;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/nearby-items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/user-items"] });

      toast({
        title: "Item Updated!",
        description: "Your item has been successfully updated.",
      });
      navigate("/my-items");
    },
    onError: (error: Error & { code?: string; count?: number; maxCharge?: number; previousMaxCharge?: number }, request) => {
      // The server asks first: pending requests would be declined, or the maximum charge came out different from the one the owner saw.
      if (error.code === "PENDING_REQUESTS_WILL_BE_DECLINED") {
        setDeclineWarning({ count: Number(error.count ?? pendingRequestCount), request });
        return;
      }
      if (error.code === "VALUATION_CHANGED") {
        setValuationChange({ maxCharge: Number(error.maxCharge), previous: Number(error.previousMaxCharge), request });
        return;
      }
      if (error.code === "ITEM_LOCKED_ACTIVE_REQUEST") {
        // A request was accepted while the form was open: show it read-only.
        queryClient.invalidateQueries({ queryKey: [`/api/items/${editItemId}`] });
      }
      toast({
        title: "Failed to update item",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // Pause and delete (edit mode only). A paused listing stops showing as available until it is resumed; neither is possible while a
  // request is live, and the server says so.
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const itemPaused = isEditMode && (editItem as any)?.isAvailable === false && !formLocked;
  const refreshAfterItemChange = () => {
    queryClient.invalidateQueries({ queryKey: [`/api/items/${editItemId}`] });
    queryClient.invalidateQueries({ queryKey: ["/api/items"] });
    queryClient.invalidateQueries({ queryKey: ["/api/my-items"] });
    queryClient.invalidateQueries({ queryKey: ["/api/nearby-items"] });
  };
  const pauseMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/items/${editItemId}/${itemPaused ? "relist" : "pause"}`, {});
      return res.json();
    },
    onSuccess: () => {
      refreshAfterItemChange();
      toast({ title: itemPaused ? "Listing resumed" : "Listing paused", description: itemPaused ? "Neighbours can find and request it again." : "Neighbours won't see it until you resume it." });
    },
    onError: (error: Error) => {
      toast({ title: itemPaused ? "Could not resume the listing" : "Could not pause the listing", description: error.message, variant: "destructive" });
    },
  });
  const deleteItemMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("DELETE", `/api/items/${editItemId}`);
    },
    onSuccess: () => {
      setShowDeleteDialog(false);
      refreshAfterItemChange();
      toast({ title: "Item deleted", description: "It has been removed from your inventory." });
      navigate("/my-items");
    },
    onError: (error: Error) => {
      setShowDeleteDialog(false);
      toast({ title: "Could not delete the item", description: error.message, variant: "destructive" });
    },
  });

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      let newFiles = Array.from(e.target.files);
      if (isEditMode) {
        // The saved photos that are kept count too: an item has five at most.
        const room = Math.max(0, 5 - existingPhotos.length - selectedPhotos.length);
        if (newFiles.length > room) toast({ title: "Up to 5 photos", description: "Remove a photo to add another.", variant: "destructive" });
        newFiles = newFiles.slice(0, room);
        if (newFiles.length === 0) { e.target.value = ""; return; }
      }
      setSelectedPhotos((prev) => [...prev, ...newFiles]);

      // Use FileReader for better iOS compatibility (data URLs instead of blob URLs)
      const readFileAsDataURL = (file: File): Promise<string> => {
        return new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = () => resolve("");
          reader.readAsDataURL(file);
        });
      };

      const newUrls = await Promise.all(newFiles.map(readFileAsDataURL));
      setPhotoPreviewUrls((prev) => [...prev, ...newUrls]);
    }
  };

  const removePhoto = (index: number) => {
    setSelectedPhotos((prev) => prev.filter((_, i) => i !== index));
    setPhotoPreviewUrls((prev) => prev.filter((_, i) => i !== index));
  };

  const watchIsLendable = form.watch("isLendable");
  const watchIsRentable = form.watch("isRentable");
  const watchIsSwappable = form.watch("isSwappable");
  const watchIsGift = form.watch("isGift");
  const watchPostalCode = form.watch("postalCode");

  return (
    <div className={isModal ? "bg-[#F3F4F6]" : "min-h-screen bg-[#F3F4F6]"}>
      {!isModal && <Navbar />}

      {/* Hero Section */}
      <div
        className="w-full relative -mt-[1px] bg-cover bg-bottom sm:bg-center rounded-b-[32px]"
        style={{
          backgroundImage: "url('/hero-banner.png')",
        }}
      >
        <div className="max-w-7xl mx-auto px-3 sm:px-6 pt-4 pb-16 sm:py-10">
          <div className="flex items-start justify-between gap-1.5 sm:gap-6">
            <div className="flex-1 min-w-0">
              <h1 className="text-lg sm:text-3xl md:text-4xl font-bold mb-0 sm:mb-1 text-black">
                {isEditMode ? "Edit item" : "List Your Item"}
              </h1>
              <p className="text-black/90 text-[11px] sm:text-base">
                {isEditMode
                  ? " "
                  : "Make your neighbourhood richer without spending a cent"}
              </p>
            </div>
          </div>
        </div>

        {/* Inverted corner on bottom left - grey circle overlay creating cutout effect */}
        <div
          className="absolute bottom-0 left-0 w-6 h-6 sm:w-8 sm:h-8"
          style={{ borderTopRightRadius: "100%", backgroundColor: "#f3f4f6" }}
        />
      </div>

      <main className="max-w-7xl mx-auto px-4 pt-0 md:pt-4 pb-8">
        {listingLocked && (
          <div className="mb-4 flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-800">
            <p>Verify your email address to list items. You can fill in the form now and publish once you are verified.</p>
          </div>
        )}
        {isFromSwap && (
          <div className="mb-4 flex items-start gap-3 bg-teal-50 border border-teal-200 rounded-lg p-3 text-sm text-teal-800">
            <Package className="h-4 w-4 mt-0.5 shrink-0 text-teal-600" />
            <div>
              <p className="font-medium">Listing from your swap</p>
              <p className="text-xs text-teal-700/80 mt-0.5">
                Details are pre-filled from the item you received. Review and update before publishing.
              </p>
            </div>
          </div>
        )}
        {formLocked && (
          <div className="mb-4 flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-800" role="status" data-testid="locked-banner">
            <p>This item can't be edited while it has an active request.</p>
          </div>
        )}
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit((data) => {
              requireCapability("canList", () => {
                if (isEditMode) {
                  submitEdit(data);
                } else {
                  createItemMutation.mutate(data);
                }
              });
            })}
            className="grid grid-cols-1 lg:grid-cols-3 gap-6"
          >
            {/* Everything the owner can edit; the whole form is read-only (disabled) while the item is locked. */}
            <fieldset disabled={formLocked} className="contents" data-testid="edit-fields">
            {/* Mobile Photo Section — first on mobile, hidden on desktop */}
            <div className="lg:hidden">
              <Card>
                <CardContent className="pt-6">
                  <h3 className="font-medium mb-0">Photos</h3>
                  <p className="text-xs text-muted-foreground mb-4">
                    Minimum 1 photo required.
                  </p>
                  {selectedPhotos.length === 0 ? (
                    <div className="border-2 border-dashed rounded-lg px-6 py-5 text-center">
                      <Input
                        type="file"
                        accept="image/*"
                        multiple
                        className="hidden"
                        id="photos-mobile"
                        onChange={handlePhotoChange}
                      />
                      <label htmlFor="photos-mobile">
                        <div className="cursor-pointer flex items-center justify-center gap-2">
                          <Upload className="w-5 h-5 text-muted-foreground" />
                          <p className="text-sm text-muted-foreground">
                            Click to upload photos
                          </p>
                        </div>
                      </label>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2 text-sm text-green-600">
                        <Check className="w-4 h-4" />
                        <span>
                          {selectedPhotos.length} photo
                          {selectedPhotos.length > 1 ? "s" : ""} added
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {selectedPhotos.map((photo, idx) => (
                          <div key={idx} className="relative group w-16 h-16">
                            <img
                              src={photoPreviewUrls[idx]}
                              alt={`Photo ${idx + 1}`}
                              className="w-16 h-16 object-cover rounded-lg border border-gray-200"
                            />
                            <div className="absolute inset-0 bg-black/40 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-1">
                              <button
                                type="button"
                                onClick={() => openPhotoEditor(idx)}
                                className="p-1 bg-white rounded-full hover:bg-gray-100"
                              >
                                <Pencil className="w-3 h-3 text-gray-700" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removePhoto(idx)}
                                className="p-1 bg-white rounded-full hover:bg-gray-100"
                              >
                                <X className="w-3 h-3 text-gray-700" />
                              </button>
                            </div>
                            {idx === 0 && (
                              <div className="absolute -top-1 -right-1 w-4 h-4 bg-green-500 rounded-full flex items-center justify-center">
                                <Check className="w-2.5 h-2.5 text-white" />
                              </div>
                            )}
                          </div>
                        ))}
                        <label
                          htmlFor="photos-mobile-add"
                          className="w-16 h-16 border-2 border-dashed border-gray-300 rounded-lg flex items-center justify-center cursor-pointer hover:border-teal-400 hover:bg-teal-50 transition-colors"
                        >
                          <Plus className="w-5 h-5 text-gray-400" />
                        </label>
                        <Input
                          type="file"
                          accept="image/*"
                          multiple
                          className="hidden"
                          id="photos-mobile-add"
                          onChange={handlePhotoChange}
                        />
                      </div>
                    </div>
                  )}
                      {!isFromImport && !isEditMode && (
                      <div className={`flex items-center justify-between p-3 mt-3 rounded-lg bg-teal-50 ${selectedPhotos.length === 0 ? "opacity-50" : ""}`}>
                        <div className="flex items-center gap-2.5">
                          <Sparkles
                            className={`w-4 h-4 flex-shrink-0 ${isAiGenerating ? "text-orange-400 animate-pulse" : "text-orange-500"}`}
                          />
                          <div>
                            <p className="text-sm font-semibold text-gray-800 leading-tight">
                              ShareScan
                            </p>
                            <p className="text-xs text-muted-foreground leading-tight">
                              Generate your listing with AI
                            </p>
                          </div>
                        </div>
                        {isAiGenerating ? (
                          <Loader2 className="w-4 h-4 text-teal-500 animate-spin flex-shrink-0" />
                        ) : (
                          <Switch
                            checked={aiScanEnabled}
                            disabled={selectedPhotos.length === 0}
                            onCheckedChange={handleScanToggle}
                          />
                        )}
                      </div>
                      )}
                  {(isEditMode || isFromSwap) &&
                    existingPhotos.length > 0 &&
                    (isEditMode || selectedPhotos.length === 0) && (
                      <div className="mt-4">
                        <p className="text-sm text-muted-foreground mb-2">
                          {isFromSwap ? "Photos from received item:" : "Current photos:"}
                        </p>
                        <div className="flex gap-2 overflow-x-auto pb-1">
                          {existingPhotos.map((photo, idx) => (
                            <div key={idx} className="relative shrink-0">
                              <img
                                src={photo}
                                alt={`Item photo ${idx + 1}`}
                                className="w-20 h-20 object-cover rounded-lg border"
                              />
                              <button
                                type="button"
                                onClick={() => setExistingPhotos((prev) => prev.filter((_, i) => i !== idx))}
                                className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-black/70 text-white flex items-center justify-center hover:bg-black transition-colors"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                </CardContent>
              </Card>
            </div>

            {/* Left Column - Form Fields */}
            <div className="lg:col-start-2 lg:col-span-2">
              <Card>
                <CardContent className="pt-6 space-y-6">
                  {/* Question 1: Item Name with Item Type inline */}
                  <div className="space-y-4">
                    <h3 className="font-medium">What are you sharing?</h3>
                    {/* The name and item type fields are 15% shorter (narrower) than the card: the row is 85% wide and the item type 85% of its old 12rem. */}
                    <div className="flex flex-col sm:flex-row gap-3 sm:w-[85%]">
                      <FormField
                        control={form.control}
                        name="name"
                        render={({ field }) => (
                          <FormItem className="flex-1">
                            <FormControl>
                              <Input
                                {...field}
                                placeholder="e.g., Baby Stroller, Power Drill..."
                                onBlur={(e) => {
                                  field.onBlur();
                                  detectItemCategory(e.target.value);
                                  commitDetails();
                                }}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <div className="flex flex-col sm:w-[10.2rem]">
                        <FormField
                          control={form.control}
                          name="itemType"
                          render={({ field }) => (
                            <FormItem>
                              <FormControl>
                                <Select
                                  value={field.value}
                                  onValueChange={field.onChange}
                                >
                                  <SelectTrigger
                                    className={`transition-all duration-500 ${
                                      itemTypeGlow
                                        ? "ring-2 ring-teal-400 ring-offset-2 shadow-[0_0_15px_rgba(13,206,161,0.5)]"
                                        : ""
                                    }`}
                                  >
                                    <SelectValue placeholder="Item type" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {ITEM_TYPES.map((type) => (
                                      <SelectItem key={type} value={type}>
                                        {type}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Features and Details + Original Value - Side by Side */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t pt-4">
                    {/* Features and Details */}
                    <div className="space-y-4">
                      <h3 className="font-medium">Features and Details</h3>
                      <FormField
                        control={form.control}
                        name="description"
                        render={({ field }) => (
                          <FormItem>
                            <FormControl>
                              <Textarea
                                {...field}
                                rows={4}
                                onBlur={() => {
                                  field.onBlur();
                                  commitDetails();
                                }}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>

                    {/* Original Value */}
                    <div className="space-y-4">
                      <h3 className="font-medium">Original Price</h3>
                      <FormField
                        control={form.control}
                        name="originalValue"
                        render={({ field }) => (
                          <FormItem>
                            <FormControl>
                              <div className="grid grid-cols-4 gap-2">
                                {ORIGINAL_VALUES.map((value) => (
                                  <Button
                                    key={value}
                                    type="button"
                                    variant="outline"
                                    className={`h-auto min-h-[48px] py-2 px-1 text-[10px] sm:text-xs leading-tight text-center whitespace-normal transition-all ${
                                      field.value === value
                                        ? "bg-[#0DCEA1] hover:bg-[#0bb88f] text-black border-[#0DCEA1]"
                                        : "bg-white hover:bg-gray-50"
                                    }`}
                                    disabled={formLocked}
                                    onClick={() => field.onChange(value)}
                                  >
                                    {value}
                                  </Button>
                                ))}
                              </div>
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>
                  </div>

                  {/* Question 3: Condition - 4 Options */}
                  <div className="space-y-4 border-t pt-4">
                    <h3 className="font-medium">Condition</h3>
                    <FormField
                      control={form.control}
                      name="condition"
                      render={({ field }) => (
                        <FormItem>
                          <FormControl>
                            <div className="grid grid-cols-4 gap-2">
                              {CONDITIONS.map((cond) => (
                                <Button
                                  key={cond}
                                  type="button"
                                  variant="outline"
                                  className={`h-auto min-h-[48px] py-2 px-1 flex flex-col items-center justify-center transition-all ${
                                    field.value === cond
                                      ? "bg-[#0DCEA1] hover:bg-[#0bb88f] text-black border-[#0DCEA1]"
                                      : "bg-white hover:bg-gray-50"
                                  }`}
                                  disabled={formLocked}
                                  onClick={() => {
                                    field.onChange(cond);
                                  }}
                                >
                                  <span className="text-[10px] sm:text-xs font-medium text-center whitespace-normal leading-tight">
                                    {cond}
                                  </span>
                                </Button>
                              ))}
                            </div>
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  {/* Tier Preview - show after condition and value are selected */}
                  <div className="border-t pt-4">
                    {calculatedTier && (
                      <ShareCoinValueCard
                        tier={calculatedTier}
                        value={shareCoinValue ?? "—"}
                      />
                    )}
                  </div>

                  {/* Location field */}
                  <div className="flex items-center justify-between">
                    <h3 className="font-medium">Location</h3>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setShowLocationModal(true)}
                      className="rounded-full h-8 px-3 text-sm"
                    >
                      <MapPin className="h-3.5 w-3.5 mr-1.5" />
                      {detectedLocality || watchPostalCode || "Set location"}
                    </Button>
                  </div>

                  {/* Sharing options */}
                  <div className="space-y-3 border-t pt-4">
                    <div>
                      <h3 className="font-medium">Neighbours can</h3>
                      <p className="text-sm text-gray-400 mt-0.5 sm:hidden">Select one or more options</p>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        className={`h-auto min-h-[56px] py-2 px-2 flex flex-col items-center justify-center gap-1 transition-all ${watchIsLendable ? "bg-[#0DCEA1] hover:bg-[#0bb88f] text-black border-[#0DCEA1]" : "bg-white hover:bg-gray-50"} ${watchIsGift ? "opacity-50 cursor-not-allowed" : ""}`}
                        disabled={watchIsGift || formLocked}
                        onClick={async () => {
                          if (watchIsGift || formLocked) return;
                          // Borrow and rent use AI to set the value: the one consent is asked for the first time either is picked.
                          if (!watchIsLendable && !(await ensureAiConsent("ai_listings"))) return;
                          form.setValue("isLendable", !watchIsLendable);
                        }}
                      >
                        <HandHeart className="h-4 w-4 shrink-0" />
                        <span className="text-xs sm:text-sm font-medium truncate">
                          Borrow It
                        </span>
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        className={`h-auto min-h-[56px] py-2 px-2 flex flex-col items-center justify-center gap-1 transition-all ${watchIsRentable ? "bg-[#0DCEA1] hover:bg-[#0bb88f] text-black border-[#0DCEA1]" : "bg-white hover:bg-gray-50"} ${watchIsGift ? "opacity-50 cursor-not-allowed" : ""}`}
                        disabled={watchIsGift || formLocked}
                        onClick={async () => {
                          if (watchIsGift || formLocked) return;
                          if (!watchIsRentable && !(await ensureAiConsent("ai_listings"))) return;
                          form.setValue("isRentable", !watchIsRentable);
                        }}
                      >
                        <DollarSign className="h-4 w-4 shrink-0" />
                        <span className="text-xs sm:text-sm font-medium truncate">
                          Rent It
                        </span>
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        className={`h-auto min-h-[56px] py-2 px-2 flex flex-col items-center justify-center gap-1 transition-all ${watchIsSwappable ? "bg-[#0DCEA1] hover:bg-[#0bb88f] text-black border-[#0DCEA1]" : "bg-white hover:bg-gray-50"} ${watchIsGift ? "opacity-50 cursor-not-allowed" : ""}`}
                        disabled={watchIsGift || formLocked}
                        onClick={() => {
                          if (!watchIsGift && !formLocked) {
                            form.setValue("isSwappable", !watchIsSwappable);
                          }
                        }}
                      >
                        <ArrowLeftRight className="h-4 w-4 shrink-0" />
                        <span className="text-xs sm:text-sm font-medium truncate">
                          Swap It
                        </span>
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        className={`h-auto min-h-[56px] py-2 px-2 flex flex-col items-center justify-center gap-1 transition-all ${watchIsGift ? "bg-pink-500 hover:bg-pink-600 text-white border-pink-500" : "bg-white hover:bg-gray-50"}`}
                        disabled={formLocked}
                        onClick={() => {
                          if (formLocked) return;
                          const newGiftValue = !watchIsGift;
                          form.setValue("isGift", newGiftValue);
                          if (newGiftValue) {
                            form.setValue("isLendable", false);
                            form.setValue("isRentable", false);
                            form.setValue("isSwappable", false);
                          }
                        }}
                      >
                        <Gift className="h-4 w-4 shrink-0" />
                        <span className="text-xs sm:text-sm font-medium truncate">
                          Have It
                        </span>
                      </Button>
                    </div>
                    <p className="text-sm text-gray-400 hidden sm:block">
                      Select one or more options
                    </p>
                    {form.formState.errors.isLendable && (
                      <p className="text-sm font-medium text-destructive">
                        {form.formState.errors.isLendable.message as string}
                      </p>
                    )}

                    {/* Borrow, Rental, and Swap Cards - show side by side when selected */}
                    {(watchIsLendable || watchIsRentable || watchIsSwappable) &&
                      calculatedTier && (
                        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                          {/* One message instead of repeating it on both cards */}
                          {overBorrowRentCap && (watchIsLendable || watchIsRentable) && (
                            <p className="text-xs text-red-600 sm:col-span-2 lg:col-span-3" data-testid="over-cap-message">
                              {overCapMessage(listingValue?.borrowRentCap)}
                            </p>
                          )}

                          {/* Borrow Card */}
                          {watchIsLendable && !overBorrowRentCap && (
                            <div className="p-3 bg-gradient-to-r from-teal-50 to-emerald-50 rounded-lg border border-teal-100">
                              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                <Coins className="h-4 w-4 text-teal-600" />
                                <span className="text-xs text-teal-700">
                                  Borrow Rate:
                                </span>
                                <div className="text-sm font-semibold text-gray-800">
                                  {shareCoinValue ?? "—"}
                                  <span className="font-normal text-black">
                                    {" "}
                                    ShareCoins/week
                                  </span>
                                </div>
                              </div>
                              <div className="mt-2 pt-2 border-t border-teal-100">
                                <div className="flex items-center gap-1">
                                  <span className="text-xs font-medium text-gray-700">Trust Deposit:</span>
                                  <span className="text-xs font-semibold text-gray-800" data-testid="owner-borrow-deposit">
                                    {effectiveValue?.borrowDepositBase != null ? formatMoney(effectiveValue.borrowDepositBase, effectiveValue.currency) : "—"}
                                  </span>
                                </div>
                                <div className="text-[10px] text-gray-400 mt-0.5">
                                  Deposit amount may vary based on borrower's trust score.
                                </div>
                              </div>
                              <MaxChargeNote
                                maxCharge={effectiveValue?.maxCharge}
                                valuationSource={effectiveValue?.valuationSource}
                                updating={valuationStatus === "loading"}
                                unavailable={valuationStatus === "unavailable"}
                                blockedMessage={effectiveValue?.blockedMessage ?? valuationMessage}
                              />
                            </div>
                          )}

                          {/* Rental Card */}
                          {watchIsRentable && !overBorrowRentCap && (
                            <div className="p-3 bg-gradient-to-r from-emerald-50 to-green-50 rounded-lg border border-emerald-100">
                              {(() => {
                                // The rate and deposit start at the server's numbers for the item's value; the owner can change both.
                                // The deposit is never more than the item is worth.
                                const suggestedRate = effectiveValue?.rentalWeeklyRate ?? null;
                                const suggestedDeposit = effectiveValue?.rentalDeposit ?? null;
                                const depositCap = effectiveValue?.maxCharge ?? null;
                                const rateInputValue =
                                  rentalRateInput !== ""
                                    ? rentalRateInput
                                    : customRentalRate !== null
                                      ? String(customRentalRate)
                                      : suggestedRate !== null
                                        ? String(suggestedRate)
                                        : "";
                                const depositInputValue =
                                  rentalDepositInput !== ""
                                    ? rentalDepositInput
                                    : customRentalDeposit !== null
                                      ? String(customRentalDeposit)
                                      : suggestedDeposit !== null
                                        ? String(suggestedDeposit)
                                        : "";

                                return (
                                  <>
                                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                      <DollarSign className="h-4 w-4 text-emerald-600" />
                                      <span className="text-xs text-emerald-700">
                                        Rental Rate:
                                      </span>
                                    <div className="flex items-center gap-1">
                                      <span className="text-gray-500">$</span>
                                      <input
                                        type="number"
                                        min="1"
                                        value={rateInputValue}
                                        disabled={formLocked || (suggestedRate === null && customRentalRate === null)}
                                        onChange={(e) => {
                                          setRentalRateInput(e.target.value);
                                          const val = parseInt(e.target.value);
                                          if (!isNaN(val)) {
                                            setCustomRentalRate(
                                              Math.max(1, val),
                                            );
                                          }
                                        }}
                                        onBlur={() => {
                                          const val = parseInt(rentalRateInput);
                                          if (isNaN(val) || val < 1) {
                                            setCustomRentalRate(suggestedRate);
                                          }
                                          setRentalRateInput("");
                                        }}
                                        onFocus={(e) => {
                                          setRentalRateInput(e.target.value);
                                        }}
                                        className="w-16 text-sm font-semibold text-gray-800 border border-gray-200 rounded px-1.5 py-0.5 focus:outline-none focus:ring-1 focus:ring-emerald-400"
                                      />
                                      <span className="text-xs text-gray-500">
                                        /week
                                      </span>
                                    </div>
                                    </div>
                                    {suggestedRate !== null && (
                                      <div className="text-[10px] text-emerald-700 mt-0.5">
                                        Suggested: {formatMoney(suggestedRate, effectiveValue?.currency)}/wk
                                      </div>
                                    )}
                                    <div className="mt-2 pt-2 border-t border-emerald-100">
                                      <div className="flex items-center gap-1.5">
                                      <span className="text-xs font-medium text-gray-700">
                                        Security Deposit:
                                      </span>
                                      <div className="flex items-center gap-1">
                                        <span className="text-gray-500">$</span>
                                        <input
                                          type="number"
                                          min="0"
                                          max={depositCap ?? undefined}
                                          step="1"
                                          value={depositInputValue}
                                          disabled={formLocked || (suggestedDeposit === null && customRentalDeposit === null)}
                                          onChange={(e) => {
                                            setRentalDepositInput(
                                              e.target.value,
                                            );
                                            const val = parseInt(
                                              e.target.value,
                                            );
                                            setDepositOverMax(depositCap !== null && !isNaN(val) && val > depositCap);
                                            if (!isNaN(val)) {
                                              const clamped = Math.max(0, val);
                                              setCustomRentalDeposit(depositCap !== null ? Math.min(depositCap, clamped) : clamped);
                                            }
                                          }}
                                          onBlur={() => {
                                            const val =
                                              parseInt(rentalDepositInput);
                                            if (isNaN(val) || val < 0) {
                                              setCustomRentalDeposit(suggestedDeposit);
                                            }
                                            setDepositOverMax(false);
                                            setRentalDepositInput("");
                                          }}
                                          onFocus={(e) => {
                                            setRentalDepositInput(
                                              e.target.value,
                                            );
                                          }}
                                          className="w-20 text-sm font-semibold text-gray-800 border border-gray-200 rounded px-1.5 py-0.5 focus:outline-none focus:ring-1 focus:ring-emerald-400"
                                        />
                                      </div>
                                      </div>
                                      {suggestedDeposit !== null && (
                                        <div className="text-[10px] text-emerald-700 mt-0.5">
                                          Suggested: {formatMoney(suggestedDeposit, effectiveValue?.currency)}
                                        </div>
                                      )}
                                      {depositOverMax && (
                                        <div className="text-[11px] text-red-600 mt-0.5" data-testid="deposit-over-max">
                                          Cannot exceed the maximum charge if not returned.
                                        </div>
                                      )}
                                    </div>
                                    <MaxChargeNote
                                      who="renter"
                                      maxCharge={effectiveValue?.maxCharge}
                                      valuationSource={effectiveValue?.valuationSource}
                                      updating={valuationStatus === "loading"}
                                      unavailable={valuationStatus === "unavailable"}
                                      blockedMessage={effectiveValue?.blockedMessage ?? valuationMessage}
                                    />
                                    <div className="mt-2 pt-2 border-t border-emerald-100 space-y-1">
                                      <div className="flex justify-between text-xs">
                                        <span className="text-gray-600">Platform fee</span>
                                        <span className="font-medium text-emerald-600">0% for 2026</span>
                                      </div>
                                      {[...(bands?.rentalDiscounts ?? [])].reverse().map((discount) => (
                                        <div key={discount.minDays} className="flex justify-between text-xs">
                                          <span className="text-gray-600">Rentals of {discount.minDays}+ days</span>
                                          <span className="font-medium text-teal-600">{discount.percent}% off</span>
                                        </div>
                                      ))}
                                    </div>
                                  </>
                                );
                              })()}
                            </div>
                          )}

                          {/* Swap Card */}
                          {watchIsSwappable && (
                            <div className="p-3 bg-gradient-to-r from-[#E6FBF5] to-teal-50 rounded-lg border border-[#0DCEA1]/20">
                              {(() => {
                                return (
                                  <>
                                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                      <ArrowLeftRight className="h-4 w-4 text-[#0DCEA1]" />
                                      <span className="text-xs text-[#0BB88C]">
                                        Swap Value:
                                      </span>
                                    <TooltipProvider delayDuration={0}>
                                      <Tooltip>
                                        <TooltipTrigger asChild>
                                          <button className="focus:outline-none">
                                            <Badge variant="outline" className="border-teal-700 text-teal-700 cursor-help">
                                              <span className="flex items-center gap-1">
                                                {TIER_SUBTITLES[calculatedTier] || "Item"}:
                                                <Coins className="h-3 w-3" />
                                                {shareCoinValue ?? "—"}
                                              </span>
                                            </Badge>
                                          </button>
                                        </TooltipTrigger>
                                        <TooltipContent side="top" className="max-w-xs">
                                          <p className="text-xs">ShareCoins cover the difference in value.</p>
                                        </TooltipContent>
                                      </Tooltip>
                                    </TooltipProvider>
                                    </div>

                                    {/* Swap Preferences */}
                                    <div className="mt-3 pt-3 border-t border-[#0DCEA1]/20 space-y-3">
                                      <div>
                                        <label className="block text-xs text-[#0BB88C] mb-1">
                                          What would you like to trade for?
                                        </label>
                                        <Input
                                          placeholder="e.g. baby monitor, stroller, or similar"
                                          className="text-sm h-9"
                                          {...form.register("swapDesiredItem")}
                                        />
                                      </div>

                                      {form.watch("swapDesiredItem") && (
                                        <div className="flex items-center gap-2 text-xs text-gray-500">
                                          <Bell className="h-3.5 w-3.5 shrink-0" />
                                          <span>
                                            You'll be notified when a matching
                                            item is listed
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                  </>
                                );
                              })()}
                            </div>
                          )}
                        </div>
                      )}
                  </div>

                  {/* Availability Period - Hide when Have It (gift) is selected */}
                  {!watchIsGift && (
                    <div className="space-y-4 border-t pt-4">
                      <h3 className="font-medium">Availability Period</h3>

                      {/* Quick-select Buttons - responsive wrap */}
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant={
                            availabilityOption === "indefinitely"
                              ? "default"
                              : "outline"
                          }
                          size="sm"
                          className="flex-1"
                          onClick={() => {
                            setAvailabilityOption("indefinitely");
                            form.setValue("availableFromDate", undefined);
                            form.setValue("availableToDate", undefined);
                          }}
                        >
                          Indefinitely
                        </Button>

                        <Button
                          type="button"
                          variant={
                            availabilityOption === "1month"
                              ? "default"
                              : "outline"
                          }
                          size="sm"
                          className="flex-1"
                          onClick={() => {
                            setAvailabilityOption("1month");
                            const today = new Date();
                            const endDate = new Date(today);
                            endDate.setMonth(endDate.getMonth() + 1);
                            form.setValue(
                              "availableFromDate",
                              today.toISOString().split("T")[0],
                            );
                            form.setValue(
                              "availableToDate",
                              endDate.toISOString().split("T")[0],
                            );
                          }}
                        >
                          1 month
                        </Button>

                        <Button
                          type="button"
                          variant={
                            availabilityOption === "3months"
                              ? "default"
                              : "outline"
                          }
                          size="sm"
                          className="flex-1"
                          onClick={() => {
                            setAvailabilityOption("3months");
                            const today = new Date();
                            const endDate = new Date(today);
                            endDate.setMonth(endDate.getMonth() + 3);
                            form.setValue(
                              "availableFromDate",
                              today.toISOString().split("T")[0],
                            );
                            form.setValue(
                              "availableToDate",
                              endDate.toISOString().split("T")[0],
                            );
                          }}
                        >
                          3 months
                        </Button>

                        <Button
                          type="button"
                          variant={
                            availabilityOption === "6months"
                              ? "default"
                              : "outline"
                          }
                          size="sm"
                          className="flex-1"
                          onClick={() => {
                            setAvailabilityOption("6months");
                            const today = new Date();
                            const endDate = new Date(today);
                            endDate.setMonth(endDate.getMonth() + 6);
                            form.setValue(
                              "availableFromDate",
                              today.toISOString().split("T")[0],
                            );
                            form.setValue(
                              "availableToDate",
                              endDate.toISOString().split("T")[0],
                            );
                          }}
                        >
                          6 months
                        </Button>

                        <Button
                          type="button"
                          variant={
                            availabilityOption === "1year"
                              ? "default"
                              : "outline"
                          }
                          size="sm"
                          className="flex-1"
                          onClick={() => {
                            setAvailabilityOption("1year");
                            const today = new Date();
                            const endDate = new Date(today);
                            endDate.setFullYear(endDate.getFullYear() + 1);
                            form.setValue(
                              "availableFromDate",
                              today.toISOString().split("T")[0],
                            );
                            form.setValue(
                              "availableToDate",
                              endDate.toISOString().split("T")[0],
                            );
                          }}
                        >
                          1 year
                        </Button>
                      </div>

                      {/* Custom Option - Less Prominent */}
                      <Button
                        type="button"
                        variant={
                          availabilityOption === "custom" ? "default" : "ghost"
                        }
                        size="sm"
                        className="w-full text-muted-foreground text-xs mt-1"
                        onClick={() => setAvailabilityOption("custom")}
                      >
                        Custom dates
                      </Button>

                      {/* Custom Date Inputs - Only show when custom is selected */}
                      {availabilityOption === "custom" && (
                        <div className="grid grid-cols-2 gap-4 p-4 bg-gray-50 rounded-lg border">
                          <FormField
                            control={form.control}
                            name="availableFromDate"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel>Available From</FormLabel>
                                <FormControl>
                                  <Input
                                    type="date"
                                    {...field}
                                    value={field.value || ""}
                                    placeholder="Select start date"
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />

                          <FormField
                            control={form.control}
                            name="availableToDate"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel>Available Until</FormLabel>
                                <FormControl>
                                  <Input
                                    type="date"
                                    {...field}
                                    value={field.value || ""}
                                    placeholder="Select end date"
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                        </div>
                      )}

                      {selectedWishlistMatch && (
                        <div className="p-3 bg-teal-50 rounded-lg border border-teal-200">
                          <div className="flex items-center gap-2">
                            <CheckCircle className="h-5 w-5 text-teal-500" />
                            <span className="text-teal-800 font-medium">
                              Dates automatically matched to{" "}
                              {selectedWishlistMatch.username}'s request
                            </span>
                          </div>
                          <p className="text-teal-700 text-sm mt-1">
                            Needed:{" "}
                            {selectedWishlistMatch.neededDate
                              ? new Date(
                                  selectedWishlistMatch.neededDate,
                                ).toLocaleDateString()
                              : "Not specified"}{" "}
                            - Return:{" "}
                            {selectedWishlistMatch.returnDate
                              ? new Date(
                                  selectedWishlistMatch.returnDate,
                                ).toLocaleDateString()
                              : "Not specified"}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            {/* Left Column - Photos (Desktop only) */}
            <div className="hidden lg:block lg:col-start-1 lg:col-span-1 lg:row-start-1">
              <Card className="sticky top-8">
                <CardContent className="pt-6">
                  <h3 className="font-medium mb-0">Photos</h3>
                  <p className="text-sm text-muted-foreground mb-4">
                    Minimum 1 photo required.
                  </p>
                  {selectedPhotos.length === 0 ? (
                    <div className="border-2 border-dashed rounded-lg px-6 py-5 text-center">
                      <Input
                        type="file"
                        accept="image/*"
                        multiple
                        className="hidden"
                        id="photos"
                        onChange={handlePhotoChange}
                      />
                      <label htmlFor="photos">
                        <div className="cursor-pointer flex items-center justify-center gap-2">
                          <Upload className="w-5 h-5 text-muted-foreground" />
                          <p className="text-sm text-muted-foreground">
                            Click to upload photos
                          </p>
                        </div>
                      </label>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2 text-sm text-green-600">
                        <Check className="w-4 h-4" />
                        <span>
                          {selectedPhotos.length} photo
                          {selectedPhotos.length > 1 ? "s" : ""} added
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {selectedPhotos.map((photo, idx) => (
                          <div key={idx} className="relative group w-16 h-16">
                            <img
                              src={photoPreviewUrls[idx]}
                              alt={`Photo ${idx + 1}`}
                              className="w-16 h-16 object-cover rounded-lg border border-gray-200"
                            />
                            <div className="absolute inset-0 bg-black/40 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-1">
                              <button
                                type="button"
                                onClick={() => openPhotoEditor(idx)}
                                className="p-1 bg-white rounded-full hover:bg-gray-100"
                              >
                                <Pencil className="w-3 h-3 text-gray-700" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removePhoto(idx)}
                                className="p-1 bg-white rounded-full hover:bg-gray-100"
                              >
                                <X className="w-3 h-3 text-gray-700" />
                              </button>
                            </div>
                            {idx === 0 && (
                              <div className="absolute -top-1 -right-1 w-4 h-4 bg-green-500 rounded-full flex items-center justify-center">
                                <Check className="w-2.5 h-2.5 text-white" />
                              </div>
                            )}
                          </div>
                        ))}
                        <label
                          htmlFor="photos-add"
                          className="w-16 h-16 border-2 border-dashed border-gray-300 rounded-lg flex items-center justify-center cursor-pointer hover:border-teal-400 hover:bg-teal-50 transition-colors"
                        >
                          <Plus className="w-5 h-5 text-gray-400" />
                        </label>
                        <Input
                          type="file"
                          accept="image/*"
                          multiple
                          className="hidden"
                          id="photos-add"
                          onChange={handlePhotoChange}
                        />
                      </div>
                    </div>
                  )}
                      {!isFromImport && !isEditMode && (
                      <div className={`flex items-center justify-between p-3 mt-3 rounded-lg bg-teal-50 ${selectedPhotos.length === 0 ? "opacity-50" : ""}`}>
                        <div className="flex items-center gap-2.5">
                          <Sparkles
                            className={`w-4 h-4 flex-shrink-0 ${isAiGenerating ? "text-orange-400 animate-pulse" : "text-orange-500"}`}
                          />
                          <div>
                            <p className="text-sm font-semibold text-gray-800 leading-tight">
                              ShareScan
                            </p>
                            <p className="text-xs text-muted-foreground leading-tight">
                              Generate your listing with AI
                            </p>
                          </div>
                        </div>
                        {isAiGenerating ? (
                          <Loader2 className="w-4 h-4 text-teal-500 animate-spin flex-shrink-0" />
                        ) : (
                          <Switch
                            checked={aiScanEnabled}
                            disabled={selectedPhotos.length === 0}
                            onCheckedChange={handleScanToggle}
                          />
                        )}
                      </div>
                      )}

                  {/* Show existing photos when editing */}
                  {(isEditMode || isFromSwap) &&
                    existingPhotos.length > 0 &&
                    (isEditMode || selectedPhotos.length === 0) && (
                      <div className="mt-4">
                        <p className="text-sm text-muted-foreground mb-2">
                          {isFromSwap ? "Photos from received item:" : "Current photos:"}
                        </p>
                        <div className="flex gap-2 overflow-x-auto pb-1">
                          {existingPhotos.map((photo, idx) => (
                            <div key={idx} className="relative shrink-0">
                              <img
                                src={photo}
                                alt={`Item photo ${idx + 1}`}
                                className="w-20 h-20 object-cover rounded-lg border"
                              />
                              <button
                                type="button"
                                onClick={() => setExistingPhotos((prev) => prev.filter((_, i) => i !== idx))}
                                className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-black/70 text-white flex items-center justify-center hover:bg-black transition-colors"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                </CardContent>
              </Card>
            </div>

            </fieldset>

            {/* Submit Button - Same Width as Card Above (hidden while the item is locked) */}
            {!formLocked && <div className="lg:col-start-2 lg:col-span-2">
              <Button
                type="submit"
                className="w-full"
                disabled={
                  isEditMode
                    ? updateItemMutation.isPending
                    : createItemMutation.isPending
                }
              >
                {isEditMode
                  ? updateItemMutation.isPending
                    ? "Saving..."
                    : "Save changes"
                  : createItemMutation.isPending
                    ? "Listing..."
                    : "List Item"}
              </Button>
            </div>}

            {isEditMode && (
              <div className="lg:col-start-2 lg:col-span-2 flex flex-col gap-2 border-t pt-4" data-testid="edit-item-actions">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  data-testid="button-pause-listing"
                  disabled={pauseMutation.isPending || (formLocked && !itemPaused)}
                  onClick={() => pauseMutation.mutate()}
                >
                  {itemPaused ? "Resume listing" : "Pause listing"}
                </Button>
                {formLocked && <p className="text-xs text-amber-700">Can't pause or delete while a request is active.</p>}
                <Button
                  type="button"
                  variant="outline"
                  className="w-full border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700"
                  data-testid="button-delete-item"
                  onClick={() => setShowDeleteDialog(true)}
                >
                  Delete item
                </Button>
              </div>
            )}
          </form>
        </Form>

        {isEditMode && (
          <Dialog open={!!declineWarning} onOpenChange={(open) => { if (!open) setDeclineWarning(null); }}>
            <DialogContent className="w-full max-w-sm" data-testid="decline-pending-dialog">
              <DialogHeader>
                <DialogTitle>Decline pending requests?</DialogTitle>
                <DialogDescription data-testid="decline-pending-message">
                  {`Saving these changes will decline ${declineWarning?.count ?? 0} pending request${declineWarning?.count === 1 ? "" : "s"}.`}
                </DialogDescription>
              </DialogHeader>
              <div className="flex gap-2 pt-2">
                <Button type="button" variant="outline" className="flex-1" data-testid="button-cancel-decline" onClick={() => setDeclineWarning(null)}>Cancel</Button>
                <Button
                  type="button"
                  className="flex-1"
                  data-testid="button-confirm-decline"
                  disabled={updateItemMutation.isPending}
                  onClick={() => {
                    const request = declineWarning?.request;
                    setDeclineWarning(null);
                    if (request) updateItemMutation.mutate({ ...request, confirmDecline: true });
                  }}
                >
                  Save changes
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        )}

        {isEditMode && (
          <Dialog open={!!valuationChange} onOpenChange={(open) => { if (!open) setValuationChange(null); }}>
            <DialogContent className="w-full max-w-sm" data-testid="valuation-changed-dialog">
              <DialogHeader>
                <DialogTitle>The maximum charge changed</DialogTitle>
                <DialogDescription data-testid="valuation-changed-message">
                  {valuationChange ? `The maximum charge is now ${formatMoney(valuationChange.maxCharge)} (it was ${formatMoney(valuationChange.previous)}). Save with the new value?` : ""}
                </DialogDescription>
              </DialogHeader>
              <div className="flex gap-2 pt-2">
                <Button type="button" variant="outline" className="flex-1" data-testid="button-cancel-valuation" onClick={() => setValuationChange(null)}>Cancel</Button>
                <Button
                  type="button"
                  className="flex-1"
                  data-testid="button-confirm-valuation"
                  disabled={updateItemMutation.isPending}
                  onClick={() => {
                    const change = valuationChange;
                    setValuationChange(null);
                    if (change) updateItemMutation.mutate({ ...change.request, expectedMaxCharge: change.maxCharge });
                  }}
                >
                  Save with new value
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        )}

        {isEditMode && (
          <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
            <DialogContent className="w-full max-w-sm" data-testid="delete-item-dialog">
              <DialogHeader>
                <DialogTitle>Delete this item?</DialogTitle>
                <DialogDescription>
                  It will be removed from your inventory and from search. This can't be undone.
                </DialogDescription>
              </DialogHeader>
              <div className="flex gap-2 pt-2">
                <Button type="button" variant="outline" className="flex-1" onClick={() => setShowDeleteDialog(false)}>Cancel</Button>
                <Button
                  type="button"
                  variant="destructive"
                  className="flex-1"
                  data-testid="button-confirm-delete-item"
                  disabled={deleteItemMutation.isPending}
                  onClick={() => deleteItemMutation.mutate()}
                >
                  {deleteItemMutation.isPending ? "Deleting..." : "Delete item"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        )}

        <Dialog open={showLocationModal} onOpenChange={setShowLocationModal}>
          <DialogContent className="w-full max-w-md">
            <DialogHeader>
              <DialogTitle>Change location</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <label className="text-sm text-muted-foreground">
                  Search by city, neighbourhood or ZIP code.
                </label>
                <Input
                  value={form.watch("postalCode")}
                  onChange={(e) => {
                    form.setValue("postalCode", e.target.value);
                    form.setValue("latitude", undefined);
                    form.setValue("longitude", undefined);
                    setDetectedLocality("");
                  }}
                  placeholder="Enter location"
                  className="mt-1"
                />
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={getCurrentLocation}
                disabled={isLoadingLocation}
                className="w-full"
              >
                <MapPin className="h-4 w-4 mr-2" />
                {isLoadingLocation
                  ? "Getting Location..."
                  : "Use Current Location"}
              </Button>
            </div>
            <Button
              className="w-full mt-2"
              onClick={() => setShowLocationModal(false)}
            >
              Apply
            </Button>
          </DialogContent>
        </Dialog>

        {/* Wishlist Matching Modal - Dating App Style */}
        <AnimatePresence>
          {showMatchingModal && matchedWishlists.length > 0 && selectedWishlistMatch && (
            <MatchModal
              match={selectedWishlistMatch}
              listedItemData={listedItemData}
              onDone={() => {
                setShowMatchingModal(false);
                navigate("/borrow");
              }}
            />
          )}
        </AnimatePresence>

        {/* Photo editor modal */}
        <Dialog
          open={editingPhotoIdx !== null}
          onOpenChange={(open) => {
            if (!open) setEditingPhotoIdx(null);
          }}
        >
          <DialogContent className="max-w-lg flex flex-col max-h-[92dvh] p-0 gap-0 overflow-hidden">
            <DialogHeader className="px-6 pt-6 pb-2 shrink-0">
              <DialogTitle>Edit Photo</DialogTitle>
              <DialogDescription>
                Rotate or drag to crop your photo, then save.
              </DialogDescription>
            </DialogHeader>
            <div className="flex-1 min-h-0 flex flex-col px-6 py-2 gap-3 overflow-hidden">
              <div className="flex justify-center gap-2 shrink-0">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleRotate("ccw")}
                  disabled={isApplyingRotation}
                >
                  <RotateCcw className="w-4 h-4 mr-1.5" />
                  Rotate Left
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleRotate("cw")}
                  disabled={isApplyingRotation}
                >
                  <RotateCw className="w-4 h-4 mr-1.5" />
                  Rotate Right
                </Button>
              </div>
              <div className="flex-1 min-h-0 flex justify-center items-center overflow-hidden">
                {isApplyingRotation ? (
                  <Loader2 className="w-8 h-8 animate-spin text-teal-500" />
                ) : editPhotoSrc ? (
                  <ReactCrop
                    crop={editCrop}
                    onChange={(c) => setEditCrop(c)}
                    onComplete={(c) => setEditCompletedCrop(c)}
                    style={{ maxHeight: "100%", display: "flex", alignItems: "center" }}
                  >
                    <img
                      ref={editImgRef}
                      src={editPhotoSrc}
                      alt="Edit"
                      style={{ maxHeight: "100%", maxWidth: "100%", objectFit: "contain" }}
                    />
                  </ReactCrop>
                ) : null}
              </div>
              <p className="text-xs text-center text-muted-foreground shrink-0">
                Drag the crop box to reposition or resize it, then save.
              </p>
            </div>
            <div className="flex gap-3 px-6 py-4 border-t shrink-0">
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                onClick={() => setEditingPhotoIdx(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                className="flex-1 bg-teal-600 hover:bg-teal-700 text-white"
                onClick={saveEditedPhoto}
                disabled={isApplyingRotation}
              >
                Save Photo
              </Button>
            </div>
          </DialogContent>
        </Dialog>

      </main>

      {/* Wishlist Fulfillment Popup - shown after successful listing */}
      <WishlistFulfillmentPopup
        isOpen={showWishlistFulfillmentPopup}
        onClose={() => {
          setShowWishlistFulfillmentPopup(false);
          if (swapReturnTo) {
            navigate(swapReturnTo);
          } else if (listedItemData?.id) {
            navigate(`/items/${listedItemData.id}`);
          } else {
            navigate("/borrow");
          }
        }}
      />
    </div>
  );
}
