import { Link } from "wouter";
import { Gamepad2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useGamesAvailable } from "@/hooks/use-games-available";

// Both entries are hidden while the games switch is off (lib/games-flags.ts) or no sponsored game is active, and appear by themselves as soon as both hold (see use-games-available.ts).

/** Play Games in the desktop wallet menu. */
export function GamesDropdownItem() {
  const { available } = useGamesAvailable();
  if (!available) return null;
  return (
    <Link href="/games">
      <DropdownMenuItem className="cursor-pointer hover:text-primary">
        <Gamepad2 className="mr-2 h-4 w-4" />
        <span>Play Games</span>
      </DropdownMenuItem>
    </Link>
  );
}

/** Play Games in the phone-width wallet menu. */
export function GamesMobileMenuItem({ onNavigate }: { onNavigate: () => void }) {
  const { available } = useGamesAvailable();
  if (!available) return null;
  return (
    <Link href="/games" onClick={onNavigate}>
      <Button variant="ghost" className="w-full justify-start gap-3">
        <Gamepad2 className="h-5 w-5" />
        Play Games
      </Button>
    </Link>
  );
}
