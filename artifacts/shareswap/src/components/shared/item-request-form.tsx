import { holdsEnabled } from "@/lib/holds-flag";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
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
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";
import {
  Calendar,
  ArrowLeftRight,
  Camera,
  Coins,
  Check,
  Shield,
  BadgeCheck,
  Truck,
  MapPin,
  Gift,
  Tag,
  DollarSign,
} from "lucide-react";
import {
  formatReplacementValue,
  hasValidReplacementValue,
} from "@/lib/replacement-value";
import { useState, useEffect } from "react";
import * as z from "zod";
import { Link } from "wouter";
import type { SelectItem } from "@db/schema";
import { getTierShareCoins, sumTierShareCoins, calculateMultiSwap } from "@/lib/swap-calculator";
import { calculateSecurityDeposit } from "@/lib/deposit-calculator";
import {
  calculateRentalDeposit,
  calculateRentalPrice,
  calculateRentalRate,
  getDiscountLabel,
} from "@/lib/rental-calculator";
import { borrowDepositFee, borrowDepositMode, borrowRuleDays, processingFeeFor, usePricingBands } from "@/lib/pricing-bands";
import { useVerification } from "@/hooks/use-verification";
import { capabilityForRequestType, isLocked, readCapabilities } from "@/lib/verification-capabilities";

const formSchema = z.object({
  message: z.string().max(140).optional().default(""),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  conditionConfirmed: z.boolean().optional(),
  replacementValueAcknowledged: z.boolean().optional(),
  deliveryMethod: z.enum(["in_person"]).default("in_person"),
  depositMethod: z.enum(["in_app", "in_person"]).default("in_app"),
});

function maximumBorrowEndDate(startDate?: string): string | undefined {
  if (!startDate) return undefined;
  const [year, month, day] = startDate.split("-").map(Number);
  const maximum = new Date(year + 1, month - 1, day);
  return maximum.toLocaleDateString("en-CA");
}

type Prefill = {
  startDate?: string | null;
  endDate?: string | null;
  deliveryMethod?: string | null;
  depositMethod?: string | null;
};

type Props = {
  item: SelectItem;
  requestType: "BORROW" | "RENT" | "SWAP" | "GIFT";
  isOpen: boolean;
  onClose: () => void;
  swapOfferItem?: SelectItem[] | null;
  swapRequestedExtraItems?: SelectItem[] | null;
  onInsufficientCoins?: (required: number, context?: "borrow" | "swap", server?: { available?: number; reserved?: number }) => void;
  prefill?: Prefill | null;
};

