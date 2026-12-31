import {
  ArrowLeftRight, BadgeCheck, Compass, ChevronRight, Camera, Check, CheckCircle, ChevronDown, ChevronUp, Coins, DollarSign, Flag, Gift,
  HandHeart, HelpCircle, Heart, Leaf, Lock, MapPin, Package, RotateCcw, Search, Shield, ShieldCheck, Sparkles, Star, ThumbsUp,
  TrendingUp, Truck, Users, Wallet,
} from "lucide-react-native";
import React, { useEffect, useRef, useState } from "react";
import { Alert, findNodeHandle, Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { REPLAY_LABEL } from "@workspace/onboarding-content";
import { useOnboarding } from "@/context/OnboardingContext";
import { useColors } from "@/hooks/useColors";
import { COURIER_AVAILABLE } from "@/lib/courier";
import { holdsEnabled } from "@/lib/holdsFlag";

// Deposit holds are off for launch (lib/holdsFlag.ts): the hold wording below shows only when they are on.
const H = holdsEnabled();

/** Same lucide icons the web Help page uses. */
const ICONS = {
  "arrow-left-right": ArrowLeftRight, "badge-check": BadgeCheck, camera: Camera, check: Check, "check-circle": CheckCircle,
  coins: Coins, "dollar-sign": DollarSign, flag: Flag, gift: Gift, "hand-heart": HandHeart,
  "help-circle": HelpCircle, heart: Heart, lock: Lock, "map-pin": MapPin, package: Package, "rotate-ccw": RotateCcw,
  search: Search, shield: Shield, "shield-check": ShieldCheck, sparkles: Sparkles, star: Star, "thumbs-up": ThumbsUp,
  "trending-up": TrendingUp, truck: Truck, users: Users, wallet: Wallet,
};
type IconName = keyof typeof ICONS;

function Icon({ name, size, color, style }: { name: IconName; size: number; color: string; style?: object }) {
  const Cmp = ICONS[name];
  return <Cmp size={size} color={color} style={style} />;
}

/** Content mirrors artifacts/shareswap/src/pages/faq-page.tsx — keep the two in sync. */
type Block =
  | { t: "p"; text: string }
  | { t: "i"; text: string }
  | { t: "h"; text: string }
  | { t: "bullets"; items: string[] }
  | { t: "checks"; items: string[] }
  | { t: "icons"; items: { icon: IconName; text: string }[] }
  | { t: "flags"; items: { text: string; red?: boolean }[] }
  | { t: "box"; title?: string; icon?: IconName; iconColor?: string; items?: string[]; text?: string; tone: "gray" | "mint" | "amber" | "blue" };

type Faq = { q: string; blocks: Block[] };

const TEAL = "#0DCEA1";

type WhyArt = "money" | "sofa" | "id" | "earth";
const WHY: { art: WhyArt; title: string; body: string }[] = [
  { art: "money", title: "Save or Earn Money", body: "Borrow for less or rent out for extra cash." },
  { art: "sofa", title: "Turn Items Into Value", body: "Your idle items can help others." },
  { art: "id", title: "Local Trust", body: "Verified profiles and fairness systems." },
  { art: "earth", title: "Reduce Waste", body: "Less buying, less clutter, less impact." },
];

const abs = { position: "absolute" as const };

function WhyArtwork({ art }: { art: WhyArt }) {
  if (art === "money") {
    const dot = (pos: object) => <View style={[abs, art_s.billDot, pos]} />;
    return (
      <View style={[abs, { left: 18, top: 25, width: 44, height: 30, transform: [{ scale: 1.25 }] }]}>
        <View style={[abs, { left: -2, top: 4, width: 44, height: 24, borderRadius: 6, backgroundColor: "#2E8B57", transform: [{ rotate: "-8deg" }] }]} />
        <View style={{ width: 44, height: 24, borderRadius: 6, backgroundColor: "#3CB371", transform: [{ rotate: "5deg" }], alignItems: "center", justifyContent: "center" }}>
          <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: "#2E8B57", alignItems: "center", justifyContent: "center" }}>
            <Text style={{ fontSize: 10, color: "#90EE90", fontFamily: "Inter_700Bold" }}>$</Text>
          </View>
          {dot({ left: 4, top: 4 })}
          {dot({ right: 4, top: 4 })}
          {dot({ left: 4, bottom: 4 })}
          {dot({ right: 4, bottom: 4 })}
        </View>
      </View>
    );
  }
  if (art === "sofa") {
    return (
      <View style={[abs, { left: 20, top: 30, width: 40, height: 24, transform: [{ scale: 1.25 }] }]}>
        <View style={[abs, { top: 8, left: 0, width: 40, height: 16, backgroundColor: "#7C9EB2", borderTopLeftRadius: 8, borderTopRightRadius: 8, borderWidth: 1, borderColor: "#5A7A8A" }]} />
        <View style={[abs, { top: 0, left: 0, width: 40, height: 12, backgroundColor: "#5A7A8A", borderTopLeftRadius: 6, borderTopRightRadius: 6 }]} />
        <View style={[abs, { left: -6, top: 10, width: 8, height: 14, backgroundColor: "#7C9EB2", borderTopLeftRadius: 6, borderBottomLeftRadius: 6, borderWidth: 1, borderColor: "#5A7A8A" }]} />
        <View style={[abs, { right: -6, top: 10, width: 8, height: 14, backgroundColor: "#7C9EB2", borderTopRightRadius: 6, borderBottomRightRadius: 6, borderWidth: 1, borderColor: "#5A7A8A" }]} />
        <View style={[abs, { left: 6, top: 24, width: 4, height: 4, backgroundColor: "#8B7355", borderRadius: 1 }]} />
        <View style={[abs, { right: 6, top: 24, width: 4, height: 4, backgroundColor: "#8B7355", borderRadius: 1 }]} />
        <View style={[abs, { right: -12, top: -4, alignItems: "center" }]}>
          <View style={{ width: 2, height: 8, backgroundColor: "#D97706" }} />
          <View style={{ width: 20, height: 24, backgroundColor: "#FEF3C7", borderWidth: 2, borderColor: "#FBBF24", borderRadius: 3, alignItems: "center", justifyContent: "flex-end", paddingBottom: 2 }}>
            <View style={[abs, { top: 2, width: 4, height: 4, borderRadius: 2, backgroundColor: "#FBBF24" }]} />
            <Text style={{ fontSize: 10, color: "#B45309", fontFamily: "Inter_700Bold" }}>$</Text>
          </View>
        </View>
      </View>
    );
  }
  if (art === "id") {
    return (
      <>
        <View style={[abs, { left: 18, top: 24, width: 44, height: 32, borderRadius: 6, backgroundColor: "#87CEEB", borderWidth: 1, borderColor: "#5F9EA0" }]}>
          <View style={[abs, { left: 6, top: 6, width: 12, height: 12, borderRadius: 6, backgroundColor: "rgba(255,255,255,0.6)" }]} />
          <View style={[abs, { left: 6, right: 12, bottom: 12, height: 2, borderRadius: 1, backgroundColor: "rgba(255,255,255,0.4)" }]} />
          <View style={[abs, { left: 6, right: 6, bottom: 6, height: 2, borderRadius: 1, backgroundColor: "rgba(255,255,255,0.4)" }]} />
        </View>
        <View style={[abs, { right: 16, bottom: 16, width: 20, height: 20 }]}>
          <Shield size={20} color="#5F9EA0" fill="#E0F4F4" />
        </View>
      </>
    );
  }
  return (
    <>
      <View style={[abs, { left: 20, top: 20, width: 40, height: 40, borderRadius: 20, backgroundColor: "#7DD3C0", overflow: "hidden" }]}>
        <View style={[abs, { top: 4, left: 6, width: 12, height: 10, borderRadius: 6, backgroundColor: "#4CAF7C" }]} />
        <View style={[abs, { top: 14, right: 4, width: 10, height: 12, borderRadius: 6, backgroundColor: "#4CAF7C" }]} />
        <View style={[abs, { bottom: 4, left: 8, width: 8, height: 8, borderRadius: 4, backgroundColor: "#4CAF7C" }]} />
        <View style={[abs, { bottom: 10, right: 10, width: 6, height: 6, borderRadius: 3, backgroundColor: "#4CAF7C" }]} />
      </View>
      <View style={[abs, { top: 8, right: 12 }]}>
        <Leaf size={20} color="#22C55E" fill="#86EFAC" />
      </View>
    </>
  );
}

