import { useState, useEffect } from "react";
import { Navbar } from "@/components/shared/navbar";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { Link, useLocation } from "wouter";
import {
  Trash2,
  Plus,
  Package,
  Coins,
  DollarSign,
  ArrowLeftRight,
  Sparkles,
  Pencil,
  AlertTriangle,
  RefreshCw,
} from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { formatMoney } from "@/lib/money";
import { getTierShareCoins, getTierSubtitle } from "@/lib/swap-calculator";
import { usePricingBands } from "@/lib/pricing-bands";
import { calculateRentalRate } from "@/lib/rental-calculator";
import { useToast } from "@/hooks/use-toast";
import type { SelectItem } from "@db/schema";
import { getInventoryStatus, isListingExpired, type StatusKey, type FilterGroup, type InventoryStatus } from "@/lib/inventory-status";

const TIER_NAMES: Record<number, string> = {
  1: "Tier 1 – Budget Friendly",
  2: "Tier 2 – Everyday Household",
  3: "Tier 3 – Premium Item",
  4: "Tier 4 – High Value Item",
};

// ─── Flat status system ───────────────────────────────────────────────────────

// ─── Badge colours per status ─────────────────────────────────────────────────

function getStatusBadgeClasses(status: InventoryStatus): {
  outer: string;
  dot: string;
} {
  if (status.isDisputed)
    return { outer: "bg-red-700/90 text-white", dot: "bg-red-300" };
  switch (status.status) {
    case "available":
      return { outer: "bg-green-700/80 text-white", dot: "bg-green-400" };
    case "unavailable":
      return { outer: "bg-rose-800/90 text-white", dot: "bg-rose-400" };
    case "lent_out":
      return { outer: "bg-amber-500/90 text-white", dot: "bg-amber-200" };
    case "rented_out":
      return { outer: "bg-amber-600/90 text-white", dot: "bg-amber-200" };
    case "gifted":
      return { outer: "bg-gray-600 text-white", dot: "bg-gray-300" };
    case "swapped":
      return { outer: "bg-gray-600 text-white", dot: "bg-gray-300" };
    default:
      return { outer: "bg-gray-600 text-white", dot: "bg-gray-300" };
  }
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function MyItemsPage() {
  const pricingBands = usePricingBands(); // the server's ShareCoin tier table (re-renders this page when it loads)
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<FilterGroup>("all");
  const [showNoItemsDialog, setShowNoItemsDialog] = useState(false);
  const [itemToDelete, setItemToDelete] = useState<
    (SelectItem & { activeRequest?: any }) | null
  >(null);
  const [relistItem, setRelistItem] = useState<(SelectItem & { activeRequest?: any }) | null>(null);
  const [relistOption, setRelistOption] = useState<"indefinitely" | "1month" | "3months" | "6months" | "1year" | "custom">("indefinitely");
  const [relistCustomFrom, setRelistCustomFrom] = useState("");
  const [relistCustomTo, setRelistCustomTo] = useState("");

  const { data: items = [], isLoading } = useQuery<
    (SelectItem & { activeRequest?: any })[]
  >({
    queryKey: ["/api/my-items"],
    enabled: !!user,
  });

  // Borrow or rent saved while the AI could not be reached: once it has valued the item, the owner confirms the maximum charge to turn it on.
  const awaitingConfirmation = items.filter((i) => (i as any).valuation?.status === "awaiting_confirmation" && Number((i as any).replacementValue) > 0);
  const confirmValuationMutation = useMutation({
    mutationFn: async (itemId: number) => {
      const res = await apiRequest("POST", `/api/items/${itemId}/confirm-valuation`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-items"] });
      toast({ title: "Borrowing and renting are on", description: "Your item can now be requested." });
    },
    onError: (error: any) => {
      toast({ title: "Couldn't turn it on", description: error.message || "Please try again.", variant: "destructive" });
    },
  });

  const deleteItemMutation = useMutation({
    mutationFn: async (itemId: number) => {
      await apiRequest("DELETE", `/api/items/${itemId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-items"] });
      const status = itemToDelete ? getInventoryStatus(itemToDelete) : null;
      toast({
        title:
          status?.status === "gifted" || status?.status === "swapped"
            ? "Removed from history"
            : "Item Removed",
        description: "Your item has been removed from your inventory.",
      });
      setItemToDelete(null);
    },
    onError: (error: any) => {
      toast({
        title: "Cannot remove item",
        description:
          error.message || "Could not remove the item. Please try again.",
        variant: "destructive",
      });
      setItemToDelete(null);
    },
  });

  const relistItemMutation = useMutation({
    mutationFn: async ({ itemId, availableToDate }: { itemId: number; availableToDate?: string }) => {
      await apiRequest("POST", `/api/items/${itemId}/relist`, { availableToDate });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-items"] });
      setRelistItem(null);
      toast({
        title: "Item relisted",
        description: "Your item is now live and available to neighbours.",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Could not relist",
        description: error.message || "Please try again.",
        variant: "destructive",
      });
    },
  });

  function openRelistDialog(item: SelectItem & { activeRequest?: any }) {
    setRelistOption("indefinitely");
    setRelistCustomFrom("");
    setRelistCustomTo("");
    setRelistItem(item);
  }

  function getRelistExpiry(): string | undefined {
    const today = new Date();
    if (relistOption === "indefinitely") return undefined;
    if (relistOption === "custom") return relistCustomTo || undefined;
    const end = new Date(today);
    if (relistOption === "1month") end.setMonth(end.getMonth() + 1);
    else if (relistOption === "3months") end.setMonth(end.getMonth() + 3);
    else if (relistOption === "6months") end.setMonth(end.getMonth() + 6);
    else if (relistOption === "1year") end.setFullYear(end.getFullYear() + 1);
    return end.toISOString().split("T")[0];
  }

  useEffect(() => {
    if (!isLoading && items.length === 0 && filter === "all") {
      setShowNoItemsDialog(true);
    }
  }, [items.length, isLoading, filter]);

  // ── Filtering ──────────────────────────────────────────────────────────────

  const STATUS_ORDER: Record<StatusKey, number> = {
    available: 0,
    lent_out: 1,
    rented_out: 2,
    unavailable: 3,
    gifted: 4,
    swapped: 5,
  };

  const filteredItems = items
    .filter((item) => {
      if (filter === "all") return true;
      return getInventoryStatus(item).status === filter;
    })
    .sort((a, b) => {
      if (filter !== "all") return 0; // preserve server order within a single-status filter
      return (
        STATUS_ORDER[getInventoryStatus(a).status] -
        STATUS_ORDER[getInventoryStatus(b).status]
      );
    });

  // ── Filter counts ──────────────────────────────────────────────────────────

  const statusKeys: StatusKey[] = [
    "available",
    "unavailable",
    "lent_out",
    "rented_out",
    "gifted",
    "swapped",
  ];
  const counts: Record<FilterGroup, number> = { all: items.length } as any;
  for (const key of statusKeys) {
    counts[key] = items.filter(
      (i) => getInventoryStatus(i).status === key,
    ).length;
  }

  const getItemCapabilities = (item: SelectItem) => {
    const caps: { label: string; gift?: boolean }[] = [];
    if (item.isLendable) caps.push({ label: "Borrow" });
    if (item.isRentable) caps.push({ label: "Rent" });
    if (item.isSwappable) caps.push({ label: "Swap" });
    if (item.isGift) caps.push({ label: "Gift", gift: true });
    return caps;
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#F3F4F6]">
        <Navbar />
        <main className="max-w-7xl mx-auto px-4 py-12">
          <div className="animate-pulse">
            <div className="h-8 bg-gray-200 rounded w-1/4 mb-8" />
            <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="h-64 bg-gray-200 rounded-lg" />
              ))}
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F3F4F6]">
      <Navbar />
      <main className="max-w-7xl mx-auto px-4 py-12">
        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold mb-2 flex items-center justify-center gap-2">
            <Package className="h-8 w-8 text-primary" />
            My Shared Items
          </h1>
        </div>

        {awaitingConfirmation.length > 0 && (
          <div className="mb-6 space-y-2" data-testid="valuation-confirm-banners">
            {awaitingConfirmation.map((item) => (
              <div key={item.id} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm" data-testid={`valuation-confirm-${item.id}`}>
                <p className="text-gray-700">
                  <span className="font-semibold">{item.name}</span> has been valued. Maximum charge if not returned:{" "}
                  <span className="font-semibold">{formatMoney(Number((item as any).replacementValue), (item as any).valuationCurrency)}</span>
                  {(item as any).valuationSource === "fallback" ? (
                    <span className="block text-xs text-amber-700">
                      Low-confidence estimate. Add brand, model, details or clearer photos to improve the estimate.
                    </span>
                  ) : null}
                </p>
                <Button size="sm" disabled={confirmValuationMutation.isPending} onClick={() => confirmValuationMutation.mutate(item.id)} data-testid={`button-confirm-valuation-${item.id}`}>
                  Turn on borrowing and renting
                </Button>
              </div>
            ))}
          </div>
        )}

        {/* Filter Tabs */}
        <div className="flex flex-wrap gap-2 mb-6 items-center">
          {(
            [
              { key: "all", label: "All" },
              { key: "available", label: "Available" },
              { key: "unavailable", label: "Unavailable" },
              { key: "lent_out", label: "Lent Out" },
              { key: "rented_out", label: "Rented Out" },
              { key: "gifted", label: "Gifted" },
              { key: "swapped", label: "Swapped" },
            ] as { key: FilterGroup; label: string }[]
          )
            .filter(({ key }) => key === "all" || (counts[key] ?? 0) > 0)
            .map(({ key, label }) => (
              <Button
                key={key}
                variant={filter === key ? "default" : "outline"}
                onClick={() => setFilter(key)}
                size="sm"
              >
                {label} ({counts[key] ?? 0})
              </Button>
            ))}
          <div className="hidden sm:block flex-1" />
          <Link href="/lend" className="ml-auto sm:ml-0">
            <Button size="sm">
              <Plus className="h-4 w-4 mr-1" />
              Add Your Item
            </Button>
          </Link>
        </div>

        {/* Items Grid */}
        {filteredItems.length === 0 ? (
          <div className="text-center py-12">
            <Package className="h-16 w-16 text-gray-300 mx-auto mb-4" />
            <h3 className="text-xl font-semibold text-gray-600 mb-2">
              {filter === "all"
                ? "No items yet"
                : `No ${filter.replace(/_/g, " ")} items`}
            </h3>
            <p className="text-gray-500">
              {filter === "all"
                ? "Start sharing by adding your first item to the marketplace"
                : `You don't have any items in this category right now`}
            </p>
          </div>
        ) : (
          <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredItems.map((item) => {
              const status = getInventoryStatus(item);
              const badge = getStatusBadgeClasses(status);
              const isPassed =
                status.status === "gifted" || status.status === "swapped";

              return (
                <Card
                  key={item.id}
                  className={`overflow-hidden hover:shadow-lg transition-shadow ${isPassed ? "opacity-75" : "cursor-pointer"}`}
                  onClick={() => !isPassed && navigate(`/lend?edit=${item.id}`)}
                >
                  <div className="aspect-video bg-muted relative">
                    {item.photos[0] ? (
                      <img
                        src={item.photos[0]}
                        alt={item.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center">
                        <Package className="h-12 w-12 text-muted-foreground" />
                      </div>
                    )}

                    {/* Top-left action buttons */}
                    <div className="absolute top-2 left-2 flex gap-1">
                      {!isPassed && (
                        <button
                          className="h-7 w-7 flex items-center justify-center rounded-md bg-white/90 hover:bg-white shadow-sm text-gray-500 hover:text-teal-600 transition-colors"
                          onClick={(e) => {
                            e.stopPropagation();
                            navigate(`/lend?edit=${item.id}`);
                          }}
                          title={(item as any).editLocked ? "View item (it can't be edited while it has an active request)" : "Edit item"}
                          data-testid={`button-edit-item-${item.id}`}
                          data-locked={(item as any).editLocked ? "true" : undefined}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {status.canDelete && (
                        <button
                          className="h-7 w-7 flex items-center justify-center rounded-md bg-white/90 hover:bg-white shadow-sm text-gray-500 hover:text-red-500 transition-colors"
                          onClick={(e) => {
                            e.stopPropagation();
                            setItemToDelete(item);
                          }}
                          title={status.deleteLabel}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    {/* Status badge — top right */}
                    <div
                      className={`absolute top-2 right-2 rounded-lg px-2.5 py-1 text-xs font-medium shadow-sm flex items-center gap-1.5 ${badge.outer}`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${badge.dot}`}
                      />
                      <span>{status.label}</span>
                    </div>
                  </div>

                  <CardContent className="p-4">
                    <h3 className="font-semibold text-lg mb-2">{item.name}</h3>
                    <p className="text-sm text-muted-foreground mb-3 line-clamp-2">
                      {item.description}
                    </p>

                    {/* Capabilities */}
                    <div className="flex flex-wrap gap-1 mb-3">
                      {getItemCapabilities(item).map((cap) => (
                        <Badge
                          key={cap.label}
                          variant="outline"
                          className="text-xs"
                        >
                          {cap.label}
                        </Badge>
                      ))}
                    </div>

                    {/* Condition */}
                    <div className="flex items-center gap-2 mb-3">
                      <span className="text-sm text-muted-foreground">
                        Condition:
                      </span>
                      <Badge variant="secondary" className="text-xs">
                        {(item as any).condition || "Good"}
                      </Badge>
                    </div>

                    {/* Rent rate: the owner's weekly rate, else the server's default for the item's value and category */}
                    {item.isRentable && (() => {
                      const own = Math.round(Number((item as any).dollarsPrice));
                      const weekly = own > 0 ? own : (Number((item as any).replacementValue) > 0 ? (calculateRentalRate(Number((item as any).replacementValue), (item as any).category, pricingBands)?.weeklyRate ?? null) : null);
                      return weekly ? (
                        <div className="px-3 py-1.5 bg-white rounded-lg border border-gray-200 mb-2" data-testid={`rate-rent-${item.id}`}>
                          <div className="flex items-center gap-1.5">
                            <DollarSign className="h-3.5 w-3.5 text-teal-600 shrink-0" />
                            <span className="font-bold text-gray-900 text-sm leading-none">{formatMoney(weekly)}</span>
                            <span className="text-xs text-gray-500">rent/week</span>
                          </div>
                        </div>
                      ) : null;
                    })()}

                    {/* Swap value: the item's ShareCoin tier value, which a swap is balanced against */}
                    {(item as any).tier && item.isSwappable && (
                      <div className="px-3 py-1.5 bg-white rounded-lg border border-gray-200 mb-2" data-testid={`rate-swap-${item.id}`}>
                        <div className="flex items-center gap-1.5">
                          <ArrowLeftRight className="h-3.5 w-3.5 text-teal-600 shrink-0" />
                          <span className="font-bold text-gray-900 text-sm leading-none">
                            {getTierShareCoins((item as any).tier, pricingBands) ?? "—"}
                          </span>
                          <span className="text-xs text-gray-500">ShareCoins: {getTierSubtitle((item as any).tier)}</span>
                        </div>
                      </div>
                    )}

                    {/* Borrow rate (ShareCoins) */}
                    {(item as any).tier && item.isLendable !== false && (
                      <TooltipProvider>
                        <div className="px-3 py-1.5 bg-white rounded-lg border border-gray-200 mb-2">
                          <div className="flex items-center gap-1.5">
                            <Coins className="h-3.5 w-3.5 text-teal-600 shrink-0" />
                            <span className="font-bold text-gray-900 text-sm leading-none">
                              {getTierShareCoins((item as any).tier, pricingBands) ?? "—"}
                            </span>
                            <span className="text-xs text-gray-500">
                              ShareCoins/week borrow
                            </span>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <div className="flex items-center gap-0.5 cursor-help ml-0.5">
                                  <Sparkles className="h-3 w-3 text-amber-400" />
                                  <span className="text-xs text-amber-500 font-medium">
                                    AI
                                  </span>
                                </div>
                              </TooltipTrigger>
                              <TooltipContent className="max-w-xs">
                                <p className="text-sm font-medium mb-1">
                                  AI-Powered Valuation
                                </p>
                                <p className="text-xs">
                                  AI analyzes condition, brand quality, category
                                  demand, and seasonal factors to determine the
                                  exact rate.
                                </p>
                              </TooltipContent>
                            </Tooltip>
                          </div>
                        </div>
                      </TooltipProvider>
                    )}

                    {/* Renewal prompt — expired listings */}
                    {status.status === "unavailable" &&
                      isListingExpired(item) && (
                        <div className="flex items-center justify-between gap-2 mt-2 p-2 bg-amber-50 rounded-lg border border-amber-200">
                          <div>
                            <p className="text-xs font-medium text-amber-800">
                              Listing expired
                            </p>
                            <p className="text-[10px] text-amber-600">
                              {new Date(
                                item.listingExpiresAt,
                              ).toLocaleDateString("en-US", {
                                month: "short",
                                day: "numeric",
                                year: "numeric",
                              })}
                            </p>
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs px-2 border-teal-400 text-teal-700 hover:bg-teal-50 shrink-0"
                            onClick={(e) => {
                              e.stopPropagation();
                              openRelistDialog(item);
                            }}
                          >
                            <RefreshCw className="h-3 w-3 mr-1" />
                            Relist Item
                          </Button>
                        </div>
                      )}

                    {/* Re-list prompt — unavailable but not expired (e.g. returned from swap/borrow) */}
                    {status.status === "unavailable" &&
                      !isListingExpired(item) && (
                        <div className="flex items-center justify-between gap-2 mt-2 p-2 bg-gray-50 rounded-lg border border-gray-200">
                          <p className="text-xs text-gray-500">
                            Ready to share again?
                          </p>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs px-2 border-teal-400 text-teal-700 hover:bg-teal-50 shrink-0"
                            onClick={(e) => {
                              e.stopPropagation();
                              openRelistDialog(item);
                            }}
                          >
                            <RefreshCw className="h-3 w-3 mr-1" />
                            Relist Item
                          </Button>
                        </div>
                      )}

                    {/* Undeletable notice */}
                    {!status.canDelete && (
                      <div className="flex items-center gap-1.5 text-xs text-gray-400 mt-1">
                        <AlertTriangle className="h-3 w-3" />
                        <span>
                          {status.isDisputed
                            ? "Locked — dispute in progress"
                            : status.status === "lent_out" ||
                                status.status === "rented_out"
                              ? "Locked while out with a neighbour"
                              : "Locked — active request pending"}
                        </span>
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        {/* Delete / Remove-from-history Dialog */}
        <Dialog
          open={!!itemToDelete}
          onOpenChange={(open) => !open && setItemToDelete(null)}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <div className="flex items-start gap-3">
                <div className="text-4xl">🗑️</div>
                <div>
                  <DialogTitle className="text-lg font-semibold mb-1">
                    Delete listing?
                  </DialogTitle>
                  <DialogDescription className="text-sm text-gray-600">
                    <span className="font-medium">
                      {`“${itemToDelete?.name ?? ""}”`}
                    </span>{" "}
                    will be permanently deleted. Past activity for this item
                    will stay in your history. This can&apos;t be undone.
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>
            <DialogFooter className="flex flex-col sm:flex-row gap-2 mt-4">
              <Button
                variant="outline"
                onClick={() => setItemToDelete(null)}
                className="flex-1"
              >
                Cancel
              </Button>
              <Button
                onClick={() =>
                  itemToDelete && deleteItemMutation.mutate(itemToDelete.id)
                }
                disabled={deleteItemMutation.isPending}
                className="flex-1 text-white"
                style={{ backgroundColor: "#0DCEA1" }}
              >
                {deleteItemMutation.isPending ? "Deleting..." : "Delete"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Relist Availability Period Dialog */}
        <Dialog open={!!relistItem} onOpenChange={(open) => { if (!open) setRelistItem(null); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Relist Item</DialogTitle>
              <DialogDescription>
                Choose how long to make <strong>{relistItem?.name}</strong> available.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2">
              <h3 className="font-medium text-sm">Availability Period</h3>
              <div className="flex flex-wrap gap-2">
                {(["indefinitely", "1month", "3months", "6months", "1year"] as const).map((opt) => (
                  <Button
                    key={opt}
                    type="button"
                    variant={relistOption === opt ? "default" : "outline"}
                    size="sm"
                    className="flex-1"
                    style={relistOption === opt ? { backgroundColor: "#0DCEA1", borderColor: "#0DCEA1" } : {}}
                    onClick={() => setRelistOption(opt)}
                  >
                    {opt === "indefinitely" ? "Indefinitely" : opt === "1month" ? "1 month" : opt === "3months" ? "3 months" : opt === "6months" ? "6 months" : "1 year"}
                  </Button>
                ))}
              </div>
              <Button
                type="button"
                variant={relistOption === "custom" ? "default" : "ghost"}
                size="sm"
                className="w-full text-muted-foreground text-xs"
                style={relistOption === "custom" ? { backgroundColor: "#0DCEA1", borderColor: "#0DCEA1" } : {}}
                onClick={() => setRelistOption("custom")}
              >
                Custom dates
              </Button>
              {relistOption === "custom" && (
                <div className="grid grid-cols-2 gap-4 p-4 bg-gray-50 rounded-lg border">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-gray-700">Available From</label>
                    <input
                      type="date"
                      className="w-full border rounded px-2 py-1.5 text-sm"
                      value={relistCustomFrom}
                      min={new Date().toISOString().split("T")[0]}
                      onChange={(e) => setRelistCustomFrom(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-gray-700">Available Until</label>
                    <input
                      type="date"
                      className="w-full border rounded px-2 py-1.5 text-sm"
                      value={relistCustomTo}
                      min={relistCustomFrom || new Date().toISOString().split("T")[0]}
                      onChange={(e) => setRelistCustomTo(e.target.value)}
                    />
                  </div>
                </div>
              )}
            </div>

            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => setRelistItem(null)}>Cancel</Button>
              <Button
                disabled={relistItemMutation.isPending || (relistOption === "custom" && !relistCustomTo)}
                style={{ backgroundColor: "#0DCEA1", borderColor: "#0DCEA1" }}
                onClick={() => {
                  if (!relistItem) return;
                  relistItemMutation.mutate({ itemId: relistItem.id, availableToDate: getRelistExpiry() });
                }}
              >
                {relistItemMutation.isPending ? "Relisting…" : "Relist Item"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* No Items Notification Dialog */}
        <Dialog open={showNoItemsDialog} onOpenChange={setShowNoItemsDialog}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <div className="flex items-start gap-3">
                <div className="text-4xl">📦</div>
                <div>
                  <DialogTitle className="text-lg font-semibold mb-1">
                    Your ShareChest is empty
                  </DialogTitle>
                  <DialogDescription className="text-sm text-gray-600">
                    You haven't shared anything yet. Add your first item to
                    start sharing with your neighbours.
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>
            <DialogFooter className="flex flex-col sm:flex-row gap-2 mt-4">
              <Button
                variant="outline"
                onClick={() => setShowNoItemsDialog(false)}
                className="flex-1"
              >
                Browse Anyway
              </Button>
              <Button
                onClick={() => {
                  setShowNoItemsDialog(false);
                  navigate("/lend");
                }}
                className="flex-1"
                style={{ backgroundColor: "#0DCEA1" }}
              >
                Add My First Item
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </main>
    </div>
  );
}
