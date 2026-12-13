import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { CreditCard } from "lucide-react";
import { cardLabel, rememberDepositSheet } from "@/lib/charge-card";

/** The card a charged deposit goes on ("Visa •••• 0341") with a Change link to pick or add another; the sheet opens again afterwards. */
export function ChargeCardRow({ requestId, sheet, onClose, disabled }: { requestId: number; sheet: "borrow" | "rental"; onClose: () => void; disabled?: boolean }) {
  const [, navigate] = useLocation();
  const { data } = useQuery<{ paymentMethod?: { brand?: string | null; last4?: string | null } | null }>({ queryKey: ["/api/payment-method"] });
  const label = cardLabel(data?.paymentMethod?.brand, data?.paymentMethod?.last4);
  if (!label) return null;
  return (
    <div className="flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2.5 mb-3 text-sm" data-testid="row-charge-card">
      <CreditCard className="h-4 w-4 text-gray-500 shrink-0" />
      <span className="flex-1 font-medium text-gray-800" data-testid="text-charge-card">{label}</span>
      <button
        type="button"
        disabled={disabled}
        className="font-semibold text-teal-600 hover:underline disabled:opacity-50"
        data-testid="link-change-card"
        onClick={() => { rememberDepositSheet({ requestId, sheet }); onClose(); navigate("/payment-methods"); }}
      >
        Change
      </button>
    </div>
  );
}