const art_s = StyleSheet.create({
  billDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "#2E8B57", opacity: 0.5 },
});

type Flow = { title: string; steps: { icon: IconName; label: string }[] };
const BORROW_FLOW: Flow = {
  title: "Borrow",
  steps: [
    { icon: "search", label: "Find & Request Item" },
    { icon: "lock", label: H ? "Deposit hold authorized" : "Deposit paid" },
    { icon: "map-pin", label: "Item Pickup" },
    { icon: "coins", label: "ShareCoins charged upon pickup" },
    { icon: "package", label: "Use Item With Care" },
    { icon: "check-circle", label: "Return Item" },
    { icon: "wallet", label: H ? "Deposit hold released" : "Deposit refunded" },
  ],
};
const LEND_FLOW: Flow = {
  title: "Lend",
  steps: [
    { icon: "camera", label: "List Item" },
    { icon: "thumbs-up", label: "Approve Request" },
    { icon: "lock", label: H ? "Borrower deposit hold placed" : "Borrower deposit paid" },
    { icon: "map-pin", label: "Item Handoff" },
    { icon: "coins", label: "ShareCoins earned at handoff" },
    { icon: "rotate-ccw", label: "Item Returned" },
    { icon: "wallet", label: H ? "Deposit hold released" : "Deposit refunded" },
  ],
};

const TIERS = [
  { v: 5, label: "Budget Friendly" },
  { v: 10, label: "Everyday Item" },
  { v: 20, label: "Premium Item" },
  { v: 40, label: "High Value" },
];

const SPENT: { icon: IconName; title: string; sub: string }[] = [
  { icon: "hand-heart", title: "Borrowing Items", sub: "Pay to borrow" },
  { icon: "arrow-left-right", title: "Swap Differences", sub: "Value offset" },
];
const EARNED: { icon: IconName; title: string; sub: string }[] = [
  { icon: "hand-heart", title: "Lending Items", sub: "Earn from lending" },
  { icon: "arrow-left-right", title: "Swap Differences", sub: "Value offset" },
  { icon: "check", title: "Milestones", sub: "Achieved" },
  { icon: "flag", title: "Initial Setup", sub: "First-time actions" },
  { icon: "star", title: "Badges", sub: "Unlocked" },
  { icon: "users", title: "Referral", sub: "Friend's first use" },
  { icon: "trending-up", title: "Level Up", sub: "Neighbour ranks" },
];

const EARNED_COLORS = ["#D97706", TEAL, "#16A34A", "#EC4899", "#EA580C", "#2563EB", "#9333EA"];

const TRUST: { icon: IconName; title: string; body: string }[] = [
  { icon: "badge-check", title: "Identity verification", body: "Members can verify their identity, and verified profiles are clearly marked. This keeps interactions tied to real people and not anonymous accounts." },
  { icon: "star", title: "Trust scores & reviews", body: "Trust Scores show how reliable you are and rewards higher trust scores with discounted deposits. Reviews from neighbours help you decide who to borrow from, rent to, or swap with." },
  { icon: "shield-check", title: "Security deposits & dispute resolution", body: "Deposits help protect items during borrowing and renting. If something goes wrong, we provide a clear, fair process to review and resolve issues." },
  { icon: "flag", title: "Reporting & accountability", body: "Report concerns anytime. Our moderation team reviews issues and takes action when community rules aren’t followed." },
];

/** The deposit answer that the confirm sheets' "Learn more" opens (help?open=deposits). */
const DEPOSIT_FAQ_QUESTION = "What is a trust deposit for borrowing?";
/** The processing fee answer that the charge case's "Learn more" opens (help?open=fee). */
const FEE_FAQ_QUESTION = "What is the processing fee?";

// Courier delivery is not available yet: the courier wording stays here and comes back with it (COURIER_AVAILABLE in lib/courier.ts).
const EXCHANGE_WITH_COURIER: Block[] = [
        { t: "p", text: "You have two options:" },
        { t: "bullets", items: ["Pick up yourself — Meet at a public location you both agree on (free)", "Uber Direct — A courier picks up the item and delivers it to you (small fee applies)"] },
        { t: "i", text: "Choose whatever feels most comfortable for you." },
      ];
const EXCHANGE_IN_PERSON_ONLY: Block[] = [
        { t: "p", text: "Items are exchanged in person:" },
        { t: "bullets", items: ["Pick up yourself — Meet at a public location you both agree on (free)"] },
];
const COURIER_RESPONSIBILITY_FAQ: Faq = { q: "Who is responsible during delivery?", blocks: [
        { t: "p", text: "Responsibility depends on your delivery method and who books the courier:" },
        { t: "box", tone: "mint", icon: "map-pin", iconColor: "#0BB88C", title: "Exchange Item In Person", items: ["Responsibility transfers at handoff", "Both parties confirm in-person", H ? "Deposit hold authorized immediately" : "Deposit charged immediately"] },
        { t: "box", tone: "blue", icon: "truck", iconColor: "#1D4ED8", title: "Uber Direct Courier", items: ["Any loss or damage during transit is the responsibility of the courier service", "Sender handles courier issues", H ? "Deposit hold authorized after delivery confirmation" : "Deposit charged after delivery confirmation", "ShareSwap does not cover courier-related loss or damage"] },
        { t: "box", tone: "amber", title: "What happens if the courier loses or damages the item?", text: "The party who booked the courier handles the claim with the delivery service. The trust-deposit is not charged for courier issues — only for issues after successful delivery." },
      ] };

