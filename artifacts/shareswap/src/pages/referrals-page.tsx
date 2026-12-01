import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useQuery } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { REFERRAL_REWARD_COPY, referralShareText, referralShareUrl } from "@/lib/app-links";
import { Navbar } from "@/components/shared/navbar";
import { Users, Gift, Copy, Share } from "lucide-react";

export default function ReferralsPage() {
  const { toast } = useToast();

  const { data: user } = useQuery<any>({
    queryKey: ["/api/user"],
  });

  const copyToClipboard = async () => {
    const code = user?.referralCode;
    if (code) {
      await navigator.clipboard.writeText(code);
      toast({
        title: "Copied!",
        description: "Referral code copied to clipboard.",
      });
    }
  };

  const shareReferral = async () => {
    const code = user?.referralCode;
    if (code && navigator.share) {
      try {
        await navigator.share({
          title: "Join ShareSwap",
          text: referralShareText(code),
          url: referralShareUrl(window.location.origin, code),
        });
      } catch (error) {
        // Fallback to clipboard
        copyToClipboard();
      }
    } else {
      copyToClipboard();
    }
  };

  return (
    <div className="min-h-screen bg-[#F3F4F6]">
      <Navbar />
      <main className="max-w-4xl mx-auto px-4 py-12">
        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold mb-2 flex items-center justify-center gap-2">
            <Users className="h-8 w-8 text-primary" />
            Invite Friends
          </h1>
          <p className="text-muted-foreground" data-testid="referral-reward-copy">{REFERRAL_REWARD_COPY}</p>
        </div>

        {/* Referral Code Section */}
        <Card className="mb-8">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Gift className="h-5 w-5 text-teal-600" />
              Your Referral Code
            </CardTitle>
          </CardHeader>
          <CardContent>
            {user?.referralCode ? (
              <div className="space-y-3">
                <Input
                  value={user.referralCode}
                  readOnly
                  className="font-mono text-base font-bold text-center"
                />
                <div className="flex gap-2">
                  <Button
                    onClick={copyToClipboard}
                    variant="outline"
                    className="flex-1 text-sm"
                  >
                    <Copy className="h-4 w-4 mr-1" />
                    Copy
                  </Button>
                  <Button onClick={shareReferral} className="flex-1 text-sm">
                    <Share className="h-4 w-4 mr-1" />
                    Share
                  </Button>
                </div>

                <div className="bg-teal-50 p-4 rounded-lg">
                  <h3 className="font-semibold text-teal-800 mb-2">
                    How it works:
                  </h3>
                  <ul className="text-sm text-teal-700 space-y-1">
                    <li>• Share your code with friends</li>
                    <li>• They sign up using your code</li>
                    <li>
                      • When they get verified (ID and card), you get 10 ShareCoins
                      and they get 5
                    </li>
                  </ul>
                </div>
              </div>
            ) : (
              <div className="text-center py-8">
                <p className="text-muted-foreground">
                  We couldn't find your referral code. Please contact support.
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Benefits Overview */}
        <Card>
          <CardHeader>
            <CardTitle>Referral Benefits</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid md:grid-cols-2 gap-6">
              <div className="text-center">
                <div className="bg-teal-100 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
                  <Gift className="h-8 w-8 text-teal-600" />
                </div>
                <h3 className="font-semibold mb-2">Earn ShareCoins</h3>
                <p className="text-sm text-muted-foreground">
                  10 ShareCoins for you and 5 for your friend, once they are verified
                </p>
              </div>

              <div className="text-center">
                <div className="bg-teal-100 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
                  <Users className="h-8 w-8 text-teal-600" />
                </div>
                <h3 className="font-semibold mb-2">Build Community</h3>
                <p className="text-sm text-muted-foreground">
                  Strengthen the connections in your neighbourhood
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
