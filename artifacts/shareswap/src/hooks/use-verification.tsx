import { useState, useCallback } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { VerificationModal } from "@/components/shared/verification-modal";
import { ToastAction } from "@/components/ui/toast";
import { useResendVerification } from "@/hooks/use-resend-verification";
import {
  EMAIL_FIRST_TITLE,
  emailFirstMessage,
  isLocked,
  lockedPrompt,
  needsEmailVerification,
  readCapabilities,
  type CapabilityFlag,
} from "@/lib/verification-capabilities";

export function useVerification() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { resend } = useResendVerification();
  const [showModal, setShowModal] = useState(false);

  /**
   * When the email is not verified, says so (with a Verify email button for borrow and rent, whose message also names the ID and card)
   * and returns true; otherwise does nothing and returns false.
   */
  const promptIfEmailUnverified = useCallback(
    (flag: CapabilityFlag): boolean => {
      if (!user || !needsEmailVerification(user)) return false;
      const withButton = flag === "canBorrow" || flag === "canRent";
      toast({
        title: EMAIL_FIRST_TITLE,
        description: emailFirstMessage(flag),
        variant: "destructive",
        ...(withButton
          ? { action: <ToastAction altText="Verify email" onClick={() => void resend()}>Verify email</ToastAction> }
          : {}),
      });
      return true;
    },
    [user, toast, resend]
  );

  /** Runs the action if the server allows it, otherwise shows the prompt for what is missing. */
  const requireCapability = useCallback(
    (flag: CapabilityFlag, action: () => void) => {
      if (!user) {
        return;
      }

      if (!isLocked(user, flag)) {
        action();
        return;
      }

      if (lockedPrompt(user) === "email") {
        promptIfEmailUnverified(flag);
      } else {
        setShowModal(true);
      }
    },
    [user, promptIfEmailUnverified]
  );

  const missing = readCapabilities(user)?.missing ?? [];

  const VerificationModalComponent = useCallback(
    () => (
      <VerificationModal
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        missing={missing}
      />
    ),
    [showModal, missing.join(",")]
  );

  return {
    capabilities: readCapabilities(user),
    requireCapability,
    promptIfEmailUnverified,
    showVerificationModal: () => setShowModal(true),
    VerificationModal: VerificationModalComponent,
  };
}
