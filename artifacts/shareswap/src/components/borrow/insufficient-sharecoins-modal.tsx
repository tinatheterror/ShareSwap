import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Coins, X, Gamepad2, Users } from "lucide-react";
import { useGamesAvailable } from "@/hooks/use-games-available";
import { gamesInEarnModal } from "@/lib/games-flags";
import { HeartPeopleIcon } from "@/components/ui/heart-people-icon";
import { useLocation } from "wouter";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  /** What the person can spend now (the server's figure when it sent one). */
  currentBalance: number;
  /** ShareCoins set aside for requests they have accepted; shown only when there are some. */
  reserved?: number;
  required: number;
  context?: "borrow" | "swap";
};

export function InsufficientShareCoinsModal({
  isOpen,
  onClose,
  currentBalance,
  reserved = 0,
  required,
  context = "borrow",
}: Props) {
  const [, navigate] = useLocation();
  const shortfall = Math.max(0, required - currentBalance);
  // Play games is hidden for launch (lib/games-flags.ts); once it is back, it is offered only while a sponsored game is active.
  const showGames = gamesInEarnModal();
  const { available: gamesAvailable } = useGamesAvailable(isOpen && showGames);

  const earnRoutes = [
    {
      icon: Users,
      label: "Invite friends",
      sub: "Get coins instantly when they join",
      action: () => { onClose(); navigate("/referrals"); },
    },
    ...(showGames && gamesAvailable
      ? [{
          icon: Gamepad2,
          label: "Play games",
          sub: "Earn coins in minutes",
          action: () => { onClose(); navigate("/games"); },
        }]
      : []),
    {
      icon: HeartPeopleIcon,
      label: "Help neighbours",
      sub: "Lend items to earn coins",
      action: () => { onClose(); navigate("/community-wishlists"); },
    },
  ];

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-sm p-0 overflow-hidden gap-0">
        {/* Header */}
        <div className="bg-gradient-to-br from-amber-400 to-orange-400 p-6 text-white relative">
          <button
            onClick={onClose}
            className="absolute top-3 right-3 p-1 rounded-full hover:bg-white/20 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
          <div className="flex items-center justify-center w-14 h-14 bg-white/20 rounded-full mx-auto mb-3">
            <Coins className="h-7 w-7 text-white" />
          </div>
          <h2 className="text-xl font-bold text-center">Not enough ShareCoins</h2>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 bg-white">
          {/* Shortfall + balance */}
          <div className="text-center space-y-1">
            <p className="text-gray-800 font-medium">
              You need{" "}
              <span className="text-orange-500 font-bold">
                {shortfall} more
              </span>{" "}
              to {context === "borrow" ? "borrow this item" : "complete this swap"}.
            </p>
            <p className="text-sm text-muted-foreground">
              {reserved > 0 ? "Available to spend:" : "Your balance:"}{" "}
              <span className="font-semibold text-gray-700">{currentBalance} ShareCoins</span>
            </p>
            {reserved > 0 && (
              <p className="text-xs text-muted-foreground">
                {reserved} ShareCoins {reserved === 1 ? "is" : "are"} reserved for requests you have accepted.
              </p>
            )}
          </div>

          {/* Earn routes */}
          <div>
            <p className="text-xs font-semibold text-teal-600 uppercase tracking-wide mb-2">
              Get more ShareCoins
            </p>
            <div className="space-y-2">
              {earnRoutes.map(({ icon: Icon, label, sub, action }) => (
                <button
                  key={label}
                  onClick={action}
                  className="w-full flex items-center gap-3 p-3 rounded-xl border border-gray-100 hover:border-teal-200 hover:bg-teal-50/50 transition-colors text-left"
                >
                  <div className="w-9 h-9 rounded-full bg-teal-50 flex items-center justify-center flex-shrink-0">
                    <Icon className="h-4 w-4 text-teal-600" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-800">{label}</p>
                    <p className="text-xs text-muted-foreground">{sub}</p>
                  </div>
                </button>
              ))}
            </div>
          </div>

          <button
            onClick={onClose}
            className="w-full text-sm text-muted-foreground hover:text-gray-700 transition-colors pt-1"
          >
            Maybe later
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