const FAQS: { section: string; items: Faq[] }[] = [
  {
    section: "Reporting issues",
    items: [
      { q: "Does an overdue return automatically settle the security deposit?", blocks: [{ t: "p", text: "No. An overdue return alone never settles a security deposit. The owner can open a claim once the item is 24 hours overdue (or, for damage, once the return is being reviewed), and ShareSwap reviews it. The borrower has 48 hours to respond, and no amount is settled unless the claim is reviewed and approved. A claim only decides the deposit: for a rental, the owner keeps their rental earnings either way." }] },
      { q: "What does “maximum available protection” mean?", blocks: [{ t: "p", text: "Maximum available protection is the most that may be requested for an eligible claim. It is not an automatic payout. ShareSwap reviews the claim, evidence, and response, and may approve all, part, or none of the requested amount. Only the reviewed, approved amount—not the full security deposit—is what may be settled. Any remaining amount is released or refunded." }] },
    ],
  },
  {
    section: "Requests, extensions & plans",
    items: [
      { q: "What happens if I don't pay after my request is accepted?", blocks: [{ t: "p", text: "You have 48 hours from acceptance to pay, or the request expires. We remind you 24 hours and 6 hours before it does. If a request expires or the owner cancels or blocks you after you paid, you get everything back, the processing fee included. Refunds take 5–10 business days to appear on your card." }] },
      { q: "Can I extend a borrow or a rental?", blocks: [
        { t: "p", text: "Yes. Ask the owner from the request chat for 1, 2 or 3 extra days, once per request, and they accept or decline. If they don't answer, the request is declined for you: at the return deadline if you asked before it, or 24 hours after you asked if you asked late (borrows only). Nothing is charged for a declined request." },
        { t: "bullets", items: ["Borrows — free, before or after the due time (after it, the new date counts from now).", "Rentals — you pay the item's daily rate for the extra days plus a processing fee, only if the owner accepts, and only before the return deadline. Once applied, an extension charge isn't refunded."] },
      ] },
      { q: "What does \"Notify me\" do?", blocks: [{ t: "p", text: "When an item is out, tap Notify me on it. You get one alert when it is available again, and then the notification is used up. Tap it again if you want another one." }] },
      { q: "What are the plans?", blocks: [{ t: "bullets", items: ["Free — 3 borrows per month, and unlimited swaps, gifts and rentals. There is no platform fee on rentals until June 1, 2027.", "Member — unlimited borrows. In the iPhone and Android apps it is bought through the App Store or Google Play; on the website you pay by card."] }] },
    ],
  },
  {
    section: "ShareCoin Questions",
    items: [
      { q: "Are ShareCoin rewards fixed?", blocks: [{ t: "p", text: "Yes. Each action has a set reward amount. Rewards are not negotiable and are credited automatically upon completion." }] },
      { q: "Any limits on rewards?", blocks: [{ t: "p", text: "Some activities have daily or per-request limits to keep things fair. Urgent request bonuses apply once per request." }] },
      { q: "One-time ShareCoin bonuses", blocks: [{ t: "p", text: "Earn bonus ShareCoins for completing your first listing, swap, gift, rent, or borrow. You also get a one-time bonus for completing your profile with verification, photo, and bio." }] },
      { q: "Can I farm ShareCoins?", blocks: [{ t: "p", text: "No. We detect repeated transactions between the same two accounts. Suspicious activity reduces trust scores and ShareCoin earnings." }] },
      { q: "Do ShareCoins convert to real money?", blocks: [{ t: "p", text: "No. ShareCoins are community credits used only within ShareSwap. They cannot be withdrawn, sold, or exchanged for cash." }] },
    ],
  },
  {
    section: "Value & Pricing",
    items: [
      { q: "Who assigns the item ShareCoin value?", blocks: [{ t: "p", text: "You set your own price and the system works out the ShareCoin value from it:" }, { t: "bullets", items: ["The original price range you choose (Under $50, $50–$199, $200–$499 or $500+)", "The item's condition (Fair and Well Loved drop one level)"] }, { t: "i", text: "You can pick any range. The AI doesn't set ShareCoin values." }] },
      { q: "Can I change the item ShareCoin value?", blocks: [{ t: "p", text: "Not directly. It follows the price range and condition you choose, which keeps the system consistent for everyone." }] },
      { q: "Why do I need photos?", blocks: [{ t: "p", text: "Photos help AI:" }, { t: "bullets", items: ["Fill in your listing with ShareScan", "Estimate the replacement value for borrowing and renting"] }, { t: "i", text: "At least one photo is required. Clear photos = a more accurate maximum charge." }] },
      { q: "Can I edit rental prices?", blocks: [{ t: "p", text: "Yes! Rental prices fully customizable by the owner." }, { t: "bullets", items: ["The starting price is based on the item's replacement value (borrow and rent only)", "You can adjust the weekly rental rate to any amount"] }, { t: "i", text: "Set prices that work for you and your community." }] },
    ],
  },
  {
    section: "Deposits & Protection",
    items: [
      { q: "What is a trust deposit for borrowing?", blocks: [
        ...(H ? ([
        { t: "p", text: "A trust deposit is a hold on your card placed when you borrow an item. It's there to protect the lender. It's a hold, not a charge — your card may show the amount as pending or temporarily unavailable." },
        { t: "p", text: "The hold covers your scheduled return date plus two extra days (one for return processing, one for the owner to open a claim). After the item is returned normally, the hold is released. If a claim is opened, the deposit may be charged while the claim is reviewed, and refunded if you're not responsible." },
        { t: "p", text: "For a borrow of 3 days or less, you pay the deposit hold from 12:00 AM (Vancouver time) on the day before the borrow starts, not earlier, and the owner's Pickup PIN is not shown until the hold is placed. The owner can open a claim until 24 hours before the hold expires; after that the hold is released and the owner is no longer covered by it." },
        { t: "i", text: "Your deposit is not a fee — it's not charged unless a claim is opened." },
        { t: "p", text: "Borrows of 3 days or less use a deposit hold, not a charge. Borrows of 4 days or more, and every rental, use a refundable charge, taken in the same payment as the rental and its processing fee for a rental, and refunded after a safe return unless a claim is opened. You see which one applies, with the amounts, before you pay." },
        ] as Block[]) : ([
          { t: "p", text: "A trust deposit is a refundable charge, taken when you borrow an item in the app. It's there to protect the lender. You also pay a processing fee. It is kept if you cancel, and refunded if the owner cancels or blocks you, or the request expires." },
          { t: "p", text: "After the item is returned normally, the deposit is refunded to your card (it can take 5–10 business days to show). If a claim is opened, the deposit may be used for the claim while it is reviewed, and refunded if you're not responsible." },
          { t: "p", text: "You can pay as soon as the request is accepted. Pay within 48 hours of acceptance, or the request expires. We remind you 24 hours and 6 hours before it does. The owner's Pickup PIN is not shown until you have paid." },
          { t: "p", text: "In-app deposits are a refundable charge plus a processing fee. Deposits handled in person (borrows only) have no processing fee, but ShareSwap is not responsible for them and no platform protection applies." },
        ] as Block[])),
      ] },
      { q: "How are trust deposits calculated?", blocks: [
        { t: "bullets", items: ["Your trust score lowers the deposit", "Higher trust = smaller deposit", "Each deposit band (set by the item's replacement value) has a base deposit percentage", "Trust score discount is applied on top", "Minimum deposit is $5 for both borrows and rentals"] },
        { t: "i", text: "This keeps borrowing safe without punishing good users." },
        { t: "h", text: "Trust Deposit Exchange Options" },
        { t: "p", text: "You can exchange trust deposits in two ways:" },
        { t: "box", tone: "mint", title: "In-App (Recommended)", items: ["Secure payment handling", "Automatic deposit tracking", "Small service fee applies"] },
        { t: "box", tone: "gray", title: "In Person (borrows only, no fee)", items: ["Exchange items and deposits directly", "No platform fee and no processing fee", "You handle the handoff yourselves"] },
        { t: "i", text: "In-app deposits are protected by ShareSwap. In-person deposits are between you and the other person." },
      ] },
      { q: "What is the security deposit for renting?", blocks: [
        { t: "p", text: "A security deposit is a refundable charge, taken in the same payment as your rental, to protect the owner. When the item is returned normally, it is refunded in full (the processing fee is not part of it)." },
        { t: "p", text: "We suggest a deposit based on the item's replacement value, but the final amount is up to you. It can never be more than the item is worth. The minimum deposit is $5, the same as for borrows, even if the item is worth less." },
        ...(H ? ([
        { t: "i", text: "A rental's deposit is always a refundable charge, whatever the length. Only a borrow of 3 days or less uses a hold: your card may show the amount as pending, and it is not charged unless a claim is opened." },
        { t: "p", text: "Borrows of 3 days or less use a deposit hold, not a charge. Borrows of 4 days or more, and every rental, use a refundable charge, taken in the same payment as the rental and its processing fee for a rental, and refunded after a safe return unless a claim is opened. You see which one applies, with the amounts, before you pay." },
        ] as Block[]) : ([
          { t: "i", text: "Every rental deposit is a refundable charge plus a processing fee, paid in the app." },
        ] as Block[])),
      ] },
      { q: "Deposits don't increase for longer durations", blocks: [{ t: "p", text: "Deposits protect against loss or damage — risks that exist regardless of how long an item is borrowed or rented. For that reason, deposits are based on the item's value, not the borrow duration." }] },
      { q: FEE_FAQ_QUESTION, blocks: [
        ...(H ? ([
          { t: "p", text: "The processing fee covers card processing and payment handling." },
          { t: "p", text: H ? "It applies to every rental, and to borrows of 4 days or more, where the deposit is charged to your card and refunded after the return. Borrows of 3 days or less use a hold, so they have no processing fee." : "It applies to every in-app deposit (every borrow and every rental): the deposit is charged to your card and refunded after the return, and the processing fee is not refunded. Deposits handled in person have no processing fee." },
          { t: "p", text: "It is based on the total charged, and you always see the exact amount before you pay." },
          { t: "p", text: "If you cancel, the processing fee isn't refunded. If you cancel a rental before the handoff, the rental fee and the deposit are refunded and the processing fee is kept. If the owner cancels, everything is refunded, the processing fee included. After a normal return your deposit is still refunded in full; the fee is not part of it." },
        ] as Block[]) : ([
          { t: "p", text: "It covers card processing for in-app deposits and rentals. You see the exact amount before you pay." },
          { t: "bullets", items: [
            "In-app deposits: your deposit is charged, then refunded in full after a normal return. The processing fee is not part of that refund.",
            "In-person deposits (borrows only): no processing fee.",
            "If you cancel: your deposit is refunded, but the fee is kept. A rental cancelled before the handoff gets the rental fee and the deposit back.",
            "If the owner cancels or blocks you, or the request expires: you get everything back, the fee included (for a rental, the rental fee too).",
        "Refunds take 5–10 business days to appear on your card.",
          ] },
        ] as Block[])),
      ] },
      { q: "Borrowing vs. Renting", blocks: [
        { t: "box", tone: "gray", title: "Borrowing (ShareCoins)", items: ["Community-based", "Pay in ShareCoins", "Lower cash trust-based deposit", "Good for helping neighbours", "No cash earnings"] },
        { t: "box", tone: "gray", title: "Renting (Cash)", items: ["Peer-to-peer income", "Pay in cash", "Security deposit", "Ideal for side hustle vibes"] },
      ] },
      { q: "What is replacement coverage?", blocks: [
        { t: "p", text: "Replacement coverage is the maximum amount that may be charged only if an item is not returned." },
        { t: "checks", items: ["It's shown clearly before you send a request", "You must acknowledge it before borrowing", "If the item is returned, you're not charged"] },
        { t: "h", text: "No surprises. Ever." },
      ] },
      { q: "What is \"Maximum charge if not returned\" on my listing?", blocks: [
        { t: "p", text: "When you list an item to borrow or rent, the form shows Maximum charge if not returned. It's the most a borrower or renter could ever be charged if the item is never returned. It's a ceiling, not a price — nobody pays it unless the item isn't returned and a claim is approved." },
        { t: "h", text: "How it's set" },
        { t: "bullets", items: ["It's the item's replacement value: what it would cost to buy this item today, in its condition (not what it cost new). When you choose borrow or rent, the AI identifies the brand and model and estimates it. It's used for borrowing and renting only", "If the AI isn't sure enough, we use the middle of the price range you chose, adjusted for condition, and the listing says it's a low-confidence estimate. Adding a brand, model, details or clearer photos re-estimates it automatically", "You can't change it. You can accept it, or turn off borrowing and renting and still list the item for swap or gift", "Borrowers and renters see the same number before they send a request, and must acknowledge it first", "Items valued over $2,000 can't be borrowed or rented yet. They can still be swapped or given away"] },
        { t: "h", text: "What it means if an item isn't returned" },
        { t: "p", text: "The deposit is applied first. Only if an approved claim is above the deposit is the rest charged to the borrower's saved card, and the total never goes above this amount. If the item comes back, no one is charged." },
        // TODO(counsel review): the sentence below is draft wording and needs counsel's approval before launch.
        { t: "p", text: "Recovery is limited to the approved loss, up to the maximum charge shown at listing. ShareSwap doesn't cover losses beyond what's recovered from the borrower." },
      ] },
      { q: "What happens when the item is returned?", blocks: [{ t: "checks", items: ["The lender confirms the item is returned safely", H ? "Your deposit hold is released — you were not charged" : "Your deposit is refunded to your card", "No extra charges. No hidden fees."] }] },
      { q: "What if the item isn't returned?", blocks: [
        { t: "p", text: "If an item isn't returned:" },
        { t: "bullets", items: ["If a claim is opened, the deposit is charged to your card while the claim is reviewed", "If the claim is approved, the deposit is applied first and any unused part is refunded", "Only if the approved amount is above your deposit, the rest is charged to the saved card you used, after the claim is approved", "The total charge will never exceed the maximum you acknowledged (the listed replacement value). It is a ceiling, not the amount charged by default"] },
        { t: "i", text: "This ensures owners are protected without overcharging borrowers or renters." },
      ] },
      { q: "What if someone damages my item?", blocks: [
        { t: "p", text: "Accidents happen. Here's how ShareSwap handles damage fairly:" },
        { t: "checks", items: [H ? "A deposit hold is placed during each borrowing or renting transaction" : "A refundable deposit is charged during each borrowing or renting transaction", "Normal wear is expected and isn't considered damage", "If the owner opens a claim, the deposit is charged to your card while the claim is reviewed", "Both parties share details and photos", "Support reviews the case if needed", "If damage is confirmed, some or all of the charged deposit may be kept to cover repair or replacement costs", "If you're not responsible, the applicable amount is refunded to your card"] },
        { t: "h", text: "You're never charged more than the item's replacement value." },
      ] },
      { q: "Why this system works", blocks: [{ t: "icons", items: [{ icon: "shield", text: "Protects lenders" }, { icon: "star", text: "Rewards trustworthy borrowers" }, { icon: "heart", text: "Keeps sharing fair, simple, and low-stress" }] }, { t: "h", text: "No insurance drama. No fine print games." }] },
    ],
  },
  {
    section: "Trust Score",
    items: [
      { q: "How do I build my trust score?", blocks: [
        { t: "p", text: "Your trust score reflects how reliable you are as a community member. Here's how to build it, from biggest impact to smallest:" },
        { t: "checks", items: [
          "Borrowing & Returning Safely — The #1 way to build trust. Returning items on time and in great condition has the highest positive impact (+25 to +40).",
          "Lending Items — Successfully lending your items to others and completing transactions smoothly builds significant trust (+20).",
          "Completing Swaps — Fair exchanges with other members strengthen your reputation (+10 each).",
          "Positive Reviews — When other members leave you positive feedback (reliable, on time, item as described), your score improves.",
          "Good Communication — Responding promptly during transactions shows you're dependable.",
          "Rentals & Gifting — Completing a rental without issues (+20) and gifting items to neighbours also contribute positively.",
        ] },
      ] },
      { q: "What can lower my trust score?", blocks: [
        { t: "p", text: "Serious issues that impact trust include:" },
        { t: "flags", items: [{ text: "Not returning a borrowed item", red: true }, { text: "Confirmed damage to an item", red: true }, { text: "Returning items late without giving advance notice" }, { text: "An owner cancelling a borrow or rental after the other person has paid (−5)" }] },
        { t: "i", text: "Minor issues like slow replies or missed pickups don't affect your score." },
      ] },
      { q: "What is the grace pass?", blocks: [{ t: "p", text: "First-time issues may receive a warning instead of affecting your score. We look back 30 days to check for prior issues." }, { t: "i", text: "Everyone makes mistakes. We believe in second chances." }] },
      { q: "What if I'll be late returning an item?", blocks: [{ t: "p", text: "If you know you'll be late returning an item, notify the lender before the due date. This helps avoid any score impact." }, { t: "i", text: "Communication matters. Late with notice is very different from late without warning." }] },
    ],
  },
  {
    section: "Privacy & Account",
    items: [
      { q: "Is my address shown to other users?", blocks: [{ t: "p", text: "No. Only approximate neighbourhood is shown." }] },
      { q: "Can I list items I want to borrow?", blocks: [{ t: "p", text: "Yes — use the Wishlist to request items you need." }] },
      { q: "How do I get my rental earnings paid out?", blocks: [
        { t: "p", text: "When someone rents your item, the payment is held securely until the rental is completed." },
        { t: "h", text: "How it works:" },
        { t: "bullets", items: ["Renter pays the rental fee upfront; the security deposit is a refundable charge, taken in the same payment as the rental", "The rental payment is held until your earnings are released; the refundable deposit is refunded after a normal return", "Your earnings are available after handoff, once 3 days have passed since payment. Until then they show as Pending with the date they become available", "Earnings appear in your balance (Settings → My Balance)"] },
        { t: "h", text: "To cash out:" },
        { t: "bullets", items: ["Go to Settings → My Balance", "Connect your bank account through Stripe, the first time you cash out", "Tap \"Cash Out\" when you have $10 or more available (Pending earnings can't be cashed out yet)", "Payouts usually take 2–3 business days after you cash out; your first payout may take longer"] },
        { t: "i", text: "There is no platform fee on rentals until June 1, 2027. After that, your earnings are the rental price less the 5% platform fee. A claim only decides the deposit: you keep your rental earnings either way." },
      ] },
      { q: "Item Exchange Options", blocks: COURIER_AVAILABLE ? EXCHANGE_WITH_COURIER : EXCHANGE_IN_PERSON_ONLY },
      ...(COURIER_AVAILABLE ? [COURIER_RESPONSIBILITY_FAQ] : []),
      { q: "Can I deactivate my account?", blocks: [
        { t: "p", text: "Yes. Go to Profile → Settings and select \"Deactivate Account\"." },
        { t: "box", tone: "gray", title: "When you deactivate:", items: ["Your profile is hidden from discovery", "All your listings are archived", "You can't send or receive new requests", "Your trust score and reputation are frozen"] },
        { t: "p", text: "Want to come back? Simply log in again with your credentials and you can instantly reactivate your account." },
        { t: "box", tone: "blue", text: "Your data is preserved: Transaction history, messages, and reviews are retained for trust, safety, and legal compliance." },
      ] },
      { q: "Can I permanently delete my account?", blocks: [
        { t: "p", text: "You can request permanent deletion, but it isn't instant. ShareSwap keeps a short cooling-off period to ensure safety and unresolved issues." },
        { t: "box", tone: "gray", title: "Here's how it works:", items: ["You must have no active transactions, disputes, or pending balances", "Your account is first deactivated (hidden and inactive)", "After the cooling-off period, your account data is permanently deleted", "This action cannot be undone"] },
        { t: "box", tone: "amber", text: "Note: Some data may be retained for legal compliance." },
        { t: "p", text: "Why the delay? To protect users and ensure deposits, disputes, and safety checks are fully resolved before anything disappears. If you change your mind during the cooling-off period, you can reactivate your account instantly." },
      ] },
    ],
  },
];

