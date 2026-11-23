import { useEffect, useRef, useState } from "react";
import { Coins, Sparkles } from "lucide-react";

// Tier names as shown on the FAQ page.
export const FAQ_TIER_NAMES: Record<number, string> = {
  1: "Budget Friendly",
  2: "Everyday Item",
  3: "Premium Item",
  4: "High Value",
};

/** Read-only ShareCoin value panel for the "Share an Item" form. */
export function ShareCoinValueCard({
  value,
  tier,
}: {
  value: number | string;
  tier: number;
}) {
  // Brief fade each time the value changes (not on first render).
  const [flash, setFlash] = useState(false);
  const prev = useRef(value);
  useEffect(() => {
    if (prev.current === value) return;
    prev.current = value;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 300);
    return () => clearTimeout(t);
  }, [value]);

  return (
    <div
      data-testid="sharecoin-value-card"
      className="bg-gradient-to-br from-[#E6FBF5] to-[#D0F5EB] rounded-xl px-3 pt-4 pb-3 text-center"
    >
      <h3 className="text-lg font-bold text-[#0DCEA1]">ShareCoin Value</h3>
      <div className="mt-2 flex flex-col items-center gap-1 rounded-xl bg-white p-3">
        <div
          className={`flex items-center gap-1.5 text-[#0DCEA1] transition-opacity duration-300 ${
            flash ? "opacity-30" : "opacity-100"
          }`}
        >
          <Coins className="h-5 w-5" />
          <span className="text-xl font-bold leading-none">{value}</span>
        </div>
        <p className="text-sm font-medium text-gray-700">{FAQ_TIER_NAMES[tier]}</p>
        <p className="flex items-center gap-1 text-[11px] font-semibold text-amber-500">
          <Sparkles className="h-3 w-3 text-orange-500" />
          Valued by AI
        </p>
      </div>
    </div>
  );
}