export function ItemRequestForm({
  item,
  requestType,
  isOpen,
  onClose,
  swapOfferItem,
  swapRequestedExtraItems,
  onInsufficientCoins,
  prefill,
}: Props) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const bands = usePricingBands(); // the server's deposit bands, rental rates and discounts (re-renders this form when they load)
  const { requireCapability, showVerificationModal, VerificationModal } =
    useVerification();

  // Get current user info for personalized messages
  const { data: userData } = useQuery({
    queryKey: ["/api/user"],
  });

  const form = useForm<z.input<typeof formSchema>, unknown, z.output<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      message: "",
      startDate: "",
      endDate: "",
      conditionConfirmed: false,
      replacementValueAcknowledged: false,
      deliveryMethod: "in_person",
      depositMethod: "in_app",
    },
  });

  // Fetch booked date windows for this item so we can block conflicting dates
  const { data: bookedRanges = [] } = useQuery<{ startDate: string; endDate: string }[]>({
    queryKey: ["/api/items", item.id, "booked-dates"],
    queryFn: () => fetch(`/api/items/${item.id}/booked-dates`).then(r => r.json()),
    enabled: isOpen && (requestType === "BORROW" || requestType === "RENT"),
  });

  // Returns true if [s1,e1) overlaps [s2,e2)
  const datesOverlap = (s1: string, e1: string, s2: string, e2: string) =>
    s1 < e2 && e1 > s2;

  const watchedStart = form.watch("startDate");
  const watchedEnd = form.watch("endDate");
  const conflictingRange = (watchedStart && watchedEnd)
    ? bookedRanges.find(r => datesOverlap(watchedStart, watchedEnd, r.startDate, r.endDate))
    : null;
  const user = userData as {
    id?: number;
    username?: string;
  } | null;
  const missingVerification = readCapabilities(userData as any)?.missing ?? [];

  // When the form opens with prefill data (e.g. after a withdrawn offer), apply it
  useEffect(() => {
    if (isOpen && prefill) {
      if (prefill.startDate) form.setValue("startDate", prefill.startDate);
      if (prefill.endDate) form.setValue("endDate", prefill.endDate);
      if (prefill.deliveryMethod === "in_person")
        form.setValue("deliveryMethod", prefill.deliveryMethod);
      if (
        prefill.depositMethod === "in_app" ||
        prefill.depositMethod === "in_person"
      )
        form.setValue("depositMethod", prefill.depositMethod);
    }
  }, [isOpen, prefill]);

  // Auto-populate dates with common ranges
  const setQuickDateRange = (days: number) => {
    const today = new Date();
    const start = new Date(today);
    start.setDate(today.getDate() + 1); // Start tomorrow
    const end = new Date(start);
    end.setDate(start.getDate() + days - 1);

    form.setValue("startDate", start.toLocaleDateString("en-CA"));
    form.setValue("endDate", end.toLocaleDateString("en-CA"));
  };

  const createRequestMutation = useMutation({
    mutationFn: async (data: z.infer<typeof formSchema>) => {
      const res = await apiRequest("POST", `/api/items/${item.id}/request`, {
        ...data,
        requestType,
        swapOfferItemId: swapOfferItem?.[0]?.id,
        swapOfferedItemIds: swapOfferItem?.map((i) => i.id) ?? [],
        swapRequestedItemIds: swapRequestedExtraItems?.map((i) => i.id) ?? [],
        deliveryMethod: data.deliveryMethod,
        depositMethod: data.depositMethod,
        // The acknowledgment belongs to the in-app deposit; an in-person borrow never shows or needs it.
        replacementValueAcknowledged: data.depositMethod === "in_app" ? data.replacementValueAcknowledged : false,
      });
      if (!res.ok) {
        const errorData = await res.json();
        const error = new Error(
          errorData.error || "Failed to send request",
        ) as Error & { code?: string };
        (error as any).code = errorData.code;
        throw error;
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/requests"] });
      toast({
        title: "Request Sent!",
        description: "The owner will be notified of your request.",
      });
      onClose();
    },
    onError: (error: Error & { code?: string }) => {
      if ((error as any).code === "EMAIL_NOT_VERIFIED") {
        toast({
          title: "Email Verification Required",
          description: "Please verify your email address to send requests.",
          variant: "destructive",
        });
      } else if ((error as any).code === "FULL_VERIFICATION_REQUIRED") {
        // Radix dialogs do not reliably stack in the browser preview. Close the
        // request form first, then present the single verification dialog.
        onClose();
        setTimeout(showVerificationModal, 150);
      } else if ((error as any).code === "BORROW_LIMIT_REACHED") {
        toast({
          title: "Failed to send request",
          description: error.message,
          variant: "destructive",
          action: (
            <ToastAction altText="Upgrade membership" asChild>
              <Link href="/subscription" className="shrink-0 rounded-md border border-white/40 bg-white/20 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/30 transition-colors">
                Upgrade
              </Link>
            </ToastAction>
          ),
        });
      } else if ((error as any).code === "INSUFFICIENT_SHARECOINS" && onInsufficientCoins) {
        // The server's own check, for when the balance shown here was out of date: same modal as the check before sending.
        onClose();
        onInsufficientCoins((error as any).required ?? 0, requestType === "SWAP" ? "swap" : "borrow", { available: (error as any).available, reserved: (error as any).reserved });
      } else if ((error as any).code === "OVERDUE_BORROW_RESTRICTED") {
        toast({
          title: "Return overdue item first",
          description: error.message,
          variant: "destructive",
        });
      } else {
        toast({
          title: "Failed to send request",
          description: error.message,
          variant: "destructive",
        });
      }
    },
  });

  return (
    <>
      <Dialog open={isOpen} onOpenChange={onClose}>
        <DialogContent className="w-[calc(100vw-1rem)] max-w-[420px] sm:max-w-lg bg-white flex flex-col max-h-[92dvh] p-0 gap-0 overflow-hidden rounded-2xl">
          <DialogHeader className="shrink-0 px-5 pt-5 pb-3 border-b">
            <DialogTitle className="pr-6 text-base font-semibold leading-snug line-clamp-2">
              {requestType === "GIFT"
                ? `Request ${item.name} as a gift`
                : `Request to ${requestType.toLowerCase()} ${item.name}`}
            </DialogTitle>
          </DialogHeader>

          {/* Scrollable body — everything below the header */}
          <div className="flex-1 overflow-y-auto px-5 pb-6 pt-4 space-y-4">

          {/* Verification warning for BORROW/RENT if user is not fully verified */}
          {(requestType === "BORROW" || requestType === "RENT") &&
            user &&
            isLocked(userData as any, capabilityForRequestType(requestType)) && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 space-y-2">
                <div className="flex items-center gap-1 text-amber-800 font-medium">
                  <BadgeCheck className="h-4 w-4" />
                  <span>Verification</span>
                  <span className="font-normal">
                    is Required to{" "}
                    {requestType === "BORROW" ? "Borrow" : "Rent"} Items
                  </span>
                </div>
                <div className="flex flex-col gap-1 text-sm">
                  <div className="flex items-center gap-2">
                    {!missingVerification.includes("id") ? (
                      <Check className="h-4 w-4 text-green-600" />
                    ) : (
                      <div className="h-4 w-4 rounded border-2 border-amber-400" />
                    )}
                    <span
                      className={
                        !missingVerification.includes("id") ? "text-green-700" : "text-amber-700"
                      }
                    >
                      Identity verification
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {!missingVerification.includes("card") ? (
                      <Check className="h-4 w-4 text-green-600" />
                    ) : (
                      <div className="h-4 w-4 rounded border-2 border-amber-400" />
                    )}
                    <span
                      className={
                        !missingVerification.includes("card")
                          ? "text-green-700"
                          : "text-amber-700"
                      }
                    >
                      Payment method on file
                    </span>
                  </div>
                </div>
                <Link
                  href="/verification"
                  className="text-sm text-teal-600 hover:text-teal-700 font-medium underline"
                >
                  Complete verification →
                </Link>
              </div>
            )}

          {requestType === "SWAP" &&
            swapOfferItem &&
            swapOfferItem.length > 0 && (
              <div className="bg-[#E6FBF5] border border-[#0DCEA1]/30 rounded-lg p-4 space-y-3">
                <div className="flex items-center gap-2 text-[#0BB88C] font-medium">
                  <ArrowLeftRight className="h-4 w-4" />
                  Swap Summary
                </div>
                <div className="flex items-start gap-3">
                  {/* Your side */}
                  <div className="flex-1 min-w-0">
                    <div className="text-xs text-[#0DCEA1] mb-1.5">
                      You're offering:
                    </div>
                    <div className="space-y-1.5">
                      {swapOfferItem.map((offerItem) => (
                        <div
                          key={offerItem.id}
                          className="flex items-center gap-2"
                        >
                          <div className="w-8 h-8 bg-gray-100 rounded overflow-hidden flex-shrink-0">
                            {offerItem.photos?.[0] ? (
                              <img
                                src={offerItem.photos[0]}
                                alt={offerItem.name}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center">
                                <Camera className="h-3 w-3 text-gray-400" />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-[11px] font-medium text-gray-900 truncate">
                              {offerItem.name}
                            </p>
                            <p className="text-xs text-[#0BB88C] flex items-center gap-0.5">
                              <Coins className="h-3 w-3" />
                              {getTierShareCoins((offerItem as any).tier || 2, bands) ?? "—"}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <ArrowLeftRight className="h-5 w-5 text-[#0DCEA1]/70 mt-5 flex-shrink-0" />
                  {/* Their side */}
                  <div className="flex-1 min-w-0">
                    <div className="text-xs text-[#0DCEA1] mb-1.5">
                      For their:
                    </div>
                    <div className="space-y-1.5">
                      {[item, ...(swapRequestedExtraItems ?? [])].map((theirItem) => (
                        <div key={theirItem.id} className="flex items-center gap-2">
                          <div className="w-8 h-8 bg-gray-100 rounded overflow-hidden flex-shrink-0">
                            {theirItem.photos?.[0] ? (
                              <img
                                src={theirItem.photos[0]}
                                alt={theirItem.name}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center">
                                <Camera className="h-3 w-3 text-gray-400" />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-[11px] font-medium text-gray-900 truncate">
                              {theirItem.name}
                            </p>
                            <p className="text-xs text-[#0BB88C] flex items-center gap-0.5">
                              <Coins className="h-3 w-3" />
                              {getTierShareCoins((theirItem as any).tier || 2, bands) ?? "—"}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
                {/* Offset summary */}
                {(() => {
                  const yourSC = sumTierShareCoins(swapOfferItem.map((i) => (i as any).tier || 2), bands);
                  const theirSC = sumTierShareCoins([item, ...(swapRequestedExtraItems ?? [])].map((i) => (i as any).tier || 2), bands);
                  if (yourSC === null || theirSC === null) return null;
                  const result = calculateMultiSwap(yourSC, theirSC);
                  return result.isFair ? null : (
                    <div
                      className={`flex items-center gap-2 text-xs p-2 rounded ${
                        result.offsetDirection === "you_pay" ? "text-amber-700" : "text-green-600"
                      }`}
                    >
                      <Coins className="h-4 w-4 flex-shrink-0" />
                      <span>
                        {result.offsetDirection === "you_pay"
                          ? `You pay ${result.offset} ShareCoins to balance the swap`
                          : `You receive ${result.offset} ShareCoins`}
                      </span>
                    </div>
                  );
                })()}
              </div>
            )}

          {requestType === "GIFT" && (
            <div className="bg-pink-50 border border-pink-200 rounded-lg p-4 space-y-2">
              <div className="flex items-center gap-2 text-pink-600 font-medium">
                <Gift className="h-4 w-4" />
                Gift Request
              </div>
              <p className="text-sm text-pink-700">
                You're requesting{" "}
                <span className="font-medium">{item.name}</span> as a free gift
                from the owner. No ShareCoins or payment required!
              </p>
            </div>
          )}

          <Form {...form}>
            <form
              onSubmit={form.handleSubmit((data) => {
                if (requestType === "BORROW" && data.startDate && data.endDate) {
                  const maximumEnd = maximumBorrowEndDate(data.startDate);
                  if (maximumEnd && data.endDate > maximumEnd) {
                    form.setError("endDate", {
                      message: "Borrowing is limited to 12 months.",
                    });
                    return;
                  }
                }
                // No balance check here: the server decides (with its own rounding, and what accepted requests have reserved) and
                // answers with the Not Enough ShareCoins modal, handled in onError below.
                requireCapability(capabilityForRequestType(requestType), () =>
                  createRequestMutation.mutate(data),
                );
              })}
              className="space-y-4 mt-4"
            >
              {/* Date Selection - Hide for SWAP and GIFT */}
              {requestType !== "SWAP" && requestType !== "GIFT" && (
                <div>
                  <div className="flex items-center gap-4 mb-2">
                    <span className="flex items-center gap-1.5 text-sm font-medium text-gray-700">
                      <Calendar className="h-4 w-4" />
                      Start Date
                    </span>
                    <span className="text-sm font-medium text-gray-700">Return Date</span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <FormField
                      control={form.control}
                      name="startDate"
                      render={({ field }) => (
                        <FormItem className="space-y-0">
                          <FormControl>
                            <Input
                              type="date"
                              {...field}
                              min={new Date().toLocaleDateString("en-CA")}
                              className="border border-gray-200 rounded-xl h-12 px-3 text-sm shadow-none focus-visible:ring-1 focus-visible:ring-teal-500"
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="endDate"
                      render={({ field }) => (
                        <FormItem className="space-y-0">
                          <FormControl>
                            <Input
                              type="date"
                              {...field}
                              min={
                                form.watch("startDate") ||
                                new Date().toLocaleDateString("en-CA")
                              }
                              max={
                                requestType === "BORROW"
                                  ? maximumBorrowEndDate(form.watch("startDate"))
                                  : undefined
                              }
                              className="border border-gray-200 rounded-xl h-12 px-3 text-sm shadow-none focus-visible:ring-1 focus-visible:ring-teal-500"
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                </div>
              )}

              {/* Booked-dates conflict warning */}
              {requestType !== "SWAP" && requestType !== "GIFT" && bookedRanges.length > 0 && (
                <div className="rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800 space-y-1">
                  <p className="font-semibold">Item is already booked during:</p>
                  {bookedRanges.map((r, i) => {
                    const fmt = (d: string) => new Date(d + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
                    return (
                      <p key={i} className="text-amber-700">
                        {fmt(r.startDate)} – {fmt(r.endDate)}
                      </p>
                    );
                  })}
                  {conflictingRange && (
                    <p className="font-semibold text-red-600 mt-1">
                      ⚠ Your selected dates overlap with a booked period. Please choose different dates.
                    </p>
                  )}
                </div>
              )}

              {/* Rental Cost Breakdown - Only for RENT */}
              {requestType === "RENT" &&
                (() => {
                  const startDate = form.watch("startDate");
                  const endDate = form.watch("endDate");
                  const deliveryMethod = form.watch("deliveryMethod");

                  // Calculate rental days
                  let rentalDays = 0;
                  if (startDate && endDate) {
                    const start = new Date(startDate);
                    const end = new Date(endDate);
                    rentalDays = Math.max(
                      1,
                      Math.ceil(
                        (end.getTime() - start.getTime()) /
                          (1000 * 60 * 60 * 24),
                      ),
                    );
                  }

                  // The owner's own rate and deposit when set; otherwise what the server's bands give for the item's value.
                  const itemValue = Number((item as any).replacementValue);
                  const weeklyRate =
                    Number((item as any).dollarsPrice) ||
                    calculateRentalRate(itemValue, (item as any).category || (item as any).itemType, bands)?.weeklyRate ||
                    0;
                  const pricing =
                    rentalDays > 0 && weeklyRate > 0
                      ? calculateRentalPrice(weeklyRate, rentalDays, bands)
                      : null;
                  const discountLabel = pricing
                    ? getDiscountLabel(pricing.days, bands)
                    : "";

                  // Deposit (from item's securityDeposit field)
                  const ownerDeposit = Number((item as any).securityDeposit);
                  const rawDeposit = ownerDeposit > 0 ? ownerDeposit : calculateRentalDeposit(itemValue, bands)?.deposit ?? 0;
                  const deposit = itemValue > 0 ? Math.min(rawDeposit, itemValue) : rawDeposit; // never more than the item is worth

                  return (
                    <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 space-y-2">
                      <div className="text-gray-700 font-medium text-sm">
                        Cost Breakdown
                      </div>

                      {pricing ? (
                        <div className="space-y-1.5 text-sm">
                          <div className="flex justify-between">
                            <span className="text-gray-600">
                              Rental ({pricing.days}{" "}
                              {pricing.days === 1 ? "day" : "days"} × $
                              {pricing.dailyRate.toFixed(2)}/day)
                            </span>
                            <span className="font-medium">
                              ${pricing.subtotal.toFixed(2)}
                            </span>
                          </div>
                          {pricing.discountPct > 0 && (
                            <div className="flex justify-between text-teal-700">
                              <span className="flex items-center gap-1">
                                <Tag className="h-3 w-3" />
                                {discountLabel}
                              </span>
                              <span className="font-medium">
                                −${pricing.discountAmount.toFixed(2)}
                              </span>
                            </div>
                          )}
                          <div className="flex justify-between font-semibold border-t border-gray-200 pt-1.5 mt-0.5">
                            <span>Rental total</span>
                            <span className="text-teal-700">
                              ${pricing.total.toFixed(2)}
                            </span>
                          </div>
                          <div className="flex justify-between text-gray-500 text-xs">
                            <span>Processing fee (not refundable if you cancel)</span>
                            <span data-testid="text-rental-request-processing-fee">${(processingFeeFor(bands, pricing.total + deposit) ?? 0).toFixed(2)}</span>
                          </div>
                          <div className="border-t border-gray-200 pt-1.5 mt-0.5">
                            <div className="flex justify-between">
                              <span className="text-gray-600 flex items-center gap-1">
                                <Shield className="h-3 w-3" />
                                Security deposit
                              </span>
                              <span className="font-medium">
                                {deposit > 0 ? `$${deposit.toFixed(2)}` : "—"}
                              </span>
                            </div>
                            <p className="text-[10px] text-gray-400 mt-0.5">
                              Refundable charge: taken with the rental, refunded after a normal return
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-1 text-xs text-gray-500">
                          <p>Select dates to see cost breakdown</p>
                          <div className="flex gap-3 pt-1">
                            <span className="text-teal-600 font-medium">
                              multi-week: 10% off
                            </span>
                            <span className="text-teal-600 font-medium">
                              monthly: 20% off
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

              {/* Borrow Cost Breakdown - Only for BORROW */}
              {requestType === "BORROW" &&
                (() => {
                  // Watch dates and calculate days
                  const startDate = form.watch("startDate");
                  const endDate = form.watch("endDate");
                  const deliveryMethod = form.watch("deliveryMethod");

                  const weeklyPrice =
                    parseFloat((item as any).shareCoinPrice || "0") || 5;

                  let borrowDays = 0;
                  if (startDate && endDate) {
                    const start = new Date(startDate);
                    const end = new Date(endDate);
                    // end date = return day, so usage days = end - start (no +1)
                    borrowDays = Math.max(
                      1,
                      Math.ceil(
                        (end.getTime() - start.getTime()) /
                          (1000 * 60 * 60 * 24),
                      ),
                    );
                  }

                  // Duration-based cost: ceil( (weeklyPrice / 7) × days )
                  const proratedCost =
                    borrowDays > 0
                      ? Math.max(1, Math.ceil((weeklyPrice / 7) * borrowDays))
                      : weeklyPrice;

                  // Trust-based deposit: the item's replacement value sets it (its deposit band's share), less the trust discount
                  const viewerTrustScore = (user as any)?.trustScore || 0;
                  const depositCalc = calculateSecurityDeposit(
                    Number((item as any).replacementValue),
                    viewerTrustScore,
                    bands,
                  );

                  // Check if deposit is applicable (has valid replacement value)
                  const hasDeposit = hasValidReplacementValue(
                    (item as any).replacementValue,
                  );

                  return (
                    <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 space-y-2">
                      <div className="text-gray-700 font-medium text-sm">
                        Cost Breakdown
                      </div>

                      {borrowDays > 0 ? (
                        <div className="space-y-1.5 text-sm">
                          <div className="flex justify-between">
                            <span className="text-gray-600 flex items-center gap-1">
                              <Coins className="h-3 w-3 text-teal-600" />
                              ShareCoins ({borrowDays}{" "}
                              {borrowDays === 1 ? "day" : "days"})
                            </span>
                            <span className="font-medium">
                              {proratedCost} ShareCoins
                            </span>
                          </div>
                          <p className="text-[10px] text-gray-400">
                            {weeklyPrice} ShareCoins/week × {borrowDays}{" "}
                            {borrowDays === 1 ? "day" : "days"} ÷ 7
                          </p>
                          {hasDeposit && depositCalc && (
                            <div className="border-t border-gray-200 pt-1.5 mt-1.5">
                              <div className="flex justify-between">
                                <span className="text-gray-600 flex items-center gap-1">
                                  <Shield className="h-3 w-3" />
                                  Trust-deposit
                                </span>
                                {depositCalc.discountPercentage > 0 ? (
                                  <span className="font-medium flex items-center gap-1.5">
                                    <span className="relative text-gray-400">
                                      <span className="absolute inset-0 flex items-center">
                                        <span className="w-full h-[1px] bg-gray-400"></span>
                                      </span>
                                      ${depositCalc.baseDeposit}
                                    </span>
                                    <span className="text-teal-600">
                                      ${depositCalc.finalDeposit}
                                    </span>
                                  </span>
                                ) : (
                                  <span className="font-medium">
                                    ${depositCalc.finalDeposit}
                                  </span>
                                )}
                              </div>
                              {depositCalc.discountPercentage > 0 && (
                                <p className="text-[10px] text-teal-600 mt-0.5">
                                  {depositCalc.discountPercentage}% discount
                                  from your trust score
                                </p>
                              )}
                              {(() => {
                                // 3 days or less: a hold, no fee. 4 days or more: the deposit is charged (and refunded after return) with a processing fee.
                                const days = borrowRuleDays(watchedStart, watchedEnd);
                                const mode = borrowDepositMode(bands, days);
                                const fee = borrowDepositFee(bands, depositCalc.finalDeposit, days);
                                return mode === "refundable_charge" ? (
                                  <>
                                    <p className="text-[10px] text-gray-400 mt-0.5">
                                      ${depositCalc.finalDeposit} charged now and refunded after the item is returned (a deposit hold isn't used for borrows of 4 days or more)
                                    </p>
                                    {!!fee && (
                                      <p className="text-[10px] text-muted-foreground mt-0.5" data-testid="text-borrow-processing-fee">
                                        Processing fee: ${fee.toFixed(2)} (covers the card fees; not refunded once the borrow goes ahead)
                                      </p>
                                    )}
                                  </>
                                ) : (
                                  <p className="text-[10px] text-gray-400 mt-0.5">
                                    {holdsEnabled()
                                      ? `${"$"}${depositCalc.finalDeposit} temporary card hold — not charged unless a claim is opened. No processing fee.`
                                      : `${"$"}${depositCalc.finalDeposit} charged now and refunded after the item is returned.`}
                                  </p>
                                );
                              })()}
                            </div>
                          )}
                        </div>
                      ) : (
                        <p className="text-xs text-gray-500">
                          Select dates to see cost breakdown
                        </p>
                      )}
                    </div>
                  );
                })()}

              {/* Deposit Handoff Method - Only for BORROW */}
              {requestType === "BORROW" && (
                <FormField
                  control={form.control}
                  name="depositMethod"
                  render={({ field }) => {
                    // Calculate deposit for processing fee display
                    const viewerTrustScoreForDeposit =
                      (user as any)?.trustScore || 0;
                    const depositCalcForFee = calculateSecurityDeposit(
                      Number((item as any).replacementValue),
                      viewerTrustScoreForDeposit,
                      bands,
                    );
                    const feeDays = borrowRuleDays(watchedStart, watchedEnd);
                    const feeMode = borrowDepositMode(bands, feeDays);
                    const feeAmount = depositCalcForFee ? borrowDepositFee(bands, depositCalcForFee.finalDeposit, feeDays) : null;
                    const processingFee = feeAmount ? feeAmount.toFixed(2) : "—";

                    const depositValue = field.value;
                    return (
                      <FormItem className="space-y-3">
                        <FormLabel className="text-sm font-semibold text-gray-900">
                          How would you like to handle the deposit?
                        </FormLabel>
                        <FormControl>
                          <div className="grid grid-cols-2 gap-3">
                            {/* Handle In-app card */}
                            <button
                              type="button"
                              onClick={() => field.onChange("in_app")}
                              className={`text-left rounded-2xl px-4 py-3.5 transition-colors border ${
                                depositValue === "in_app"
                                  ? "bg-[#0DCEA1] border-[#0DCEA1] text-white"
                                  : "bg-white border-gray-200 text-gray-800 hover:bg-gray-50"
                              }`}
                            >
                              <div className="flex items-center gap-2 mb-1">
                                <Shield className={`h-4 w-4 flex-shrink-0 ${depositValue === "in_app" ? "text-white" : "text-gray-500"}`} />
                                <span className="font-semibold text-sm leading-tight">Handle In-app</span>
                              </div>
                              <p className={`text-xs font-medium ${depositValue === "in_app" ? "text-white/90" : "text-teal-600"}`}>
                                Recommended
                              </p>
                              {feeMode !== "refundable_charge" ? (
                                <p className={`text-xs mt-0.5 ${depositValue === "in_app" ? "text-white/80" : "text-gray-500"}`}>
                                  No processing fee
                                </p>
                              ) : (
                                <p className={`text-xs mt-0.5 ${depositValue === "in_app" ? "text-white/80" : "text-gray-500"}`}>
                                  Processing fee: ${processingFee}
                                </p>
                              )}
                            </button>

                            {/* Exchange In Person card */}
                            <button
                              type="button"
                              onClick={() => field.onChange("in_person")}
                              className={`text-left rounded-2xl px-4 py-3.5 transition-colors border ${
                                depositValue === "in_person"
                                  ? "bg-[#0DCEA1] border-[#0DCEA1] text-white"
                                  : "bg-white border-gray-200 text-gray-800 hover:bg-gray-50"
                              }`}
                            >
                              <div className="flex items-center gap-2 mb-1">
                                <MapPin className={`h-4 w-4 flex-shrink-0 ${depositValue === "in_person" ? "text-white" : "text-gray-500"}`} />
                                <span className="font-semibold text-sm leading-tight">Exchange In Person</span>
                              </div>
                              <p className={`text-xs ${depositValue === "in_person" ? "text-white/90" : "text-gray-600"}`}>
                                Do it yourself
                              </p>
                              <p className={`text-xs mt-0.5 ${depositValue === "in_person" ? "text-white/80" : "text-gray-500"}`}>
                                No processing fee
                              </p>
                            </button>
                          </div>
                        </FormControl>
                        {depositValue === "in_person" && (
                          <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                            ⚠️ ShareSwap is not responsible for in-person
                            deposits. You assume full responsibility for
                            collection, return, and any disputes — no platform
                            protection applies.
                          </p>
                        )}
                        <FormMessage />
                      </FormItem>
                    );
                  }}
                />
              )}


              {/* Non-Return Charge Acknowledgment - Only for BORROW */}
              {requestType === "BORROW" &&
                form.watch("depositMethod") === "in_app" &&
                hasValidReplacementValue((item as any).replacementValue) && (
                  <div className="bg-white border border-gray-200 rounded-lg p-2 space-y-1" data-testid="box-max-charge">
                    <div className="flex items-center gap-2 text-gray-700 font-medium text-sm">
                      Maximum Charge if Item Is Not Returned: $
                      {(item as any).replacementValue}
                    </div>

                    <div className="bg-gray-50 rounded-md p-1.5 space-y-1 text-[10px]">
                      <div className="flex items-center gap-2">
                        <span className="text-green-500">🟢</span>
                        <span className="text-gray-600">
                          <span className="font-medium">Trust Deposit</span>{" "}
                          <span className="italic">
                            {holdsEnabled()
                              ? "— Temporary card hold, not a charge. Released after the item is returned normally; not charged unless a claim is opened."
                              : "— Refundable charge. Refunded after the item is returned normally, unless a claim is opened. The processing fee is not refunded."}
                          </span>
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-orange-500">🟠</span>
                        <span className="text-gray-600">
                          <span className="font-medium">Non-Return Charge</span>{" "}
                          <span className="italic">
                            — Charged only if the item is not returned. The total never goes above this amount.
                          </span>
                        </span>
                      </div>
                    </div>

                    <FormField
                      control={form.control}
                      name="replacementValueAcknowledged"
                      render={({ field }) => (
                        <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                          <FormControl>
                            <input
                              type="checkbox"
                              checked={field.value}
                              onChange={field.onChange}
                              className="h-3.5 w-3.5 mt-0.5 accent-teal-600"
                            />
                          </FormControl>
                          <div className="space-y-1 leading-none">
                            <FormLabel className="text-xs font-normal cursor-pointer text-gray-700">
                              I understand I may be charged up to $
                              {(item as any).replacementValue} if I don't return
                              the item.
                            </FormLabel>
                          </div>
                        </FormItem>
                      )}
                    />

                    <Link
                      href="/faq#deposits-coverage"
                      className="text-xs text-teal-600 hover:text-teal-700 hover:underline inline-block"
                    >
                      How protection works
                    </Link>
                  </div>
                )}

              {/* Non-Return Charge Acknowledgment - Only for RENT */}
              {requestType === "RENT" &&
                hasValidReplacementValue((item as any).replacementValue) && (
                  <div className="bg-white border border-gray-200 rounded-lg p-2 space-y-1">
                    <div className="flex items-center gap-2 text-gray-700 font-medium text-sm">
                      Maximum Charge if Item Is Not Returned: $
                      {(item as any).replacementValue}
                    </div>

                    <div className="bg-gray-50 rounded-md p-1.5 space-y-1 text-[10px]">
                      <div className="flex items-center gap-2">
                        <span className="text-green-500">🟢</span>
                        <span className="text-gray-600">
                          <span className="font-medium">Security Deposit</span>{" "}
                          {holdsEnabled()
                            ? "— Temporary card hold, not a charge. Released after the item is returned normally; not charged unless a claim is opened."
                            : "— Refundable charge. Refunded after the item is returned normally, unless a claim is opened. The processing fee is not refunded."}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-orange-500">🟠</span>
                        <span className="text-gray-600">
                          <span className="font-medium">Non-Return Charge</span>{" "}
                          <span className="italic">
                            — Charged only if the item is not returned.
                          </span>
                        </span>
                      </div>
                    </div>

                    <FormField
                      control={form.control}
                      name="replacementValueAcknowledged"
                      render={({ field }) => (
                        <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                          <FormControl>
                            <input
                              type="checkbox"
                              checked={field.value}
                              onChange={field.onChange}
                              className="h-3.5 w-3.5 mt-0.5 accent-teal-600"
                            />
                          </FormControl>
                          <div className="space-y-1 leading-none">
                            <FormLabel className="text-xs font-normal cursor-pointer text-gray-700">
                              I understand I may be charged up to $
                              {(item as any).replacementValue} only if the item
                              is not returned.
                            </FormLabel>
                          </div>
                        </FormItem>
                      )}
                    />

                    <Link
                      href="/faq#deposits-coverage"
                      className="text-xs text-teal-600 hover:text-teal-700 hover:underline inline-block"
                    >
                      How protection works
                    </Link>
                  </div>
                )}

              {/* Condition Confirmation - Only for SWAP */}
              {requestType === "SWAP" && (
                <FormField
                  control={form.control}
                  name="conditionConfirmed"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-start space-x-3 space-y-0 rounded-md border p-3">
                      <FormControl>
                        <input
                          type="checkbox"
                          checked={field.value}
                          onChange={field.onChange}
                          className="h-4 w-4 mt-0.5 accent-[#0DCEA1]"
                        />
                      </FormControl>
                      <div className="space-y-1 leading-none">
                        <FormLabel className="text-sm font-normal cursor-pointer">
                          I confirm {(swapOfferItem?.length ?? 0) > 1 ? "these items match" : "this item matches"} the condition stated.
                        </FormLabel>
                      </div>
                    </FormItem>
                  )}
                />
              )}

              {/* Short note to owner */}
              <FormField
                control={form.control}
                name="message"
                render={({ field }) => (
                  <FormItem>
                    <div className="flex items-center justify-between">
                      <FormLabel>
                        Note to owner{" "}
                        <span className="font-normal text-muted-foreground">
                          (optional)
                        </span>
                      </FormLabel>
                      <span
                        className={`text-[11px] tabular-nums ${(field.value?.length ?? 0) > 120 ? "text-orange-500" : "text-muted-foreground"}`}
                      >
                        {field.value?.length ?? 0}/140
                      </span>
                    </div>
                    <FormControl>
                      <Textarea
                        {...field}
                        rows={2}
                        maxLength={140}
                        placeholder="Anything the owner should know?"
                        className="resize-none"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 sm:gap-4">
                <Button type="button" variant="outline" onClick={onClose} className="w-full sm:w-auto">
                  Cancel
                </Button>
                <Button
                  type="submit"
                  className="w-full sm:w-auto"
                  disabled={
                    createRequestMutation.isPending ||
                    !!conflictingRange ||
                    (requestType === "BORROW" &&
                      form.watch("depositMethod") === "in_app" &&
                      hasValidReplacementValue(
                        (item as any).replacementValue,
                      ) &&
                      !form.watch("replacementValueAcknowledged"))
                  }
                >
                  Send Request
                </Button>
              </div>
            </form>
          </Form>

          </div>{/* end scrollable body */}
        </DialogContent>
      </Dialog>

      <VerificationModal />
    </>
  );
}
