import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { REPLAY_LABEL } from "@workspace/onboarding-content";
import { Button } from "@/components/ui/button";
import { holdsEnabled } from "@/lib/holds-flag";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Navbar } from "@/components/shared/navbar";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { COURIER_AVAILABLE } from "@/lib/courier";
import {
  ArrowLeftRight,
  Coins,
  HandHeart,
  DollarSign,
  Gift,
  Shield,
  Users,
  TrendingUp,
  Clock,
  HelpCircle,
  Package,
  Wallet,
  Sparkles,
  UserCheck,
  Leaf,
  Search,
  Lock,
  Check,
  CheckCircle,
  RotateCcw,
  Camera,
  ThumbsUp,
  ChevronRight,
  ChevronDown,
  MapPin,
  Send,
  BadgeCheck,
  Star,
  ShieldCheck,
  Flag,
  Heart,
  Truck,
  Compass,
} from "lucide-react";

export default function FAQPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();

  // Clears the account's "seen the tour" mark and goes home, where the tour starts again from step 1.
  const takeTheTour = async () => {
    try {
      await apiRequest("POST", "/api/user/onboarding-tutorial", { completed: false });
    } catch {
      toast({ title: "Couldn't start the tour", description: "Please try again.", variant: "destructive" });
      return;
    }
    // The old browser-only "seen" mark would make the home page treat the tour as finished again, so it goes too.
    if (user) {
      try { localStorage.removeItem(`hasSeenTutorial_${user.id}`); } catch { /* storage can be blocked */ }
    }
    await queryClient.invalidateQueries({ queryKey: ["/api/user"] });
    navigate("/");
  };

  // A link like /faq#deposits-coverage lands on its section. The page keeps growing for a moment after it mounts (the account loads,
  // fonts and the navbar settle), so a single early scroll ends up short; repeat it a few times, jumping rather than animating.
  // The accordion is controlled so a link to #processing-fee lands with that answer already open.
  const [openFaq, setOpenFaq] = useState<string>(() => (window.location.hash === "#processing-fee" ? "deposit-fee" : ""));
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.substring(1));
    if (!id) return;
    const jump = () => document.getElementById(id)?.scrollIntoView({ block: "start" });
    jump();
    const timers = [150, 500, 1200].map((ms) => setTimeout(jump, ms));
    return () => timers.forEach(clearTimeout);
  }, []);
  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar />
      <main className="max-w-4xl mx-auto px-4 py-8">
        <div className="mb-8">
          <h1 className="text-2xl font-semibold text-gray-800 mb-2">
            Help & FAQ
          </h1>
          <p className="text-gray-600">
            Everything you need to know to use the platform with confidence
          </p>
        </div>

        {user && (
          <Card className="mb-6 border-teal-200 bg-teal-50/60">
            <CardContent className="flex items-center justify-between gap-3 py-4">
              <div className="flex items-center gap-3">
                <Compass className="h-5 w-5 text-[#0DCEA1]" />
                <p className="text-sm text-gray-700">A quick walk through the app, one step at a time.</p>
              </div>
              <Button onClick={takeTheTour} data-testid="take-app-tour" style={{ backgroundColor: "#0DCEA1" }}>
                {REPLAY_LABEL}
              </Button>
            </CardContent>
          </Card>
        )}

        {/* Why ShareSwap? */}
        <Card className="mb-6">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Sparkles className="h-5 w-5 text-[#0DCEA1]" />
              Why ShareSwap?
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {/* Save Money or Earn Money */}
              <div className="bg-gradient-to-br from-[#E6FBF5] to-[#D0F5EB] rounded-xl p-5 py-6 text-center">
                <div className="w-20 h-20 mx-auto mb-4 bg-white rounded-full flex items-center justify-center relative">
                  {/* Paper money stack illustration */}
                  <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 scale-125">
                    {/* Back bill */}
                    <div className="absolute -left-0.5 top-1 w-11 h-6 bg-[#2E8B57] rounded-md rotate-[-8deg]">
                      <div className="absolute left-1 top-1 w-1.5 h-1.5 bg-[#3CB371] rounded-full opacity-60"></div>
                      <div className="absolute right-1 bottom-1 w-1.5 h-1.5 bg-[#3CB371] rounded-full opacity-60"></div>
                    </div>
                    {/* Front bill */}
                    <div className="w-11 h-6 bg-[#3CB371] rounded-md relative rotate-[5deg]">
                      {/* Center circle with $ */}
                      <div className="absolute inset-0 flex items-center justify-center">
                        <div className="w-4 h-4 bg-[#2E8B57] rounded-full flex items-center justify-center">
                          <span className="text-[10px] text-[#90EE90] font-bold">
                            $
                          </span>
                        </div>
                      </div>
                      {/* Corner dots */}
                      <div className="absolute left-1 top-1 w-1.5 h-1.5 bg-[#2E8B57] rounded-full opacity-50"></div>
                      <div className="absolute right-1 top-1 w-1.5 h-1.5 bg-[#2E8B57] rounded-full opacity-50"></div>
                      <div className="absolute left-1 bottom-1 w-1.5 h-1.5 bg-[#2E8B57] rounded-full opacity-50"></div>
                      <div className="absolute right-1 bottom-1 w-1.5 h-1.5 bg-[#2E8B57] rounded-full opacity-50"></div>
                    </div>
                  </div>
                </div>
                <p className="text-sm font-medium text-gray-700 mb-1">
                  Save or Earn Money
                </p>
                <p className="text-[11px] text-gray-500 leading-tight">
                  Borrow for less or rent out for extra cash.
                </p>
              </div>

              {/* Turn Unused Items Into Value */}
              <div className="bg-gradient-to-br from-[#E6FBF5] to-[#D0F5EB] rounded-xl p-5 py-6 text-center">
                <div className="w-20 h-20 mx-auto mb-4 bg-white rounded-full flex items-center justify-center relative">
                  {/* Sofa with price tag illustration */}
                  <div className="absolute bottom-4 left-1/2 -translate-x-1/2 scale-125">
                    {/* Sofa body */}
                    <div className="w-10 h-4 bg-[#7C9EB2] rounded-t-lg border border-[#5A7A8A]"></div>
                    {/* Sofa back */}
                    <div className="w-10 h-3 bg-[#5A7A8A] rounded-t-md -mt-3.5 mx-auto"></div>
                    {/* Sofa arms */}
                    <div className="absolute -left-1.5 bottom-0 w-2 h-3.5 bg-[#7C9EB2] rounded-l-md border border-[#5A7A8A]"></div>
                    <div className="absolute -right-1.5 bottom-0 w-2 h-3.5 bg-[#7C9EB2] rounded-r-md border border-[#5A7A8A]"></div>
                    {/* Sofa legs */}
                    <div className="absolute left-1.5 -bottom-1 w-1 h-1 bg-[#8B7355] rounded-sm"></div>
                    <div className="absolute right-1.5 -bottom-1 w-1 h-1 bg-[#8B7355] rounded-sm"></div>
                    {/* Price tag hanging from arm */}
                    <div className="absolute -right-3 -top-1">
                      <div className="w-0.5 h-2 bg-amber-600 mx-auto"></div>
                      <div className="w-5 h-6 bg-amber-100 border-2 border-amber-400 rounded-sm shadow-sm -mt-0.5">
                        <div className="absolute top-0.5 left-1/2 -translate-x-1/2 w-1 h-1 bg-amber-400 rounded-full"></div>
                        <div className="flex items-center justify-center h-full text-[10px] text-amber-700 font-bold mt-0.5">
                          $
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
                <p className="text-sm font-medium text-gray-700 mb-1">
                  Turn Items Into Value
                </p>
                <p className="text-[11px] text-gray-500 leading-tight">
                  Your idle items can help others.
                </p>
              </div>

              {/* Built on Local Trust */}
              <div className="bg-gradient-to-br from-[#E6FBF5] to-[#D0F5EB] rounded-xl p-5 py-6 text-center">
                <div className="w-20 h-20 mx-auto mb-4 bg-white rounded-full flex items-center justify-center relative">
                  {/* ID card with shield illustration */}
                  <div className="w-11 h-8 bg-[#87CEEB] rounded-md border border-[#5F9EA0] absolute">
                    <div className="absolute top-1.5 left-1.5 w-3 h-3 bg-white/60 rounded-full"></div>
                    <div className="absolute bottom-1.5 left-1.5 right-1.5 h-0.5 bg-white/40 rounded"></div>
                    <div className="absolute bottom-3 left-1.5 right-3 h-0.5 bg-white/40 rounded"></div>
                  </div>
                  <div className="absolute right-4 bottom-4">
                    <Shield className="h-5 w-5 text-[#5F9EA0] fill-[#E0F4F4]" />
                  </div>
                </div>
                <p className="text-sm font-medium text-gray-700 mb-1">
                  Local Trust
                </p>
                <p className="text-[11px] text-gray-500 leading-tight">
                  Verified profiles and fairness systems.
                </p>
              </div>

              {/* Reduce Waste Effortlessly */}
              <div className="bg-gradient-to-br from-[#E6FBF5] to-[#D0F5EB] rounded-xl p-5 py-6 text-center">
                <div className="w-20 h-20 mx-auto mb-4 bg-white rounded-full flex items-center justify-center relative">
                  {/* Earth with leaf illustration */}
                  <div className="w-10 h-10 bg-[#7DD3C0] rounded-full relative overflow-hidden">
                    {/* Land masses - green spots */}
                    <div className="absolute top-1 left-1.5 w-3 h-2.5 bg-[#4CAF7C] rounded-full"></div>
                    <div className="absolute top-3.5 right-1 w-2.5 h-3 bg-[#4CAF7C] rounded-full"></div>
                    <div className="absolute bottom-1 left-2 w-2 h-2 bg-[#4CAF7C] rounded-full"></div>
                    <div className="absolute bottom-2.5 right-2.5 w-1.5 h-1.5 bg-[#4CAF7C] rounded-full"></div>
                  </div>
                  <div className="absolute top-2 right-3">
                    <Leaf className="h-5 w-5 text-[#22C55E] fill-[#86EFAC]" />
                  </div>
                </div>
                <p className="text-sm font-medium text-gray-700 mb-1">
                  Reduce Waste
                </p>
                <p className="text-[11px] text-gray-500 leading-tight">
                  Less buying, less clutter, less impact.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* What is ShareSwap */}
        <Card className="mb-6">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <img
                src="/shareswap-logo.jpeg"
                alt="ShareSwap Logo"
                className="w-9 h-9 rounded-lg"
              />
              What is ShareSwap?
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-gray-700 text-sm mb-6">
              A community platform where neighbours share their own items
              through{" "}
              <span className="font-;789bold">
                borrowing, renting, swapping, or gifting.
              </span>
            </p>

            <Tabs defaultValue="borrow" className="w-full">
              <TabsList className="grid grid-cols-4 gap-2 h-auto bg-transparent p-0 mb-4">
                <TabsTrigger
                  value="borrow"
                  className="flex items-center gap-2 bg-[#E6FBF5] rounded-lg p-3 text-black data-[state=active]:bg-[#0DCEA1] data-[state=active]:text-white"
                >
                  <HandHeart className="h-5 w-5 flex-shrink-0" />
                  <span className="text-sm font-medium hidden md:inline">
                    Borrow & Lend
                  </span>
                </TabsTrigger>
                <TabsTrigger
                  value="rent"
                  className="flex items-center gap-2 bg-[#E6FBF5] rounded-lg p-3 text-black data-[state=active]:bg-[#0DCEA1] data-[state=active]:text-white"
                >
                  <DollarSign className="h-5 w-5 flex-shrink-0" />
                  <span className="text-sm font-medium hidden md:inline">
                    Rent
                  </span>
                </TabsTrigger>
                <TabsTrigger
                  value="swap"
                  className="flex items-center gap-2 bg-[#E6FBF5] rounded-lg p-3 text-black data-[state=active]:bg-[#0DCEA1] data-[state=active]:text-white"
                >
                  <ArrowLeftRight className="h-5 w-5 flex-shrink-0" />
                  <span className="text-sm font-medium hidden md:inline">
                    Swap
                  </span>
                </TabsTrigger>
                <TabsTrigger
                  value="gift"
                  className="flex items-center gap-2 bg-[#E6FBF5] rounded-lg p-3 text-black data-[state=active]:bg-[#0DCEA1] data-[state=active]:text-white"
                >
                  <Gift className="h-5 w-5 flex-shrink-0" />
                  <span className="text-sm font-medium hidden md:inline">
                    Gift
                  </span>
                </TabsTrigger>
              </TabsList>

              {/* Borrow & Lend Tab Content */}
              <TabsContent value="borrow" className="mt-0">
                <h3 className="font-semibold text-gray-800 mb-2">
                  How Borrowing & Lending Works
                </h3>
                <p className="text-sm text-gray-600 mb-4">
                  Use <span className="font-bold">ShareCoins</span> to borrow
                  from neighbours. The cost to borrow depends on each item's
                  ShareCoin value and the duration you borrow for.
                </p>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Borrow Flow */}
                  <div className="bg-gradient-to-br from-amber-50 to-amber-100 rounded-xl p-3">
                    <p className="text-sm font-semibold text-gray-800 mb-2 text-center">
                      Borrow
                    </p>

                    <div className="flex flex-col gap-0.5">
                      {[
                        { icon: Search, label: "Find & Request Item" },
                        {
                          icon: Lock,
                          label: holdsEnabled() ? "Deposit hold authorized" : "Deposit paid",
                        },
                        { icon: MapPin, label: "Item Pickup" },
                        {
                          icon: Coins,
                          label: "ShareCoins charged upon pickup",
                        },
                        { icon: Package, label: "Use Item With Care" },
                        { icon: CheckCircle, label: "Return Item" },
                        { icon: Wallet, label: holdsEnabled() ? "Deposit hold released" : "Deposit refunded" },
                      ].map((step, i, arr) => (
                        <div key={i} className="flex items-center gap-2">
                          <div className="flex flex-col items-center">
                            <div className="w-6 h-6 rounded-full bg-white border-2 border-[#0DCEA1] flex items-center justify-center">
                              <step.icon className="h-3 w-3 text-[#0DCEA1]" />
                            </div>
                            {i < arr.length - 1 && (
                              <div className="w-0.5 h-2 bg-[#0DCEA1]/30"></div>
                            )}
                          </div>
                          <span className="text-xs font-medium text-gray-700">
                            {step.label}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Lend Flow */}
                  <div className="bg-gradient-to-br from-[#E6FBF5] to-[#D0F5EB] rounded-xl p-3">
                    <p className="text-sm font-semibold text-gray-800 mb-2 text-center">
                      Lend
                    </p>

                    <div className="flex flex-col gap-0.5">
                      {[
                        { icon: Camera, label: "List Item" },
                        { icon: ThumbsUp, label: "Approve Request" },
                        {
                          icon: Lock,
                          label: holdsEnabled() ? "Borrower deposit hold placed" : "Borrower deposit paid",
                        },
                        { icon: MapPin, label: "Item Handoff" },
                        {
                          icon: Coins,
                          label: "ShareCoins earned at handoff",
                        },
                        { icon: RotateCcw, label: "Item Returned" },
                        { icon: Wallet, label: holdsEnabled() ? "Deposit hold released" : "Deposit refunded" },
                      ].map((step, i, arr) => (
                        <div key={i} className="flex items-center gap-2">
                          <div className="flex flex-col items-center">
                            <div className="w-6 h-6 rounded-full bg-white border-2 border-[#0DCEA1] flex items-center justify-center">
                              <step.icon className="h-3 w-3 text-[#0DCEA1]" />
                            </div>
                            {i < arr.length - 1 && (
                              <div className="w-0.5 h-2 bg-[#0DCEA1]/30"></div>
                            )}
                          </div>
                          <span className="text-xs font-medium text-gray-700">
                            {step.label}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </TabsContent>

              {/* Rent Tab Content */}
              <TabsContent value="rent" className="mt-0">
                <h3 className="font-semibold text-gray-800 mb-3">
                  How Renting Works
                </h3>
                <p className="text-gray-700 text-sm mb-4">
                  Use <span className="font-bold">real money</span> to rent
                  items. Choose renting if you want to earn cash from your
                  items.
                </p>
                <div className="grid grid-cols-3 gap-4">
                  <div>
                    <p className="text-sm font-medium text-gray-700">
                      Suggested Pricing
                    </p>
                    <p className="text-xs text-gray-500">
                      Rental rates and security deposits are suggested based on
                      item category, but owners can adjust them.
                    </p>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-700">
                      Platform Fees
                    </p>
                    <p className="text-xs text-gray-500">
                      No platform fee on rentals until June 1, 2027. After that, rentals have a 5% platform fee, taken from the owner's earnings; the renter pays the listed price. {holdsEnabled() ? "A deposit hold (a borrow of 3 days or less) has no processing fee of its own. A refundable deposit (a borrow of 4 days or more) and every rental show a processing fee before you pay." : "Every rental deposit is a refundable charge plus a processing fee, shown before you pay."}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-700">
                      Security Deposits
                    </p>
                    <p className="text-xs text-gray-500">
                      Rental deposits are charged to the renter's card and
                      refunded after the item is returned, unless the owner
                      reports a problem.
                    </p>
                  </div>
                </div>
              </TabsContent>

              {/* Swap Tab Content */}
              <TabsContent value="swap" className="mt-0">
                <h3 className="font-semibold text-gray-800 mb-3">
                  How Swapping Works
                </h3>
                <p className="text-gray-700 text-sm mb-4">
                  Trade items with neighbours — no cash, no deposits. Any item
                  can swap with any other item. Bundle multiple items on your
                  side to match value. Value differences are settled with
                  ShareCoins (max 20 ShareCoins offset).
                </p>

                <div className="bg-gradient-to-br from-[#E6FBF5] to-[#D0F5EB] rounded-xl p-4 mb-4">
                  <p className="text-[#0DCEA1] font-medium text-sm mb-3">
                    ShareCoin Values by Item Worth
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div className="bg-white rounded-lg p-2 sm:p-3 text-center border border-gray-100">
                      <div className="flex items-center justify-center gap-1 text-[#0DCEA1] font-bold text-lg">
                        <Coins className="h-4 w-4" />
                        <span>5</span>
                      </div>
                      <p className="text-xs font-medium text-gray-700 mt-0.5">
                        Budget Friendly
                      </p>
                    </div>
                    <div className="bg-white rounded-lg p-2 sm:p-3 text-center border border-gray-100">
                      <div className="flex items-center justify-center gap-1 text-[#0DCEA1] font-bold text-lg">
                        <Coins className="h-4 w-4" />
                        <span>10</span>
                      </div>
                      <p className="text-xs font-medium text-gray-700 mt-0.5">
                        Everyday Item
                      </p>
                    </div>
                    <div className="bg-white rounded-lg p-2 sm:p-3 text-center border border-gray-100">
                      <div className="flex items-center justify-center gap-1 text-[#0DCEA1] font-bold text-lg">
                        <Coins className="h-4 w-4" />
                        <span>20</span>
                      </div>
                      <p className="text-xs font-medium text-gray-700 mt-0.5">
                        Premium Item
                      </p>
                    </div>
                    <div className="bg-white rounded-lg p-2 sm:p-3 text-center border border-gray-100">
                      <div className="flex items-center justify-center gap-1 text-[#0DCEA1] font-bold text-lg">
                        <Coins className="h-4 w-4" />
                        <span>40</span>
                      </div>
                      <p className="text-xs font-medium text-gray-700 mt-0.5">
                        High Value
                      </p>
                    </div>
                  </div>
                </div>

                <div className="mt-4">
                  <p className="font-medium text-gray-800 text-sm mb-3">
                    Swap Rules
                  </p>
                  <div className="flex flex-col gap-2">
                    <div className="flex items-start gap-2">
                      <div className="w-3 h-3 rounded-full bg-green-500 mt-1 flex-shrink-0"></div>
                      <div>
                        <p className="text-sm font-medium text-gray-700">
                          Any item can swap with any item
                        </p>
                        <p className="text-xs text-gray-500">
                          No restrictions — mix and match freely.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-2">
                      <div className="w-3 h-3 rounded-full bg-green-500 mt-1 flex-shrink-0"></div>
                      <div>
                        <p className="text-sm font-medium text-gray-700">
                          Bundle multiple items
                        </p>
                        <p className="text-xs text-gray-500">
                          Offer more than one item on your side to better match
                          the other side's value.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-2">
                      <div className="w-3 h-3 rounded-full bg-yellow-400 mt-1 flex-shrink-0"></div>
                      <div>
                        <p className="text-sm font-medium text-gray-700">
                          Value difference up to 20 ShareCoins
                        </p>
                        <p className="text-xs text-gray-500">
                          The side with lower total value tops up with
                          ShareCoins to balance the swap.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-2">
                      <div className="w-3 h-3 rounded-full bg-red-400 mt-1 flex-shrink-0"></div>
                      <div>
                        <p className="text-sm font-medium text-gray-700">
                          Offset over 20 ShareCoins not allowed
                        </p>
                        <p className="text-xs text-gray-500">
                          If the gap is too large, add more items to your offer
                          to bring it within range.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </TabsContent>

              {/* Gift Tab Content */}
              <TabsContent value="gift" className="mt-0">
                <h3 className="font-semibold text-gray-800 mb-3">
                  How Gifting Works
                </h3>
                <p className="text-gray-700 text-sm mb-4">
                  Give away items you no longer need. The recipient keeps the
                  item permanently. No payments or deposits required.
                </p>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>

        {/* What are ShareCoins? */}
        <Card className="mb-6">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Coins className="h-5 w-5 text-[#0DCEA1]" />
              What are ShareCoins?
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-gray-700 text-sm">
              ShareCoins are our{" "}
              <span className="font-bold">community currency</span>. They help
              keep sharing fair and accessible for everyone. They mainly{" "}
              <span className="font-bold">reward lending</span>, but also
              encourage sharing and help build community reputation.
            </p>

            <p className="text-sm font-semibold text-gray-800">
              How ShareCoin values are assigned
            </p>
            <p className="text-gray-700 text-sm">
              Every item gets a{" "}
              <span className="font-bold">ShareCoin value</span> based on the
              original price range and the item's condition.
            </p>

            <div className="bg-gradient-to-br from-[#E6FBF5] to-[#D0F5EB] rounded-xl p-4">
              <p className="text-[#0DCEA1] font-medium text-sm mb-3">
                ShareCoin Values by Item Worth
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="bg-white rounded-lg p-2 sm:p-3 text-center border border-gray-100">
                  <div className="flex items-center justify-center gap-1 text-[#0DCEA1] font-bold text-lg">
                    <Coins className="h-4 w-4" />
                    <span>5</span>
                  </div>
                  <p className="text-xs font-medium text-gray-700 mt-0.5">
                    Budget Friendly
                  </p>
                </div>
                <div className="bg-white rounded-lg p-2 sm:p-3 text-center border border-gray-100">
                  <div className="flex items-center justify-center gap-1 text-[#0DCEA1] font-bold text-lg">
                    <Coins className="h-4 w-4" />
                    <span>10</span>
                  </div>
                  <p className="text-xs font-medium text-gray-700 mt-0.5">
                    Everyday Item
                  </p>
                </div>
                <div className="bg-white rounded-lg p-2 sm:p-3 text-center border border-gray-100">
                  <div className="flex items-center justify-center gap-1 text-[#0DCEA1] font-bold text-lg">
                    <Coins className="h-4 w-4" />
                    <span>20</span>
                  </div>
                  <p className="text-xs font-medium text-gray-700 mt-0.5">
                    Premium Item
                  </p>
                </div>
                <div className="bg-white rounded-lg p-2 sm:p-3 text-center border border-gray-100">
                  <div className="flex items-center justify-center gap-1 text-[#0DCEA1] font-bold text-lg">
                    <Coins className="h-4 w-4" />
                    <span>40</span>
                  </div>
                  <p className="text-xs font-medium text-gray-700 mt-0.5">
                    High Value
                  </p>
                </div>
              </div>
            </div>

            <div>
              <p className="font-medium text-gray-800 text-sm mb-2">
                Your item's value determines:
              </p>
              <ul className="list-disc list-inside text-sm text-gray-700 space-y-1">
                <li>How many ShareCoins it costs to borrow</li>
                <li>
                  Swap fairness — ShareCoins cover any difference in value
                  between swapped items
                </li>
                <li>Trust-deposit amount for borrowing</li>
              </ul>
            </div>
          </CardContent>
        </Card>

        {/* Spent & Earned Side by Side */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
          {/* How ShareCoins Are Spent */}
          <Card className="md:col-span-1">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base whitespace-nowrap">
                <div className="flex items-center">
                  <span className="text-orange-500 font-bold text-base mr-0.5">
                    −
                  </span>
                  <Coins className="h-4 w-4 text-orange-500" />
                </div>
                How ShareCoins Are Spent
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col gap-2">
                {/* Borrowing Items */}
                <div className="bg-gradient-to-br from-amber-50 to-amber-100 rounded-xl p-3 border border-amber-200">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-amber-200 rounded-lg flex items-center justify-center flex-shrink-0">
                      <HandHeart className="h-4 w-4 text-amber-600" />
                    </div>
                    <div>
                      <p className="text-xs font-medium text-gray-700">
                        Borrowing Items
                      </p>
                      <p className="text-[10px] text-gray-500">Pay to borrow</p>
                    </div>
                  </div>
                </div>

                {/* Swap Offset */}
                <div className="bg-gradient-to-br from-[#E6FBF5] to-[#D0F5EB] rounded-xl p-3 border border-[#0DCEA1]/20">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-[#0DCEA1]/20 rounded-lg flex items-center justify-center flex-shrink-0">
                      <ArrowLeftRight className="h-4 w-4 text-[#0DCEA1]" />
                    </div>
                    <div>
                      <p className="text-xs font-medium text-gray-700">
                        Swap Differences
                      </p>
                      <p className="text-[10px] text-gray-500">Value offset</p>
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* How ShareCoins Are Earned */}
          <Card className="md:col-span-2">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-lg">
                <div className="flex items-center">
                  <span className="text-teal-600 font-bold text-lg mr-0.5">
                    +
                  </span>
                  <Coins className="h-5 w-5 text-teal-600" />
                </div>
                How ShareCoins Are Earned
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {/* Lending */}
                <div className="bg-gradient-to-br from-amber-50 to-amber-100 rounded-xl p-3 border border-amber-200">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-amber-200 rounded-lg flex items-center justify-center flex-shrink-0">
                      <HandHeart className="h-4 w-4 text-amber-600" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-gray-700 truncate">
                        Lending Items
                      </p>
                      <p className="text-[10px] text-gray-500 truncate">
                        Earn from lending
                      </p>
                    </div>
                  </div>
                </div>

                {/* Swaps */}
                <div className="bg-gradient-to-br from-[#E6FBF5] to-[#D0F5EB] rounded-xl p-3 border border-[#0DCEA1]/20">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-[#0DCEA1]/20 rounded-lg flex items-center justify-center flex-shrink-0">
                      <ArrowLeftRight className="h-4 w-4 text-[#0DCEA1]" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-gray-700 truncate">
                        Swap Differences
                      </p>
                      <p className="text-[10px] text-gray-500 truncate">
                        Value offset
                      </p>
                    </div>
                  </div>
                </div>

                {/* First-Time Milestones */}
                <div className="bg-gradient-to-br from-green-50 to-green-100 rounded-xl p-3 border border-green-200">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-green-200 rounded-lg flex items-center justify-center flex-shrink-0">
                      <Check className="h-4 w-4 text-green-600" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-gray-700 truncate">
                        Milestones
                      </p>
                      <p className="text-[10px] text-gray-500 truncate">
                        Achieved
                      </p>
                    </div>
                  </div>
                </div>

                {/* Initial Setup */}
                <div className="bg-gradient-to-br from-pink-50 to-pink-100 rounded-xl p-3 border border-pink-200">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-pink-200 rounded-lg flex items-center justify-center flex-shrink-0">
                      <Flag className="h-4 w-4 text-pink-500" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-gray-700 truncate">
                        Initial Setup
                      </p>
                      <p className="text-[10px] text-gray-500 truncate">
                        First-time actions
                      </p>
                    </div>
                  </div>
                </div>

                {/* Badge Unlocks */}
                <div className="bg-gradient-to-br from-orange-50 to-orange-100 rounded-xl p-3 border border-orange-200">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-orange-200 rounded-lg flex items-center justify-center flex-shrink-0">
                      <Star className="h-4 w-4 text-orange-600" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-gray-700 truncate">
                        Badges
                      </p>
                      <p className="text-[10px] text-gray-500 truncate">
                        Unlocked
                      </p>
                    </div>
                  </div>
                </div>

                {/* Referrals */}
                <div className="bg-gradient-to-br from-blue-50 to-blue-100 rounded-xl p-3 border border-blue-200">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-blue-200 rounded-lg flex items-center justify-center flex-shrink-0">
                      <Users className="h-4 w-4 text-blue-600" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-gray-700 truncate">
                        Referral
                      </p>
                      <p className="text-[10px] text-gray-500 truncate">
                        Friend's verified account
                      </p>
                    </div>
                  </div>
                </div>

                {/* Level Up */}
                <div className="bg-gradient-to-br from-purple-50 to-purple-100 rounded-xl p-3 border border-purple-200">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-purple-200 rounded-lg flex items-center justify-center flex-shrink-0">
                      <TrendingUp className="h-4 w-4 text-purple-600" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-gray-700 truncate">
                        Level Up
                      </p>
                      <p className="text-[10px] text-gray-500 truncate">
                        Neighbour ranks
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Trust & Safety */}
        <Card className="mb-6">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Shield className="h-5 w-5 text-[#0DCEA1]" />
              Trust & Safety
            </CardTitle>
            <p className="text-gray-500 text-sm mt-1">
              Real people. Real accountability. Built-in protection for both
              sides of every exchange.
            </p>
          </CardHeader>
          <CardContent className="pt-1 pb-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Identity Verification */}
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full border border-gray-200 flex items-center justify-center flex-shrink-0">
                    <BadgeCheck className="h-4 w-4 text-gray-500" />
                  </div>
                  <h3 className="font-medium text-gray-800 text-sm">
                    Identity verification
                  </h3>
                </div>
                <p className="text-xs text-gray-600 leading-relaxed pl-10">
                  Members can verify their identity, and verified profiles are
                  clearly marked. This keeps interactions tied to real people
                  and not anonymous accounts.
                </p>
              </div>

              {/* Trust & Reviews */}
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full border border-gray-200 flex items-center justify-center flex-shrink-0">
                    <Star className="h-4 w-4 text-gray-500" />
                  </div>
                  <h3 className="font-medium text-gray-800 text-sm">
                    Trust scores & reviews
                  </h3>
                </div>
                <p className="text-xs text-gray-600 leading-relaxed pl-10">
                  Trust Scores show how reliable you are and rewards higher
                  trust scores with discounted deposits. Reviews from neighbours
                  help you decide who to borrow from, rent to, or swap with.
                </p>
              </div>

              {/* Security Deposits */}
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full border border-gray-200 flex items-center justify-center flex-shrink-0">
                    <ShieldCheck className="h-4 w-4 text-gray-500" />
                  </div>
                  <h3 className="font-medium text-gray-800 text-sm">
                    Security deposits & dispute resolution
                  </h3>
                </div>
                <p className="text-xs text-gray-600 leading-relaxed pl-10">
                  Deposits help protect items during borrowing and renting. If
                  something goes wrong, we provide a clear, fair process to
                  review and resolve issues.
                </p>
              </div>

              {/* Reporting & Moderation */}
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full border border-gray-200 flex items-center justify-center flex-shrink-0">
                    <Flag className="h-4 w-4 text-gray-500" />
                  </div>
                  <h3 className="font-medium text-gray-800 text-sm">
                    Reporting & accountability
                  </h3>
                </div>
                <p className="text-xs text-gray-600 leading-relaxed pl-10">
                  Report concerns anytime. Our moderation team reviews issues
                  and takes action when community rules aren’t followed.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* FAQ */}
        <Card className="mb-6">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <HelpCircle className="h-5 w-5 text-[#0DCEA1]" />
              FAQ
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <Accordion type="single" collapsible className="w-full" value={openFaq} onValueChange={setOpenFaq}>
              {/* Reporting Issues */}
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mt-2 mb-2">
                Reporting issues
              </p>
              <AccordionItem value="reporting-1">
                <AccordionTrigger className="text-sm">
                  Does an overdue return automatically settle the security deposit?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  No. An overdue return alone never settles a security deposit.
                  The owner can open a claim once the item is 24 hours overdue
                  (or, for damage, once the return is being reviewed), and
                  ShareSwap reviews it. The borrower has 48 hours to respond,
                  and no amount is settled unless the claim is reviewed and
                  approved. A claim only decides the deposit: for a rental, the
                  owner keeps their rental earnings either way.
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="reporting-2">
                <AccordionTrigger className="text-sm">
                  What does “maximum available protection” mean?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  Maximum available protection is the most that may be requested
                  for an eligible claim. It is not an automatic payout. ShareSwap
                  reviews the claim, evidence, and response, and may approve all,
                  part, or none of the requested amount. Only the reviewed,
                  approved amount—not the full security deposit—is what may be
                  settled. Any remaining amount is released or refunded.
                </AccordionContent>
              </AccordionItem>

              {/* Requests, extensions & plans */}
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mt-2 mb-2">
                Requests, extensions & plans
              </p>
              <AccordionItem value="requests-1">
                <AccordionTrigger className="text-sm">
                  What happens if I don't pay after my request is accepted?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  You have 48 hours from acceptance to pay, or the request
                  expires. We remind you 24 hours and 6 hours before it does.
                  If a request expires or the owner cancels or blocks you after
                  you paid, you get everything back, the processing fee
                  included. Refunds take 5–10 business days to appear on your
                  card.
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="requests-2">
                <AccordionTrigger className="text-sm">
                  Can I extend a borrow or a rental?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-2">
                  <p>
                    Yes. Ask the owner from the request chat for 1, 2 or 3 extra
                    days, once per request, and they accept or decline. If they
                    don't answer, the request is declined for you: at the return
                    deadline if you asked before it, or 24 hours after you asked
                    if you asked late (borrows only). Nothing is charged for a
                    declined request.
                  </p>
                  <ul className="list-disc list-inside space-y-1 text-sm">
                    <li>
                      <span className="font-medium">Borrows</span> — free, before or after
                      the due time (after it, the new date counts from now).
                    </li>
                    <li>
                      <span className="font-medium">Rentals</span> — you pay the item's daily
                      rate for the extra days plus a processing fee, only if the
                      owner accepts, and only before the return deadline. Once
                      applied, an extension charge isn't refunded.
                    </li>
                  </ul>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="requests-3">
                <AccordionTrigger className="text-sm">
                  What does "Notify me" do?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  When an item is out, tap Notify me on it. You get one alert
                  when it is available again, and then the notification is
                  used up. Tap it again if you want another one.
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="requests-4">
                <AccordionTrigger className="text-sm">
                  What are the plans?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-2">
                  <ul className="list-disc list-inside space-y-1 text-sm">
                    <li>
                      <span className="font-medium">Free</span> — 3 borrows per month, and
                      unlimited swaps, gifts and rentals. There is no platform
                      fee on rentals until June 1, 2027.
                    </li>
                    <li>
                      <span className="font-medium">Member</span> — unlimited borrows. On the
                      website you pay by card; in the iPhone and Android apps
                      it is bought through the App Store or Google Play.
                    </li>
                  </ul>
                </AccordionContent>
              </AccordionItem>

              {/* ShareCoin Questions */}
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mt-2 mb-2">
                ShareCoin Questions
              </p>
              <AccordionItem value="sc-1">
                <AccordionTrigger className="text-sm">
                  Are ShareCoin rewards fixed?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  Yes. Each action has a{" "}
                  <span className="font-semibold">set reward amount</span>.
                  Rewards are{" "}
                  <span className="font-semibold">not negotiable</span> and are
                  credited <span className="font-semibold">automatically</span>{" "}
                  upon completion.
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="sc-2">
                <AccordionTrigger className="text-sm">
                  Any limits on rewards?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  Some activities have{" "}
                  <span className="font-semibold">
                    daily or per-request limits
                  </span>{" "}
                  to keep things fair. Urgent request bonuses apply{" "}
                  <span className="font-semibold">once per request</span>.
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="sc-3">
                <AccordionTrigger className="text-sm">
                  One-time ShareCoin bonuses
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  Earn <span className="font-semibold">bonus ShareCoins</span>{" "}
                  for completing your{" "}
                  <span className="font-semibold">
                    first listing, swap, gift, rent, or borrow
                  </span>
                  . You also get a one-time bonus for{" "}
                  <span className="font-semibold">completing your profile</span>{" "}
                  with verification, photo, and bio.
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="sc-4">
                <AccordionTrigger className="text-sm">
                  Can I farm ShareCoins?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  No. We{" "}
                  <span className="font-semibold">
                    detect repeated transactions
                  </span>{" "}
                  between the same two accounts. Suspicious activity{" "}
                  <span className="font-semibold">reduces trust scores</span>{" "}
                  and ShareCoin earnings.
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="sc-5">
                <AccordionTrigger className="text-sm">
                  Do ShareCoins convert to real money?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  No. ShareCoins are{" "}
                  <span className="font-semibold">community credits</span> used
                  only within ShareSwap. They{" "}
                  <span className="font-semibold">
                    cannot be withdrawn, sold, or exchanged
                  </span>{" "}
                  for cash.
                </AccordionContent>
              </AccordionItem>

              {/* Value & Pricing Questions */}
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mt-6 mb-2">
                Value & Pricing
              </p>
              <AccordionItem value="tier-1">
                <AccordionTrigger className="text-sm">
                  Who assigns the item ShareCoin value?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  <p className="mb-2">
                    The system assigns it automatically based on:
                  </p>
                  <ul className="list-disc list-inside space-y-1 text-sm">
                    <li>Photos</li>
                    <li>Brand</li>
                    <li>Category</li>
                    <li>Condition</li>
                    <li>Original price</li>
                  </ul>
                  <p className="mt-2 text-sm italic">
                    You don't have to calculate anything.
                  </p>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="tier-2">
                <AccordionTrigger className="text-sm">
                  Can I change the item ShareCoin value?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  No. That's <span className="font-semibold">locked</span> to
                  keep the system{" "}
                  <span className="font-semibold">fair for everyone</span>.
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="tier-3">
                <AccordionTrigger className="text-sm">
                  Why do I need photos?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  <p className="mb-2">Photos help AI:</p>
                  <ul className="list-disc list-inside space-y-1 text-sm">
                    <li>Verify the item</li>
                    <li>Estimate value</li>
                    <li>Assign the right ShareCoin value</li>
                    <li>Calculate fair rates</li>
                  </ul>
                  <p className="mt-2 text-sm italic">
                    At least one photo is required. Clear photos = accurate
                    pricing.
                  </p>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="tier-4">
                <AccordionTrigger className="text-sm">
                  Can I edit rental prices?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-2">
                  <p>
                    Yes! Rental prices{" "}
                    <span className="font-semibold">fully customizable</span> by
                    the owner.
                  </p>
                  <ul className="list-disc list-inside space-y-1 text-sm">
                    <li>The starting price comes from the item's value, which AI sets for borrowing and renting</li>
                    <li>You can adjust the weekly rental rate to any amount</li>
                  </ul>
                  <p className="text-sm italic text-gray-500">
                    Set prices that work for you and your community.
                  </p>
                </AccordionContent>
              </AccordionItem>

              {/* Deposits & Protection Questions */}
              <p
                id="deposits-coverage"
                className="text-xs font-semibold text-gray-500 uppercase tracking-wide mt-6 mb-2 scroll-mt-24"
              >
                Deposits & Protection
              </p>
              <AccordionItem value="deposit-1">
                <AccordionTrigger className="text-sm">
                  What is a trust deposit for borrowing?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  {holdsEnabled() ? (
                    <>
                  <p>
                    A <span className="font-semibold">trust deposit</span> is a{" "}
                    <span className="font-semibold">hold on your card</span>{" "}
                    placed when you borrow an item. It's there to protect the
                    lender. It's a hold, not a charge — your card
                    may show the amount as pending or temporarily unavailable.
                  </p>
                  <p>
                    The hold covers your scheduled return date plus two extra days (one for return processing, one for the owner to open a claim). After the item is returned
                    normally, the hold is released. If a claim is opened, the
                    deposit may be charged while the claim is reviewed, and
                    refunded if you're not responsible.
                  </p>
                  <p className="text-sm" data-testid="text-faq-hold-timing">
                    For a borrow of 3 days or less, you pay the deposit hold
                    from 12:00 AM (Vancouver time) on the day before the borrow
                    starts, not earlier, and the owner's Pickup PIN is not
                    shown until the hold is placed. The owner can open a claim
                    until 24 hours before the hold expires; after that the hold
                    is released and the owner is no longer covered by it.
                  </p>
                  <p className="text-sm italic text-gray-500">
                    <span className="font-medium">
                      Your deposit is not a fee
                    </span>{" "}
                    — it's not charged unless a claim is opened.
                  </p>
                <p className="text-sm mt-2" data-testid="text-faq-five-day-rule-borrow">
                    Borrows of 3 days or less use a deposit hold, not a charge. Borrows of 4 days or more, and every rental, use a refundable charge, taken in the same payment as the rental and its processing fee for a rental, and refunded after a safe return unless a claim is opened. You see which one applies, with the amounts, before you pay.
                  </p>
                    </>
                  ) : (
                    <>
                      <p>
                        A <span className="font-semibold">trust deposit</span> is a{" "}
                        <span className="font-semibold">refundable charge</span>{" "}
                        taken when you borrow an item in the app. It's there to
                        protect the lender. You also pay a{" "}
                        <span className="font-semibold">processing fee</span>.
                        It is kept if you cancel, and refunded if the owner
                        cancels or blocks you, or the request expires.
                      </p>
                      <p data-testid="text-faq-charge-refund">
                        After the item is returned normally, the deposit is
                        refunded to your card (it can take 5–10 business days to
                        show). If a claim is opened, the deposit may be used for
                        the claim while it is reviewed, and refunded if you're
                        not responsible.
                      </p>
                      <p className="text-sm" data-testid="text-faq-charge-timing">
                        You can pay as soon as the request is accepted. Pay
                        within 48 hours of acceptance, or the request expires.
                        We remind you 24 hours and 6 hours before it does. The
                        owner's Pickup PIN is not shown until you have paid.
                      </p>
                      <p className="text-sm" data-testid="text-faq-fee-rules">
                        In-app deposits are a refundable charge plus a
                        processing fee. Deposits handled in person (borrows
                        only) have no processing fee, but ShareSwap is not
                        responsible for them and no platform protection applies.
                      </p>
                    </>
                  )}
                  </AccordionContent>
              </AccordionItem>
              <AccordionItem value="deposit-2">
                <AccordionTrigger className="text-sm">
                  How are trust deposits calculated?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  <ul className="list-disc list-inside space-y-1 text-sm">
                    <li>Your trust score lowers the deposit</li>
                    <li>Higher trust = smaller deposit</li>
                    <li>Each Tier has a base deposit percentage</li>
                    <li>Trust score discount is applied on top</li>
                    <li>Minimum deposit is $5 for both borrows and rentals</li>
                  </ul>
                  <p className="mt-2 text-sm italic">
                    This keeps borrowing safe without punishing good users.
                  </p>

                  <div className="mt-4 pt-4 border-t border-gray-200">
                    <p className="font-medium text-gray-800 mb-3">
                      Trust Deposit Exchange Options
                    </p>
                    <p className="mb-3">
                      You can exchange trust deposits in two ways:
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="bg-[#E6FBF5] rounded-lg p-3">
                        <p className="font-medium text-[#0BB88C] mb-2">
                          In-App (Recommended)
                        </p>
                        <ul className="text-sm space-y-1">
                          <li>• Secure payment handling</li>
                          <li>• Automatic deposit tracking</li>
                          <li>• Small service fee applies</li>
                        </ul>
                      </div>
                      <div className="bg-gray-100 rounded-lg p-3">
                        <p className="font-medium text-gray-700 mb-2">
                          In Person (borrows only, no fee)
                        </p>
                        <ul className="text-sm space-y-1">
                          <li>• Exchange items and deposits directly</li>
                          <li>• No platform fee and no processing fee</li>
                          <li>• You handle the handoff yourselves</li>
                        </ul>
                      </div>
                    </div>
                    <p className="text-sm text-gray-500 mt-3">
                      In-app deposits are protected by ShareSwap. In-person
                      deposits are between you and the other person.
                    </p>
                  </div>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="deposit-3">
                <AccordionTrigger className="text-sm">
                  What is the security deposit for renting?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-2">
                  <p>
                    A security deposit is a{" "}
                    <span className="font-semibold">
                      refundable charge
                    </span>{" "}
                    taken in the same payment as your rental, to protect the
                    owner. When the item is returned normally, it is refunded
                    in full (the processing fee is not part of it).
                  </p>
                  <p className="text-sm">
                    The starting deposit comes from the item's replacement value
                    (never more than the item is worth), but the final amount is
                    up to you. The minimum deposit is $5, the same as for
                    borrows, even if the item is worth less.
                  </p>
                  {holdsEnabled() ? (
                    <>
                  <p className="text-sm italic text-gray-500">
                    A rental's deposit is always a refundable charge, whatever
                    the length. Only a borrow of 3 days or less uses a hold:
                    your card may show the amount as pending, and it is not
                    charged unless a claim is opened.
                  </p>
                  <p className="text-sm" data-testid="text-faq-five-day-rule-rental">
                    Borrows of 3 days or less use a deposit hold, not a charge. Borrows of 4 days or more, and every rental, use a refundable charge, taken in the same payment as the rental and its processing fee for a rental, and refunded after a safe return unless a claim is opened. You see which one applies, with the amounts, before you pay.
                  </p>
                    </>
                  ) : (
                    <p className="text-sm italic text-gray-500" data-testid="text-faq-fee-rules-rental">
                      Every rental deposit is a refundable charge plus a
                      processing fee, paid in the app.
                    </p>
                  )}
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="deposit-2b">
                <AccordionTrigger className="text-sm text-left">
                  Deposits don't increase for longer durations
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  <p>
                    Deposits protect against loss or damage — risks that exist
                    regardless of how long an item is borrowed or rented. For
                    that reason, deposits are based on the item's value, not the
                    borrow duration.
                  </p>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="deposit-fee" id="processing-fee" className="scroll-mt-24" data-testid="faq-processing-fee">
                <AccordionTrigger className="text-sm">
                  What is the processing fee?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  {holdsEnabled() ? (
                    <>
                    <p>The processing fee covers card processing and payment handling.</p>
                    <p>
                      {holdsEnabled()
                        ? "It applies to every rental, and to borrows of 4 days or more, where the deposit is charged to your card and refunded after the return. Borrows of 3 days or less use a hold, so they have no processing fee."
                        : "It applies to every in-app deposit (every borrow and every rental): the deposit is charged to your card and refunded after the return, and the processing fee is not refunded. Deposits handled in person have no processing fee."}
                    </p>
                    <p>It is based on the total charged, and you always see the exact amount before you pay.</p>
                    <p>
                      If you cancel, the processing fee isn't refunded. If you cancel a rental before the handoff, the rental fee and the deposit are
                      refunded and the processing fee is kept. If the owner cancels, everything is refunded, the processing fee included. After a normal
                      return your deposit is still refunded in full; the fee is not part of it.
                    </p>
                    </>
                  ) : (
                    <div data-testid="text-faq-fee-answer" className="space-y-3">
                      <p>It covers card processing for in-app deposits and rentals. You see the exact amount before you pay.</p>
                      <ul className="list-disc pl-5 space-y-1">
                        <li><strong>In-app deposits:</strong> your deposit is charged, then refunded in full after a normal return. The processing fee is not part of that refund.</li>
                        <li><strong>In-person deposits (borrows only):</strong> no processing fee.</li>
                        <li><strong>If you cancel:</strong> your deposit is refunded, but the fee is kept. A rental cancelled before the handoff gets the rental fee and the deposit back.</li>
                        <li><strong>If the owner cancels or blocks you, or the request expires:</strong> you get everything back, the fee included (for a rental, the rental fee too).</li>
                        <li><strong>Refunds</strong> take 5–10 business days to appear on your card.</li>
                      </ul>
                    </div>
                  )}
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="deposit-4">
                <AccordionTrigger className="text-sm">
                  Borrowing vs. Renting
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  <div className="space-y-3">
                    <div className="bg-white rounded-lg p-3">
                      <p className="font-medium text-gray-800 text-sm mb-2">
                        Borrowing{" "}
                        <span className="text-sm italic text-gray-500">
                          (ShareCoins)
                        </span>
                      </p>
                      <ul className="list-disc list-inside space-y-1 text-sm">
                        <li>Community-based</li>
                        <li>Pay in ShareCoins</li>
                        <li>Lower cash trust-based deposit</li>
                        <li>Good for helping neighbours</li>
                        <li>No cash earnings</li>
                      </ul>
                    </div>
                    <div className="bg-white rounded-lg p-3">
                      <p className="font-medium text-gray-800 text-sm mb-2">
                        Renting{" "}
                        <span className="text-sm italic text-gray-500">
                          (Cash)
                        </span>
                      </p>
                      <ul className="list-disc list-inside space-y-1 text-sm">
                        <li>Peer-to-peer income</li>
                        <li>Pay in cash</li>
                        <li>Security deposit</li>
                        <li>Ideal for side hustle vibes</li>
                      </ul>
                    </div>
                  </div>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="deposit-5">
                <AccordionTrigger className="text-sm">
                  What is replacement coverage?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  <p>
                    Replacement coverage is the{" "}
                    <span className="font-semibold">maximum amount</span> that
                    may be charged{" "}
                    <span className="font-semibold">
                      only if an item is not returned
                    </span>
                    .
                  </p>
                  <ul className="space-y-2 text-sm">
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>It's shown clearly before you send a request</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>You must acknowledge it before borrowing</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>If the item is returned, you're not charged</span>
                    </li>
                  </ul>
                  <p className="font-medium text-gray-700">
                    No surprises. Ever.
                  </p>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="deposit-5b">
                <AccordionTrigger className="text-sm text-left">
                  What is "Maximum charge if not returned" on my listing?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  <p>
                    When you list an item to borrow or rent, the form shows{" "}
                    <span className="font-semibold">
                      Maximum charge if not returned
                    </span>
                    . It's the most a borrower or renter could ever be charged
                    if the item is never returned. It's a ceiling, not a price
                    — nobody pays it unless the item isn't returned and a claim
                    is approved.
                  </p>
                  <p className="font-medium text-gray-700">How it's set</p>
                  <ul className="list-disc pl-5 space-y-1 text-sm">
                    <li>
                      It's the item's replacement value: what it would cost to
                      buy this item today, in its condition (not what it cost
                      new). When you list for borrowing or renting, the AI
                      identifies the brand and model and estimates it. If the AI
                      is unsure, we use the middle of the price range you chose,
                      adjusted for condition, and you can add brand, model,
                      details or clearer photos to improve the estimate. The AI
                      is used for borrowing and renting only, never for swaps or
                      gifts
                    </li>
                    <li>
                      Borrowers and renters see the same number before they send
                      a request, and must acknowledge it first
                    </li>
                    <li>
                      The value can't be changed by you or by anyone else. If you
                      don't want to accept it, turn off borrowing and renting;
                      you can still list the item for swap or gift
                    </li>
                    <li>
                      Items valued over $2,000 can't be borrowed or rented yet.
                      They can still be swapped or given away
                    </li>
                  </ul>
                  <p className="font-medium text-gray-700">
                    What it means if an item isn't returned
                  </p>
                  <p>
                    The deposit is applied first. Only if an approved claim is
                    above the deposit is the rest charged to the borrower's
                    saved card, and the total never goes above this amount. If
                    the item comes back, no one is charged.
                  </p>
                  {/* TODO(counsel review): recovery-limit wording below */}
                  <p className="text-sm" data-testid="faq-recovery-limit">
                    Recovery is limited to the approved loss, up to the maximum
                    charge shown at listing. ShareSwap doesn't cover losses
                    beyond what's recovered from the borrower.
                  </p>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="deposit-6">
                <AccordionTrigger className="text-sm text-left">
                  What happens when the item is returned?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  <ul className="space-y-2">
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        The lender confirms the item is returned safely
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>{holdsEnabled() ? "Your deposit hold is released — you were not charged" : "Your deposit is refunded to your card"}</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        <span className="font-semibold">
                          No extra charges. No hidden fees.
                        </span>
                      </span>
                    </li>
                  </ul>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="deposit-7">
                <AccordionTrigger className="text-sm">
                  What if the item isn't returned?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  <p>If an item isn't returned:</p>
                  <ul className="list-disc list-inside space-y-1 text-sm">
                    <li>
                      If a claim is opened, the deposit is charged to your card
                      while the claim is reviewed
                    </li>
                    <li>
                      If the claim is approved, the deposit is applied first and
                      any unused part is refunded
                    </li>
                    <li>
                      Only if the approved amount is above your deposit, the
                      rest is charged to the saved card you used, after the
                      claim is approved
                    </li>
                    <li>
                      The{" "}
                      <span className="font-semibold">
                        total charge will never exceed
                      </span>{" "}
                      the maximum you acknowledged (the listed replacement
                      value). It is a ceiling, not the amount charged by default
                    </li>
                  </ul>
                  <p className="text-sm text-gray-500">
                    This ensures owners are protected without overcharging
                    borrowers or renters.
                  </p>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="deposit-8">
                <AccordionTrigger className="text-sm">
                  What if someone damages my item?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  <p>
                    Accidents happen. Here's how ShareSwap handles damage
                    fairly:
                  </p>
                  <ul className="space-y-2 text-sm">
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        {holdsEnabled()
                          ? "A deposit hold is placed during each borrowing or renting transaction"
                          : "A refundable deposit is charged during each borrowing or renting transaction"}
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        Normal wear is expected and isn't considered damage
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        If the owner opens a claim, the deposit is charged to
                        your card while the claim is reviewed
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>Both parties share details and photos</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>Support reviews the case if needed</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        If damage is confirmed, some or all of the charged
                        deposit may be kept to cover repair or replacement
                        costs
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        If you're not responsible, the applicable amount is
                        refunded to your card
                      </span>
                    </li>
                  </ul>
                  <p className="font-medium text-gray-700">
                    You're never charged more than the item's replacement value.
                  </p>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="deposit-10">
                <AccordionTrigger className="text-sm">
                  Why this system works
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  <ul className="space-y-2">
                    <li className="flex items-start gap-2">
                      <Shield className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        <span className="font-semibold">Protects lenders</span>
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Star className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        <span className="font-semibold">
                          Rewards trustworthy borrowers
                        </span>
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Heart className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        Keeps sharing{" "}
                        <span className="font-semibold">
                          fair, simple, and low-stress
                        </span>
                      </span>
                    </li>
                  </ul>
                  <p className="mt-3 text-sm font-medium text-gray-700">
                    No insurance drama. No fine print games.
                  </p>
                </AccordionContent>
              </AccordionItem>

              {/* Trust Score Questions */}
              <p
                id="trust-score"
                className="text-xs font-semibold text-gray-500 uppercase tracking-wide mt-6 mb-2 scroll-mt-24"
              >
                Trust Score
              </p>
              <AccordionItem value="trust-1">
                <AccordionTrigger className="text-sm">
                  How do I build my trust score?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  <p>
                    Your trust score reflects how reliable you are as a
                    community member. Here's how to build it, from biggest
                    impact to smallest:
                  </p>
                  <ul className="space-y-2 text-sm">
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        <span className="font-semibold">
                          Borrowing & Returning Safely
                        </span>{" "}
                        — The #1 way to build trust. Returning items on time and
                        in great condition has the highest positive impact (+25 to +40).
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        <span className="font-semibold">Lending Items</span> —
                        Successfully lending your items to others and completing
                        transactions smoothly builds significant trust (+20).
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        <span className="font-semibold">Completing Swaps</span>{" "}
                        — Fair exchanges with other members strengthen your
                        reputation (+10 each).
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        <span className="font-semibold">Positive Reviews</span>{" "}
                        — When other members leave you positive feedback
                        (reliable, on time, item as described), your score
                        improves.
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        <span className="font-semibold">
                          Good Communication
                        </span>{" "}
                        — Responding promptly during transactions shows you're
                        dependable.
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckCircle className="h-4 w-4 text-[#0DCEA1] mt-0.5 flex-shrink-0" />
                      <span>
                        <span className="font-semibold">Rentals & Gifting</span>{" "}
                        — Completing a rental without issues (+20) and gifting
                        items to neighbours also contribute positively.
                      </span>
                    </li>
                  </ul>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="trust-2">
                <AccordionTrigger className="text-sm">
                  What can lower my trust score?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  <p>Serious issues that impact trust include:</p>
                  <ul className="space-y-2 text-sm">
                    <li className="flex items-start gap-2">
                      <Flag className="h-4 w-4 text-red-400 mt-0.5 flex-shrink-0" />
                      <span>Not returning a borrowed item</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Flag className="h-4 w-4 text-red-400 mt-0.5 flex-shrink-0" />
                      <span>Confirmed damage to an item</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Flag className="h-4 w-4 text-amber-400 mt-0.5 flex-shrink-0" />
                      <span>
                        Returning items late without giving advance notice
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Flag className="h-4 w-4 text-amber-400 mt-0.5 flex-shrink-0" />
                      <span>
                        An owner cancelling a borrow or rental after the other
                        person has paid (−5)
                      </span>
                    </li>
                  </ul>
                  <p className="text-sm italic text-gray-500 mt-2">
                    Minor issues like slow replies or missed pickups don't
                    affect your score.
                  </p>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="trust-3">
                <AccordionTrigger className="text-sm">
                  What is the grace pass?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-2">
                  <p>
                    First-time issues may receive a{" "}
                    <span className="font-semibold">warning</span> instead of
                    affecting your score. We look back 30 days to check for
                    prior issues.
                  </p>
                  <p className="text-sm italic text-gray-500">
                    Everyone makes mistakes. We believe in second chances.
                  </p>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="trust-4">
                <AccordionTrigger className="text-sm">
                  What if I'll be late returning an item?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-2">
                  <p>
                    If you know you'll be late returning an item,
                    <span className="font-semibold">
                      {" "}
                      notify the lender before the due date
                    </span>
                    . This helps avoid any score impact.
                  </p>
                  <p className="text-sm italic text-gray-500">
                    Communication matters. Late with notice is very different
                    from late without warning.
                  </p>
                </AccordionContent>
              </AccordionItem>

              {/* Privacy & Account Questions */}
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mt-6 mb-2">
                Privacy & Account
              </p>
              <AccordionItem value="privacy-1">
                <AccordionTrigger className="text-sm">
                  Is my address shown to other users?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  No. Only approximate neighbourhood is shown.
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="privacy-2">
                <AccordionTrigger className="text-sm">
                  Can I list items I want to borrow?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600">
                  Yes — use the Wishlist to request items you need.
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="privacy-earnings">
                <AccordionTrigger className="text-sm text-left">
                  How do I get my rental earnings paid out?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  <p>
                    When someone rents your item, the payment is held securely
                    until the rental is completed.
                  </p>
                  <div className="space-y-2">
                    <p className="font-medium text-gray-700">How it works:</p>
                    <ul className="list-disc list-inside space-y-1 text-sm">
                      <li>
                        Renter pays the rental fee upfront; the security deposit is a refundable charge, taken in the same payment as the rental
                      </li>
                      <li>
                        The rental payment is held until your earnings are released; the refundable deposit is refunded after a normal return
                      </li>
                      <li>
                        Your earnings are available after handoff, once 3 days have passed since payment. Until then they show as Pending with the date they become available
                      </li>
                      <li>
                        Earnings appear in your balance (Settings → My Balance)
                      </li>
                    </ul>
                  </div>
                  <div className="space-y-2">
                    <p className="font-medium text-gray-700">To cash out:</p>
                    <ul className="list-disc list-inside space-y-1 text-sm">
                      <li>Go to Settings → My Balance</li>
                      <li>Connect your bank account through Stripe, the first time you cash out</li>
                      <li>Tap "Cash Out" when you have $10 or more available (Pending earnings can't be cashed out yet)</li>
                      <li>
                        Payouts usually take 2–3 business days after you cash
                        out; your first payout may take longer
                      </li>
                    </ul>
                  </div>
                  <p className="text-sm italic text-gray-500">
                    There is no platform fee on rentals until June 1, 2027. After that, your earnings are the rental price less the 5% platform fee.
                    A claim only decides the deposit: you keep your rental earnings either way.
                  </p>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="privacy-3">
                <AccordionTrigger className="text-sm">
                  Item Exchange Options
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-2">
                  <p>{COURIER_AVAILABLE ? "You have two options:" : "Items are exchanged in person:"}</p>
                  <ul className="list-disc list-inside space-y-1 text-sm">
                    <li>
                      <span className="font-medium">Pick up yourself</span> —
                      Meet at a public location you both agree on (free)
                    </li>
                    {COURIER_AVAILABLE && (
                      <li>
                        <span className="font-medium">Uber Direct</span> — A
                        courier picks up the item and delivers it to you (small
                        fee applies)
                      </li>
                    )}
                  </ul>
                  {COURIER_AVAILABLE && (
                    <p className="text-sm italic text-gray-500">
                      Choose whatever feels most comfortable for you.
                    </p>
                  )}
                </AccordionContent>
              </AccordionItem>
              {/* Courier delivery is not available yet: this answer comes back with it (COURIER_AVAILABLE in lib/courier.ts). */}
              {COURIER_AVAILABLE && (
              <AccordionItem value="privacy-4">
                <AccordionTrigger className="text-sm">
                  Who is responsible during delivery?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  <p>
                    Responsibility depends on your delivery method and who books
                    the courier:
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="bg-white rounded-lg p-3">
                      <p className="font-medium text-[#0BB88C] mb-2 flex items-center gap-2">
                        <MapPin className="h-4 w-4" />
                        Exchange Item In Person
                      </p>
                      <ul className="text-sm space-y-1">
                        <li>• Responsibility transfers at handoff</li>
                        <li>• Both parties confirm in-person</li>
                        <li>• {holdsEnabled() ? "Deposit hold authorized immediately" : "Deposit charged immediately"}</li>
                      </ul>
                    </div>
                    <div className="bg-white rounded-lg p-3">
                      <p className="font-medium text-blue-700 mb-2 flex items-center gap-2">
                        <Truck className="h-4 w-4" />
                        Uber Direct Courier
                      </p>
                      <ul className="text-sm space-y-1">
                        <li>
                          • Any loss or damage during transit is the
                          responsibility of the courier service
                        </li>
                        <li>• Sender handles courier issues</li>
                        <li>
                          • {holdsEnabled() ? "Deposit hold authorized after delivery confirmation" : "Deposit charged after delivery confirmation"}
                        </li>
                        <li>
                          • ShareSwap does not cover courier-related loss or
                          damage
                        </li>
                      </ul>
                    </div>
                  </div>
                  <div className="bg-white border border-amber-200 rounded-md p-3 text-sm">
                    <p className="font-medium text-amber-800 mb-1">
                      What happens if the courier loses or damages the item?
                    </p>
                    <p className="text-amber-700">
                      The party who booked the courier handles the claim with
                      the delivery service. The trust-deposit is{" "}
                      <strong>not</strong> charged for courier issues — only for
                      issues after successful delivery.
                    </p>
                  </div>
                </AccordionContent>
              </AccordionItem>
              )}
              <AccordionItem value="privacy-5">
                <AccordionTrigger className="text-sm">
                  Can I deactivate my account?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  <p>
                    Yes. Go to <strong>Profile → Settings</strong> and select
                    "Deactivate Account".
                  </p>
                  <div className="bg-gray-50 rounded-lg p-3 space-y-2">
                    <p className="font-medium text-gray-800">
                      When you deactivate:
                    </p>
                    <ul className="text-sm space-y-1">
                      <li>• Your profile is hidden from discovery</li>
                      <li>• All your listings are archived</li>
                      <li>• You can't send or receive new requests</li>
                      <li>• Your trust score and reputation are frozen</li>
                    </ul>
                  </div>
                  <p className="text-sm text-gray-500">
                    Want to come back? Simply log in again with your credentials
                    and you can instantly reactivate your account.
                  </p>
                  <div className="bg-blue-50 rounded-lg p-3">
                    <p className="text-sm text-blue-800">
                      <strong>Your data is preserved:</strong> Transaction
                      history, messages, and reviews are retained for trust,
                      safety, and legal compliance.
                    </p>
                  </div>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="privacy-6">
                <AccordionTrigger className="text-sm">
                  Can I permanently delete my account?
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  <p>
                    You can request permanent deletion, but it isn't instant.
                    ShareSwap keeps a short cooling-off period to ensure safety
                    and unresolved issues.
                  </p>
                  <div className="bg-gray-50 rounded-lg p-3 space-y-2">
                    <p className="font-medium text-gray-800">
                      Here's how it works:
                    </p>
                    <ul className="text-sm space-y-1">
                      <li>
                        • You must have no active transactions, disputes, or
                        pending balances
                      </li>
                      <li>
                        • Your account is first deactivated (hidden and
                        inactive)
                      </li>
                      <li>
                        • After the cooling-off period, your account data is
                        permanently deleted
                      </li>
                      <li>• This action cannot be undone</li>
                    </ul>
                  </div>
                  <div className="bg-amber-50 rounded-lg p-3">
                    <p className="text-sm text-amber-800">
                      <strong>Note:</strong> Some data may be retained for legal
                      compliance.
                    </p>
                  </div>
                  <p className="text-sm text-gray-500">
                    <strong>Why the delay?</strong> To protect users and ensure
                    deposits, disputes, and safety checks are fully resolved
                    before anything disappears. If you change your mind during
                    the cooling-off period, you can reactivate your account
                    instantly.
                  </p>
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </CardContent>
        </Card>

        {/* What's Coming Next */}
        <Card className="border-0 shadow-sm">
          <CardHeader className="bg-gradient-to-r from-teal-50 to-teal-100 rounded-t-lg">
            <CardTitle className="text-lg text-teal-700 flex items-center gap-2">
              🚀 What's Coming Next
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <Accordion type="single" collapsible className="w-full">
              <AccordionItem value="coming-1">
                <AccordionTrigger className="text-sm">
                  Optional Item Care Services
                </AccordionTrigger>
                <AccordionContent className="text-gray-600 space-y-3">
                  <p>
                    We're exploring optional item care services for select
                    categories in the future.
                  </p>
                  <p>
                    This would allow users to choose professional cleaning for
                    certain items before pickup or delivery. Participation would
                    always be optional and clearly labeled.
                  </p>
                  <p>
                    For now, item condition and cleanliness are managed directly
                    between neighbours, supported by trust scores, reviews, and
                    clear communication.
                  </p>
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
