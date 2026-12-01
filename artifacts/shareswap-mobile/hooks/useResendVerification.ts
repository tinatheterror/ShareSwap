import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/context/AuthContext";

export const RESEND_COOLDOWN_SECONDS = 60;

/**
 * "Resend verification email", with the server's once-a-minute limit shown as a countdown. `secondsLeft` counts down from 60 (or from
 * what the server says is left, when it refuses a second request) and the button stays off until it reaches 0.
 */
export function useResendVerification() {
  const { resendVerification } = useAuth();
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTimer = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };

  const startCountdown = useCallback((seconds: number) => {
    stopTimer();
    setSecondsLeft(seconds);
    timer.current = setInterval(() => {
      setSecondsLeft((left) => {
        if (left <= 1) {
          stopTimer();
          return 0;
        }
        return left - 1;
      });
    }, 1000);
  }, []);

  useEffect(() => stopTimer, []);

  const resend = useCallback(async () => {
    if (sending || secondsLeft > 0) return;
    setSending(true);
    setError(null);
    try {
      await resendVerification();
      setSent(true);
      startCountdown(RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      const failure = err as Error & { code?: string; retryAfterSeconds?: number };
      if (failure.code === "VERIFICATION_RESEND_COOLDOWN" && failure.retryAfterSeconds) {
        setSent(true);
        startCountdown(failure.retryAfterSeconds);
      } else {
        setSent(false);
        setError(failure.message || "Failed to send. Please try again.");
      }
    } finally {
      setSending(false);
    }
  }, [sending, secondsLeft, resendVerification, startCountdown]);

  return { resend, sending, sent, error, secondsLeft };
}

/** The label for the resend button in each state. */
export function resendLabel(state: { sending: boolean; secondsLeft: number }): string {
  if (state.sending) return "Sending...";
  if (state.secondsLeft > 0) return `Resend in ${state.secondsLeft}s`;
  return "Resend verification email";
}
