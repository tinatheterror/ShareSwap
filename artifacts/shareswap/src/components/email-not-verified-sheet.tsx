import { useEffect, useState } from "react";
import { Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useResendVerification } from "@/hooks/use-resend-verification";
import { EMAIL_NOT_VERIFIED_TEXT, EMAIL_NOT_VERIFIED_TITLE, onEmailNotVerified } from "@/lib/email-not-verified";

/** What every "verify your email first" refusal opens, wherever in the app it came from. Mounted once, at the top of the app. */
export function EmailNotVerifiedSheet() {
  const [open, setOpen] = useState(false);
  const { resend, sending, sent, error, secondsLeft } = useResendVerification();

  useEffect(() => onEmailNotVerified(() => setOpen(true)), []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-md" data-testid="email-not-verified-sheet">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Mail className="h-5 w-5 text-primary" />
            {EMAIL_NOT_VERIFIED_TITLE}
          </DialogTitle>
          <DialogDescription>{EMAIL_NOT_VERIFIED_TEXT}</DialogDescription>
        </DialogHeader>
        {sent && secondsLeft > 0 && (
          <p className="text-sm text-muted-foreground" role="status">
            Verification email sent. Check your inbox (and spam folder).
          </p>
        )}
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => setOpen(false)}>
            Close
          </Button>
          <Button onClick={() => void resend()} disabled={sending || secondsLeft > 0}>
            {sending ? "Sending..." : secondsLeft > 0 ? `Resend in ${secondsLeft}s` : "Resend verification email"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