const COMING_NEXT: Faq[] = [
  { q: "Optional Item Care Services", blocks: [
    { t: "p", text: "We're exploring optional item care services for select categories in the future." },
    { t: "p", text: "This would allow users to choose professional cleaning for certain items before pickup or delivery. Participation would always be optional and clearly labeled." },
    { t: "p", text: "For now, item condition and cleanliness are managed directly between neighbours, supported by trust scores, reviews, and clear communication." },
  ] },
];

type ModeTab = "borrow" | "rent" | "swap" | "gift";
const MODE_TABS: { key: ModeTab; icon: IconName; label: string }[] = [
  { key: "borrow", icon: "hand-heart", label: "Borrow & Lend" },
  { key: "rent", icon: "dollar-sign", label: "Rent" },
  { key: "swap", icon: "arrow-left-right", label: "Swap" },
  { key: "gift", icon: "gift", label: "Gift" },
];

const TONES = {
  gray: { bg: "#F3F4F6", fg: "#374151" },
  mint: { bg: "#E6FBF5", fg: "#0BB88C" },
  amber: { bg: "#FFFBEB", fg: "#92400E" },
  blue: { bg: "#EFF6FF", fg: "#1E40AF" },
};

function BlockView({ b }: { b: Block }) {
  const colors = useColors();
  switch (b.t) {
    case "p":
      return <Text style={[styles.faqA, { color: colors.mutedForeground }]}>{b.text}</Text>;
    case "i":
      return <Text style={[styles.faqA, { color: colors.mutedForeground, fontStyle: "italic" }]}>{b.text}</Text>;
    case "h":
      return <Text style={[styles.faqA, { color: colors.foreground, fontFamily: "Inter_600SemiBold" }]}>{b.text}</Text>;
    case "bullets":
      return (
        <View style={styles.list}>
          {b.items.map((it) => (
            <Text key={it} style={[styles.faqA, { color: colors.mutedForeground }]}>{"•  "}{it}</Text>
          ))}
        </View>
      );
    case "checks":
      return (
        <View style={styles.list}>
          {b.items.map((it) => (
            <View key={it} style={styles.iconRow}>
              <CheckCircle size={16} color={TEAL} style={{ marginTop: 2 }} />
              <Text style={[styles.faqA, { color: colors.mutedForeground, flex: 1 }]}>{it}</Text>
            </View>
          ))}
        </View>
      );
    case "icons":
      return (
        <View style={styles.list}>
          {b.items.map((it) => (
            <View key={it.text} style={styles.iconRow}>
              <Icon name={it.icon} size={16} color={TEAL} style={{ marginTop: 2 }} />
              <Text style={[styles.faqA, { color: colors.mutedForeground, flex: 1 }]}>{it.text}</Text>
            </View>
          ))}
        </View>
      );
    case "flags":
      return (
        <View style={styles.list}>
          {b.items.map((it) => (
            <View key={it.text} style={styles.iconRow}>
              <Flag size={16} color={it.red ? "#F87171" : "#FBBF24"} style={{ marginTop: 2 }} />
              <Text style={[styles.faqA, { color: colors.mutedForeground, flex: 1 }]}>{it.text}</Text>
            </View>
          ))}
        </View>
      );
    case "box": {
      const tone = TONES[b.tone];
      return (
        <View style={[styles.box, { backgroundColor: tone.bg }]}>
          {b.title ? (
            <View style={styles.iconRow}>
              {b.icon ? <Icon name={b.icon} size={16} color={b.iconColor ?? tone.fg} /> : null}
              <Text style={[styles.boxTitle, { color: b.iconColor ?? tone.fg, flex: 1 }]}>{b.title}</Text>
            </View>
          ) : null}
          {b.text ? <Text style={[styles.faqA, { color: tone.fg }]}>{b.text}</Text> : null}
          {b.items?.map((it) => (
            <Text key={it} style={[styles.faqA, { color: "#4B5563" }]}>{"•  "}{it}</Text>
          ))}
        </View>
      );
    }
  }
}

