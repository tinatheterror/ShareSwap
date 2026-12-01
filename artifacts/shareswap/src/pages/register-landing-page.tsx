import { useQuery } from "@tanstack/react-query";
import { useSearch } from "wouter";
import { Copy, Gift, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { APP_STORE_URL, PLAY_STORE_URL, openInAppUrl } from "@/lib/app-links";

type Invite = { found: boolean; inviter?: string | null };

/**
 * Where a shared referral link (/register?ref=CODE) lands: a short page that sends the visitor to the mobile app, not to the web
 * sign-up. It names who invited them (first name and last initial only), shows the code to copy, and links to the stores and to the
 * app if it is already installed. With a code that belongs to nobody, or none, it shows the page without the invite and without a code.
 */
export default function RegisterLandingPage() {
  const code = (new URLSearchParams(useSearch()).get("ref") ?? "").trim();
  const { toast } = useToast();
  const { data } = useQuery<Invite>({
    queryKey: [`/api/referrals/invite?code=${encodeURIComponent(code)}`],
    enabled: !!code,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const invite = code && data?.found ? data : null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast({ title: "Copied!", description: "Referral code copied to clipboard." });
    } catch {
      toast({ title: "Couldn't copy", description: "Select the code and copy it by hand.", variant: "destructive" });
    }
  };

  return (
    <div className="min-h-screen bg-[#F3F4F6] flex items-center justify-center px-4 py-10">
      <Card className="w-full max-w-sm">
        <CardContent className="pt-6 space-y-5 text-center">
          <img src="/shareswap-full-logo.png" alt="ShareSwap" className="h-10 mx-auto" />

          <div className="space-y-1">
            <h1 className="text-xl font-semibold" data-testid="landing-heading">
              {invite ? (invite.inviter ? `${invite.inviter} invited you to ShareSwap` : "You're invited to ShareSwap") : "Get ShareSwap"}
            </h1>
            <p className="text-sm text-muted-foreground">Borrow, lend, rent, swap and gift with your neighbours.</p>
          </div>

          {invite && (
            <div className="space-y-2" data-testid="landing-code">
              <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">Your referral code</p>
              <div className="flex items-center gap-2 rounded-lg border bg-white p-2">
                <span className="flex-1 font-mono text-lg font-bold tracking-wider" data-testid="landing-code-value">{code}</span>
                <Button type="button" variant="outline" size="sm" onClick={copy}>
                  <Copy className="h-4 w-4 mr-1" />
                  Copy
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">Enter the code when you sign up. You'll both get ShareCoins once you're verified.</p>
            </div>
          )}

          <div className="space-y-2">
            <Button asChild className="w-full h-11">
              <a href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">Download on the App Store</a>
            </Button>
            <Button asChild className="w-full h-11">
              <a href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer">Get it on Google Play</a>
            </Button>
            <Button asChild variant="outline" className="w-full h-11">
              <a href={openInAppUrl(invite ? code : null)}>
                <Smartphone className="h-4 w-4 mr-2" />
                Already have the app? Open it
              </a>
            </Button>
          </div>

          <p className="text-xs text-muted-foreground flex items-center justify-center gap-1">
            <Gift className="h-3 w-3" />
            <a className="underline" href={invite ? `/auth?ref=${encodeURIComponent(code)}` : "/auth"}>Continue on the web instead</a>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