/** `focus`: open this answer and scroll it into view (the confirm sheets' "Learn more" link lands on the deposit answer). */
function FaqItem({ q, blocks, focus, scrollRef }: Faq & { focus?: boolean; scrollRef?: React.RefObject<ScrollView | null> }) {
  const colors = useColors();
  const [open, setOpen] = useState(!!focus);
  const box = useRef<View>(null);
  const scrollToMe = () => {
    const node = scrollRef?.current ? findNodeHandle(scrollRef.current) : null;
    if (!focus || !node) return;
    box.current?.measureLayout(node, (_x, y) => scrollRef?.current?.scrollTo({ y: Math.max(0, y - 12), animated: true }), () => {});
  };
  // The page above is still laying out when this item first reports its position, so one scroll lands short (at the top).
  // Scroll again once the rest has settled.
  useEffect(() => {
    if (!focus) return;
    const timers = [150, 500, 1200].map((ms) => setTimeout(scrollToMe, ms));
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);
  return (
    <View ref={box} onLayout={scrollToMe} style={[styles.faqItem, { borderColor: colors.border }]}>
      <Pressable style={styles.faqHeader} onPress={() => setOpen((o) => !o)} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <Text style={[styles.faqQ, { color: colors.foreground }]}>{q}</Text>
        {open ? <ChevronUp size={18} color={colors.mutedForeground} /> : <ChevronDown size={18} color={colors.mutedForeground} />}
      </Pressable>
      {open ? <View style={styles.faqBody}>{blocks.map((b, i) => <BlockView key={i} b={b} />)}</View> : null}
    </View>
  );
}

function FlowCard({ flow, tint }: { flow: Flow; tint: string }) {
  const colors = useColors();
  return (
    <View style={[styles.flow, { backgroundColor: tint }]}>
      <Text style={[styles.flowTitle, { color: "#1F2937" }]}>{flow.title}</Text>
      {flow.steps.map((s, i) => (
        <View key={s.label}>
          <View style={styles.iconRow}>
            <View style={[styles.stepIcon, { borderColor: TEAL }]}>
              <Icon name={s.icon} size={12} color={TEAL} />
            </View>
            <Text style={[styles.stepText, { color: colors.foreground === "#fff" ? "#fff" : "#374151" }]}>{s.label}</Text>
          </View>
          {i < flow.steps.length - 1 ? <View style={styles.stepLine} /> : null}
        </View>
      ))}
    </View>
  );
}

function Card({ children, title, icon, logo, titleGap, prefix, prefixColor, iconColor, style }: { children: React.ReactNode; title?: string; icon?: IconName; logo?: boolean; titleGap?: number; prefix?: string; prefixColor?: string; iconColor?: string; style?: object }) {
  const colors = useColors();
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, style]}>
      {title ? (
        <View style={[styles.cardTitleRow, titleGap !== undefined && { marginBottom: titleGap }]}>
          {logo ? <Image source={require("@/assets/images/shareswap-logo.jpeg")} style={styles.titleLogo} /> : null}
          {prefix ? <Text style={{ color: prefixColor, fontFamily: "Inter_700Bold", fontSize: 18, marginRight: -4 }}>{prefix}</Text> : null}
          {icon ? <Icon name={icon} size={20} color={iconColor ?? TEAL} /> : null}
          <Text style={[styles.cardTitle, { color: colors.foreground }]}>{title}</Text>
        </View>
      ) : null}
      {children}
    </View>
  );
}

function TierGrid() {
  const colors = useColors();
  return (
    <View style={styles.tiers}>
      {TIERS.map((t) => (
        <View key={t.label} style={styles.tier}>
          <Text style={[styles.tierValue, { color: TEAL }]}>{t.v}</Text>
          <Text style={[styles.tierLabel, { color: "#374151" }]}>{t.label}</Text>
        </View>
      ))}
    </View>
  );
}

export default function HelpScreen() {
  const colors = useColors();
  const router = useRouter();
  const { replay } = useOnboarding();
  const { open } = useLocalSearchParams<{ open?: string }>();
  const scrollRef = useRef<ScrollView>(null);
  const [tab, setTab] = useState<ModeTab>("borrow");

  // Goes to the Home tab first and only then clears the account's "seen the tour" mark. The tour is a native modal: turning it on
  // while this screen is still being popped off makes iOS drop it, so nothing would show.
  async function takeTheTour() {
    router.navigate("/(tabs)" as never);
    await new Promise((resolve) => setTimeout(resolve, 600));
    try {
      await replay();
    } catch {
      Alert.alert("Couldn't start the tour", "Please try again.");
    }
  }

  return (
    <ScrollView ref={scrollRef} style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <Pressable
        testID="take-app-tour"
        accessibilityRole="button"
        onPress={takeTheTour}
        style={({ pressed }) => [styles.tourRow, { opacity: pressed ? 0.85 : 1 }]}
      >
        <Compass size={20} color={TEAL} />
        <Text style={styles.tourText}>{REPLAY_LABEL}</Text>
        <ChevronRight size={18} color={TEAL} />
      </Pressable>

      <Text style={[styles.intro, { color: colors.mutedForeground }]}>Everything you need to know to use the platform with confidence</Text>

      {/* Why ShareSwap? */}
      <Card title="Why ShareSwap?" icon="sparkles">
        <View style={styles.whyGrid}>
          {WHY.map((w) => (
            <View key={w.title} style={styles.whyTile}>
              <View style={styles.whyIcon}>
                <WhyArtwork art={w.art} />
              </View>
              <Text style={styles.whyTitle}>{w.title}</Text>
              <Text style={styles.whyBody}>{w.body}</Text>
            </View>
          ))}
        </View>
      </Card>

      {/* What is ShareSwap? */}
      <Card title="What is ShareSwap?" logo titleGap={4}>
        <Text style={[styles.faqA, { color: colors.mutedForeground, marginBottom: 8 }]}>
          A community platform where neighbours share their own items through borrowing, renting, swapping, or gifting.
        </Text>
        <View style={styles.tabRow}>
          {MODE_TABS.map((m) => {
            const active = tab === m.key;
            return (
              <Pressable
                key={m.key}
                onPress={() => setTab(m.key)}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={[styles.tabBtn, { backgroundColor: active ? TEAL : "#E6FBF5" }]}
              >
                <Icon name={m.icon} size={20} color={active ? "#fff" : "#111827"} />
                <Text style={[styles.tabLabel, { color: active ? "#fff" : "#111827" }]}>{m.label}</Text>
              </Pressable>
            );
          })}
        </View>

        {tab === "borrow" && (
          <View>
            <Text style={[styles.subHeading, { color: colors.foreground }]}>How Borrowing & Lending Works</Text>
            <Text style={[styles.faqA, { color: colors.mutedForeground, marginBottom: 10 }]}>
              Use ShareCoins to borrow from neighbours. The cost to borrow depends on each item's ShareCoin value and the duration you borrow for.
            </Text>
            <FlowCard flow={BORROW_FLOW} tint="#FFFBEB" />
            <FlowCard flow={LEND_FLOW} tint="#E6FBF5" />
          </View>
        )}
        {tab === "rent" && (
          <View>
            <Text style={[styles.subHeading, { color: colors.foreground }]}>How Renting Works</Text>
            <Text style={[styles.faqA, { color: colors.mutedForeground, marginBottom: 10 }]}>
              Use real money to rent items. Choose renting if you want to earn cash from your items.
            </Text>
            {[
              ["Suggested Pricing", "Rental rates and security deposits are suggested based on item category, but owners can adjust them."],
              ["Platform Fees", "No platform fee on rentals until June 1, 2027. After that, rentals have a 5% platform fee, taken from the owner's earnings; the renter pays the listed price. " + (H ? "A deposit hold (a borrow of 3 days or less) has no processing fee of its own. A refundable deposit (a borrow of 4 days or more) and every rental show a processing fee before you pay." : "In-app deposits are a refundable charge plus a non-refundable processing fee, shown before you pay. Deposits handled in person have no processing fee.") + ""],
              ["Security Deposits", "Rental deposits are charged to the renter's card and refunded after the item is returned, unless the owner reports a problem."],
            ].map(([t, d]) => (
              <View key={t} style={{ marginBottom: 10 }}>
                <Text style={[styles.trustTitle, { color: colors.foreground }]}>{t}</Text>
                <Text style={[styles.faqA, { color: colors.mutedForeground }]}>{d}</Text>
              </View>
            ))}
          </View>
        )}
        {tab === "swap" && (
          <View>
            <Text style={[styles.subHeading, { color: colors.foreground }]}>How Swapping Works</Text>
            <Text style={[styles.faqA, { color: colors.mutedForeground, marginBottom: 10 }]}>
              Trade items with neighbours — no cash, no deposits. Any item can swap with any other item. Bundle multiple items on your side to match value. Value differences are settled with ShareCoins (max 20 ShareCoins offset).
            </Text>
            <View style={[styles.flow, { backgroundColor: "#E6FBF5" }]}>
              <Text style={[styles.boxTitle, { color: TEAL }]}>ShareCoin Values by Item Worth</Text>
              <TierGrid />
            </View>
            <Text style={[styles.trustTitle, { color: colors.foreground, marginTop: 6, marginBottom: 8 }]}>Swap Rules</Text>
            {[
              { c: "#22C55E", t: "Any item can swap with any item", d: "No restrictions — mix and match freely." },
              { c: "#22C55E", t: "Bundle multiple items", d: "Offer more than one item on your side to better match the other side's value." },
              { c: "#FACC15", t: "Value difference up to 20 ShareCoins", d: "The side with lower total value tops up with ShareCoins to balance the swap." },
              { c: "#F87171", t: "Offset over 20 ShareCoins not allowed", d: "If the gap is too large, add more items to your offer to bring it within range." },
            ].map((r) => (
              <View key={r.t} style={[styles.iconRow, { marginBottom: 8 }]}>
                <View style={[styles.dot, { backgroundColor: r.c }]} />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.trustTitle, { color: colors.foreground }]}>{r.t}</Text>
                  <Text style={[styles.faqA, { color: colors.mutedForeground }]}>{r.d}</Text>
                </View>
              </View>
            ))}
          </View>
        )}
        {tab === "gift" && (
          <View>
            <Text style={[styles.subHeading, { color: colors.foreground }]}>How Gifting Works</Text>
            <Text style={[styles.faqA, { color: colors.mutedForeground }]}>
              Give away items you no longer need. The recipient keeps the item permanently. No payments or deposits required.
            </Text>
          </View>
        )}
      </Card>

      {/* What are ShareCoins? */}
      <Card title="What are ShareCoins?" icon="coins">
        <Text style={[styles.faqA, { color: colors.mutedForeground, marginBottom: 10 }]}>
          ShareCoins are our community currency. They help keep sharing fair and accessible for everyone. They mainly reward lending, but also encourage sharing and help build community reputation.
        </Text>
        <Text style={[styles.trustTitle, { color: colors.foreground }]}>How ShareCoin values are assigned</Text>
        <Text style={[styles.faqA, { color: colors.mutedForeground, marginVertical: 6 }]}>
          Every item gets a ShareCoin value based on its estimated worth and condition — set automatically from your photos and details.
        </Text>
        <View style={[styles.flow, { backgroundColor: "#E6FBF5" }]}>
          <Text style={[styles.boxTitle, { color: TEAL }]}>ShareCoin Values by Item Worth</Text>
          <TierGrid />
        </View>
        <Text style={[styles.trustTitle, { color: colors.foreground, marginBottom: 6 }]}>Your item's value determines:</Text>
        {["How many ShareCoins it costs to borrow", "Fair swaps — ShareCoins balance any value difference", "Trust-deposit amount for borrowing"].map((t) => (
          <Text key={t} style={[styles.faqA, { color: colors.mutedForeground }]}>{"•  "}{t}</Text>
        ))}
      </Card>

      {/* Spent */}
      <Card title="How ShareCoins Are Spent" icon="coins" prefix="−" prefixColor="#F97316" iconColor="#F97316">
        <View style={styles.tileGrid}>
          {SPENT.map((s, i) => (
            <View key={s.title} style={[styles.miniTile, { backgroundColor: i === 0 ? "#FFFBEB" : "#E6FBF5" }]}>
              <Icon name={s.icon} size={16} color={i === 0 ? "#D97706" : TEAL} />
              <View style={{ flex: 1 }}>
                <Text style={styles.miniTitle}>{s.title}</Text>
                <Text style={styles.miniSub}>{s.sub}</Text>
              </View>
            </View>
          ))}
        </View>
      </Card>

      {/* Earned */}
      <Card title="How ShareCoins Are Earned" icon="coins" prefix="+" prefixColor="#0D9488" iconColor="#0D9488">
        <View style={styles.tileGrid}>
          {EARNED.map((s, i) => {
            const palette = ["#FFFBEB", "#E6FBF5", "#F0FDF4", "#FDF2F8", "#FFF7ED", "#FEF2F2", "#EFF6FF", "#FAF5FF"];
            return (
              <View key={s.title + i} style={[styles.miniTile, { backgroundColor: palette[i % palette.length] }]}>
                <Icon name={s.icon} size={16} color={EARNED_COLORS[i % EARNED_COLORS.length]} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.miniTitle} numberOfLines={1}>{s.title}</Text>
                  <Text style={styles.miniSub} numberOfLines={1}>{s.sub}</Text>
                </View>
              </View>
            );
          })}
        </View>
      </Card>

      {/* Trust & Safety */}
      <Card title="Trust & Safety" icon="shield">
        <Text style={[styles.faqA, { color: colors.mutedForeground }]}>
          Real people. Real accountability. Built-in protection for both sides of every exchange.
        </Text>
        {TRUST.map((t) => (
          <View key={t.title} style={{ marginTop: 14 }}>
            <View style={styles.iconRow}>
              <Icon name={t.icon} size={18} color={colors.mutedForeground} style={{ marginTop: 1 }} />
              <Text style={[styles.trustTitle, { color: colors.foreground, flex: 1 }]}>{t.title}</Text>
            </View>
            <Text style={[styles.faqA, { color: colors.mutedForeground, marginTop: 4 }]}>{t.body}</Text>
          </View>
        ))}
      </Card>

      {/* FAQ */}
      <Card title="FAQ" icon="help-circle">
        {FAQS.map((sec) => (
          <View key={sec.section} style={{ marginBottom: 14 }}>
            <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>{sec.section.toUpperCase()}</Text>
            {sec.items.map((it) => (
              <FaqItem key={it.q} {...it} focus={(open === "deposits" && it.q === DEPOSIT_FAQ_QUESTION) || (open === "fee" && it.q === FEE_FAQ_QUESTION)} scrollRef={scrollRef} />
            ))}
          </View>
        ))}
      </Card>

      {/* What's Coming Next */}
      <Card title="🚀 What's Coming Next">
        {COMING_NEXT.map((it) => (
          <FaqItem key={it.q} {...it} />
        ))}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  intro: { fontSize: 14, fontFamily: "Inter_400Regular", marginBottom: 16, lineHeight: 20 },
  tourRow: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#E6FBF5", borderRadius: 12, paddingHorizontal: 14, paddingVertical: 14, marginBottom: 14 },
  tourText: { flex: 1, fontSize: 15, fontFamily: "Inter_600SemiBold", color: "#065f46" },
  subHeading: { fontSize: 15, fontFamily: "Inter_600SemiBold", marginBottom: 6 },
  card: { borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 14 },
  titleLogo: { width: 36, height: 36, borderRadius: 8 },
  cardTitleRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 },
  cardTitle: { fontSize: 17, fontFamily: "Inter_600SemiBold", flexShrink: 1 },
  whyGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  whyTile: { width: "48%", backgroundColor: "#E6FBF5", borderRadius: 12, padding: 12, alignItems: "center" },
  whyIcon: { width: 80, height: 80, borderRadius: 40, overflow: "hidden", backgroundColor: "#fff", alignItems: "center", justifyContent: "center", marginBottom: 8 },
  whyTitle: { fontSize: 13, fontFamily: "Inter_500Medium", color: "#374151", textAlign: "center", marginBottom: 2 },
  whyBody: { fontSize: 11, fontFamily: "Inter_400Regular", color: "#6B7280", textAlign: "center", lineHeight: 15 },
  tabRow: { flexDirection: "row", gap: 6, marginBottom: 14 },
  tabBtn: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4, paddingVertical: 8, paddingHorizontal: 2, borderRadius: 10 },
  tabLabel: { fontSize: 10, fontFamily: "Inter_500Medium", textAlign: "center" },
  flow: { borderRadius: 12, padding: 12, marginBottom: 10 },
  flowTitle: { fontSize: 14, fontFamily: "Inter_600SemiBold", textAlign: "center", marginBottom: 8 },
  stepIcon: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, backgroundColor: "#fff", alignItems: "center", justifyContent: "center" },
  stepLine: { width: 2, height: 8, backgroundColor: TEAL + "50", marginLeft: 11 },
  stepText: { flex: 1, fontSize: 13, fontFamily: "Inter_500Medium" },
  iconRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  dot: { width: 12, height: 12, borderRadius: 6, marginTop: 3 },
  tiers: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  tier: { width: "48%", borderRadius: 10, padding: 10, alignItems: "center", backgroundColor: "#fff", borderWidth: 1, borderColor: "#F3F4F6" },
  tierValue: { fontSize: 20, fontFamily: "Inter_700Bold" },
  tierLabel: { fontSize: 12, fontFamily: "Inter_500Medium", marginTop: 2 },
  tileGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  miniTile: { width: "48%", flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 10, padding: 10 },
  miniTitle: { fontSize: 12, fontFamily: "Inter_500Medium", color: "#374151" },
  miniSub: { fontSize: 10, fontFamily: "Inter_400Regular", color: "#6B7280" },
  trustIcon: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  trustTitle: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  sectionLabel: { fontSize: 12, fontFamily: "Inter_600SemiBold", letterSpacing: 0.6, marginBottom: 2 },
  faqItem: { borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 12 },
  faqHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  faqQ: { flex: 1, fontSize: 14, fontFamily: "Inter_500Medium" },
  faqBody: { marginTop: 8, gap: 8 },
  faqA: { fontSize: 13, fontFamily: "Inter_400Regular", lineHeight: 19 },
  list: { gap: 4 },
  box: { borderRadius: 10, padding: 10, gap: 4 },
  boxTitle: { fontSize: 13, fontFamily: "Inter_600SemiBold", marginBottom: 2 },
});
