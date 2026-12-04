import { Navbar } from "@/components/shared/navbar";
import { TrustScoreIcon } from "@/components/trust-score-icon";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Separator } from "@/components/ui/separator";
import { useState, useCallback, useEffect, useRef } from "react";
import {
  Loader2,
  ArrowLeft,
  Shield,
  CheckCircle2,
  Clock,
  AlertTriangle,
  BadgeCheck,
  Eye,
  CreditCard,
  ArrowRight,
  Camera,
  ScanFace,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useLocation, Link } from "wouter";

export interface BiometricConsent {
  version: string;
  notice: string;
  checkboxLabel: string;
  policyPath: string;
  consented: boolean;
  consentedAt: string | null;
}

/** The short version shown first; the full wording (consent.notice) is under Details. */
export const BIOMETRIC_SUMMARY =
  "Persona, our verification partner, checks your ID and selfie. ShareSwap only gets the result and your name, never your ID or selfie. Persona deletes your images within 30 days.";

/** The notice and the required checkbox shown before Start Verification. Already agreed at the current wording: just says so. */
export function BiometricConsentNotice({ consent, agreed, onAgreedChange }: { consent: BiometricConsent | undefined; agreed: boolean; onAgreedChange: (value: boolean) => void }) {
  const [open, setOpen] = useState(false);
  if (!consent) return null;
  return (
    <div className="space-y-3 rounded-lg border border-teal-100 bg-teal-50/50 p-4" data-testid="biometric-consent">
      <p className="text-sm text-gray-700" data-testid="biometric-summary">{BIOMETRIC_SUMMARY}</p>
      <button
        type="button"
        className="inline-flex items-center gap-1 text-sm font-medium text-teal-700 hover:underline"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-testid="biometric-details-toggle"
      >
        Details
        {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
      </button>
      {open && (
        <p className="text-sm text-gray-700" data-testid="biometric-notice">
          {consent.notice}{" "}
          <a href={consent.policyPath} target="_blank" rel="noreferrer" className="text-teal-700 underline" data-testid="biometric-policy-link">
            Read the Privacy Policy section
          </a>
          .
        </p>
      )}
      {consent.consented ? (
        <p className="text-xs text-gray-500" data-testid="biometric-agreed">
          You agreed to this{consent.consentedAt ? ` on ${new Date(consent.consentedAt).toLocaleDateString()}` : ""}.
        </p>
      ) : (
        <label className="flex items-start gap-2 text-sm text-gray-800">
          <input type="checkbox" className="mt-1 h-4 w-4" checked={agreed} onChange={(e) => onAgreedChange(e.target.checked)} data-testid="biometric-checkbox" />
          <span>{consent.checkboxLabel}</span>
        </label>
      )}
    </div>
  );
}

type VerificationStatus = "unverified" | "pending" | "verified" | "failed";

interface VerificationData {
  status: VerificationStatus;
  legalFullName: string | null;
  submittedAt: string | null;
  verifiedAt: string | null;
  failureReason: string | null;
}

function StatusBadge({ status }: { status: VerificationStatus }) {
  if (status === "verified") {
    return (
      <div className="flex items-center gap-2 text-green-700 bg-green-50 px-4 py-2 rounded-full text-sm font-medium">
        <CheckCircle2 className="h-4 w-4" />
        Verified
      </div>
    );
  }

  if (status === "pending") {
    return (
      <div className="flex items-center gap-2 text-amber-700 bg-amber-50 px-4 py-2 rounded-full text-sm font-medium">
        <Clock className="h-4 w-4" />
        Under Review
      </div>
    );
  }

  if (status === "failed") {
    return (
      <div className="flex items-center gap-2 text-red-700 bg-red-50 px-4 py-2 rounded-full text-sm font-medium">
        <AlertTriangle className="h-4 w-4" />
        Needs Attention
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 text-gray-600 bg-gray-100 px-4 py-2 rounded-full text-sm font-medium">
      <BadgeCheck className="h-4 w-4" />
      Not Verified
    </div>
  );
}

export default function VerificationPage() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [personaLoading, setPersonaLoading] = useState(false);
  const [personaError, setPersonaError] = useState<string | null>(null);
  const returnCheckDone = useRef(false);
  const [agreed, setAgreed] = useState(false);

  const { data: verification, isLoading } = useQuery<VerificationData>({
    queryKey: ["/api/verification-status"],
  });

  // Full verification needs an approved ID and a card: once the ID is approved this page says which half is left.
  const { data: payment } = useQuery<{ hasPaymentMethod: boolean; status: "verified" | "expired" | "missing" }>({ queryKey: ["/api/payment-method"] });
  const cardOnFile = payment?.hasPaymentMethod === true && payment.status === "verified";

  // The notice, the checkbox wording and whether this member already agreed come from the server (biometric-consent.ts).
  const { data: consent } = useQuery<BiometricConsent>({ queryKey: ["/api/biometric-consent"] });

  const createInquiryMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/persona/create-inquiry");
      return res.json();
    },
    onError: (error: Error) => {
      setPersonaError(error.message);
      setPersonaLoading(false);
    },
  });

  const completeInquiryMutation = useMutation({
    mutationFn: async ({ inquiryId }: { inquiryId: string }) => {
      const res = await apiRequest("POST", "/api/persona/inquiry-complete", {
        inquiryId,
        status: "completed",
      });
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/verification-status"] });
      queryClient.invalidateQueries({ queryKey: ["/api/user"] });
      if (data.status === "approved") {
        toast({
          title: "Identity Verified!",
          description: data.message || "Your identity has been verified successfully.",
        });
      } else if (data.status === "failed") {
        toast({
          title: "Verification Failed",
          description: data.message || "Please try again.",
          variant: "destructive",
        });
      } else {
        toast({
          title: "Verification Submitted",
          description: "We're reviewing your submission and will notify you shortly.",
        });
      }
    },
    onError: (error: Error) => {
      toast({
        title: "Verification Error",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // Handle return from Persona's hosted flow — they redirect back with ?inquiry-id=<id>
  useEffect(() => {
    if (returnCheckDone.current) return;
    returnCheckDone.current = true;

    const params = new URLSearchParams(window.location.search);
    const returnedInquiryId = params.get("inquiry-id");

    if (returnedInquiryId) {
      console.log("[Persona] Returned from Persona redirect. Checking inquiry:", returnedInquiryId);
      // Clean the URL without a page reload
      window.history.replaceState({}, "", "/verification");
      completeInquiryMutation.mutate({ inquiryId: returnedInquiryId });
    }
  }, []);

  const startPersonaVerification = useCallback(async () => {
    setPersonaLoading(true);
    setPersonaError(null);

    try {
      // Persona collects ID images and a selfie for face matching: the server refuses to start without the member's consent.
      if (!consent?.consented) {
        if (!consent || !agreed) throw new Error("Please tick the box to agree before you start.");
        await apiRequest("POST", "/api/biometric-consent", { version: consent.version, agreed: true });
        await queryClient.invalidateQueries({ queryKey: ["/api/biometric-consent"] });
      }
      const result = await createInquiryMutation.mutateAsync();
      const inquiryId = result.inquiryId;

      if (!inquiryId) {
        throw new Error("Could not start verification");
      }

      const returnUrl = `${window.location.origin}/verification`;
      const personaUrl = `https://inquiry.withpersona.com/verify?inquiry-id=${inquiryId}&redirect-uri=${encodeURIComponent(returnUrl)}`;

      console.log("[Persona] Redirecting to hosted flow. inquiryId:", inquiryId);
      console.log("[Persona] URL:", personaUrl);

      window.location.href = personaUrl;
    } catch (err: any) {
      console.error("[Persona] Error starting verification:", err);
      setPersonaError(err.message || "Failed to start verification");
      setPersonaLoading(false);
    }
  }, [createInquiryMutation, consent, agreed, queryClient]);

  const isVerified = verification?.status === "verified";
  const isPending = verification?.status === "pending";
  const isFailed = verification?.status === "failed";

  return (
    <div className="min-h-screen bg-[#F3F4F6]">
      <Navbar />
      <main className="container mx-auto px-4 py-6 max-w-2xl">
        <Button
          variant="ghost"
          onClick={() => navigate("/profile")}
          className="mb-4"
        >
          <ArrowLeft className="h-4 w-4 mr-2" />
          Back
        </Button>

        <div className="flex items-start gap-3 mb-6">
          <BadgeCheck
            className="h-8 w-8 mt-1 flex-shrink-0"
            fill="#0DCEA1"
            stroke="white"
          />
          <div>
            <h1 className="text-2xl font-bold text-gray-900">
              Identity Verification
            </h1>
            <p className="text-gray-500">Build trust with a verified profile</p>
          </div>
        </div>

        {isLoading ? (
          <Card>
            <CardContent className="p-8 flex items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-gray-400" />
            </CardContent>
          </Card>
        ) : isVerified ? (
          <div className="space-y-6">
            <Card>
              <CardContent className="p-6">
                <div className="flex items-start justify-between mb-6">
                  <div className="flex items-center gap-3">
                    <div className="p-3 bg-green-100 rounded-full">
                      <BadgeCheck className="h-6 w-6 text-green-600" />
                    </div>
                    <div>
                      <h3 className="font-semibold text-gray-900">
                        Identity Verified
                      </h3>
                      <p className="text-sm text-gray-500">
                        Verified on{" "}
                        {verification.verifiedAt
                          ? new Date(
                              verification.verifiedAt,
                            ).toLocaleDateString()
                          : "N/A"}
                      </p>
                    </div>
                  </div>
                  <StatusBadge status="verified" />
                </div>

                <Separator className="my-4" />

                <div className="space-y-3">
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500">Legal Name</span>
                    <span className="font-medium text-gray-900">
                      {verification.legalFullName}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500">Verification Method</span>
                    <span className="font-medium text-gray-900">ID + Selfie Match</span>
                  </div>
                </div>
              </CardContent>
            </Card>

            {payment && !cardOnFile && (
              <Card className="border-teal-200 bg-gradient-to-br from-teal-50 to-white" data-testid="verify-add-payment">
                <CardContent className="p-6">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="p-3 bg-teal-100 rounded-full">
                        <CreditCard className="h-5 w-5 text-teal-600" />
                      </div>
                      <div>
                        <h3 className="font-semibold text-gray-900">Complete Payment Setup</h3>
                        <p className="text-sm text-gray-500">Add a payment method to finish full verification</p>
                      </div>
                    </div>
                    <Button onClick={() => navigate("/payment-methods")} className="text-white" style={{ backgroundColor: "#0DCEA1" }}>
                      Add Payment
                      <ArrowRight className="h-4 w-4 ml-2" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            <Card className="bg-gradient-to-br from-teal-50 to-white border-teal-100">
              <CardContent className="p-6">
                <h3 className="font-semibold text-teal-900 mb-3">
                  Your Verification Benefits
                </h3>
                <div className="space-y-3">
                  <div className="flex items-start gap-3">
                    <div className="p-1.5 bg-teal-100 rounded-full mt-0.5">
                      <BadgeCheck className="h-4 w-4 text-teal-600" />
                    </div>
                    <div>
                      <p className="font-medium text-gray-900">
                        Verified Badge
                      </p>
                      <p className="text-sm text-gray-600">
                        Your profile shows a verified badge, building instant
                        trust
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start gap-3">
                    <div className="p-1.5 bg-teal-100 rounded-full mt-0.5">
                      <TrustScoreIcon className="h-5 w-5 text-teal-600" />
                    </div>
                    <div>
                      <p className="font-medium text-gray-900">
                        Improved Trust Score
                      </p>
                      <p className="text-sm text-gray-600">
                        Verification contributes positively to your trust score
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start gap-3">
                    <div className="p-1.5 bg-teal-100 rounded-full mt-0.5">
                      <Eye className="h-4 w-4 text-teal-600" />
                    </div>
                    <div>
                      <p className="font-medium text-gray-900">
                        Increased Visibility
                      </p>
                      <p className="text-sm text-gray-600">
                        Verified users may be highlighted in urgent requests
                      </p>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        ) : isPending ? (
          <div className="space-y-6">
            <Card>
              <CardContent className="p-6">
                <div className="flex items-start justify-between mb-4">
                  <div className="flex items-center gap-3">
                    <div className="p-3 bg-amber-100 rounded-full">
                      <Clock className="h-6 w-6 text-amber-600" />
                    </div>
                    <div>
                      <h3 className="font-semibold text-gray-900">
                        Under Review
                      </h3>
                      <p className="text-sm text-gray-500">
                        Submitted on{" "}
                        {verification.submittedAt
                          ? new Date(
                              verification.submittedAt,
                            ).toLocaleDateString()
                          : "N/A"}
                      </p>
                    </div>
                  </div>
                  <StatusBadge status="pending" />
                </div>

                <Alert className="bg-amber-50 border-amber-100">
                  <AlertDescription className="text-amber-800 text-sm">
                    We're reviewing your documents. This usually takes a few minutes.
                    We'll notify you once complete.
                  </AlertDescription>
                </Alert>

                <Separator className="my-4" />

                <div className="space-y-3">
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500">Legal Name</span>
                    <span className="font-medium text-gray-900">
                      {verification.legalFullName || "Processing..."}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500">Verification Method</span>
                    <span className="font-medium text-gray-900">ID + Selfie Match</span>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card className="border-teal-200 bg-gradient-to-br from-teal-50 to-white">
              <CardContent className="p-6">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="p-3 bg-teal-100 rounded-full">
                      <CreditCard className="h-5 w-5 text-teal-600" />
                    </div>
                    <div>
                      <h3 className="font-semibold text-gray-900">Complete Payment Setup</h3>
                      <p className="text-sm text-gray-500">Add a payment method to finish full verification</p>
                    </div>
                  </div>
                  <Button
                    onClick={() => navigate("/payment-methods")}
                    className="text-white"
                    style={{ backgroundColor: "#0DCEA1" }}
                  >
                    Add Payment
                    <ArrowRight className="h-4 w-4 ml-2" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        ) : (
          <div className="space-y-6">
            {isFailed && (
              <Alert className="bg-red-50 border-red-100">
                <AlertTriangle className="h-4 w-4 text-red-600" />
                <AlertDescription className="text-red-800">
                  {verification?.failureReason ||
                    "Your verification couldn't be completed. Please try again."}
                </AlertDescription>
              </Alert>
            )}

            {personaError && (
              <Alert className="bg-red-50 border-red-100">
                <AlertTriangle className="h-4 w-4 text-red-600" />
                <AlertDescription className="text-red-800">
                  {personaError}
                </AlertDescription>
              </Alert>
            )}

            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Verify Your Identity</CardTitle>
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="space-y-4">
                  <div className="flex items-start gap-4 p-4 bg-gray-50 rounded-lg">
                    <div className="p-2 bg-teal-100 rounded-full flex-shrink-0">
                      <CreditCard className="h-5 w-5 text-teal-600" />
                    </div>
                    <div>
                      <p className="font-medium text-gray-900 text-sm">Step 1: Scan your ID</p>
                      <p className="text-xs text-gray-500">Take a photo of your government-issued photo ID.</p>
                    </div>
                  </div>
                  <div className="flex items-start gap-4 p-4 bg-gray-50 rounded-lg">
                    <div className="p-2 bg-teal-100 rounded-full flex-shrink-0">
                      <ScanFace className="h-5 w-5 text-teal-600" />
                    </div>
                    <div>
                      <p className="font-medium text-gray-900 text-sm">Step 2: Take a selfie</p>
                      <p className="text-xs text-gray-500">We'll match your selfie to your ID.</p>
                    </div>
                  </div>
                  <div className="flex items-start gap-4 p-4 bg-gray-50 rounded-lg">
                    <div className="p-2 bg-teal-100 rounded-full flex-shrink-0">
                      <CheckCircle2 className="h-5 w-5 text-teal-600" />
                    </div>
                    <div>
                      <p className="font-medium text-gray-900 text-sm">Step 3: Get verified</p>
                      <p className="text-xs text-gray-500">Results are usually instant. With a saved card on file you earn your verified badge, +5 ShareCoins, and +50 trust score.</p>
                    </div>
                  </div>
                </div>

                <BiometricConsentNotice consent={consent} agreed={agreed} onAgreedChange={setAgreed} />

                <Button
                  onClick={startPersonaVerification}
                  disabled={personaLoading || createInquiryMutation.isPending || !consent || (!consent.consented && !agreed)}
                  className="w-full text-white"
                  style={{ backgroundColor: "#0DCEA1" }}
                  size="lg"
                >
                  {personaLoading || createInquiryMutation.isPending ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Starting Verification...
                    </>
                  ) : (
                    <>
                      <Shield className="mr-2 h-5 w-5" />
                      {isFailed ? "Try Again" : "Start Verification"}
                    </>
                  )}
                </Button>

                <div className="flex items-center gap-2 text-xs text-gray-400 justify-center">
                  <Shield className="h-3 w-3" />
                  <span>Powered by Persona - bank-level identity verification</span>
                </div>
              </CardContent>
            </Card>

            <Card className="bg-gradient-to-br from-teal-50 to-white border-0">
              <CardContent className="p-4 sm:p-6">
                <h3 className="font-semibold text-teal-900 mb-4 text-center sm:text-left">
                  Why Verify Your Identity?
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs text-teal-800">
                  <div className="flex flex-col sm:flex-row items-center sm:items-start gap-2 sm:gap-3 text-center sm:text-left">
                    <CheckCircle2 className="h-8 w-8 sm:h-12 sm:w-12 flex-shrink-0 text-teal-600" />
                    <span>
                      A verified badge builds instant trust with neighbours
                    </span>
                  </div>
                  <div className="flex flex-col sm:flex-row items-center sm:items-start gap-2 sm:gap-3 text-center sm:text-left">
                    <TrustScoreIcon className="h-9 w-9 sm:h-14 sm:w-14 flex-shrink-0 text-teal-600" />
                    <span>
                      Improve your trust score and become a preferred choice for
                      sharing
                    </span>
                  </div>
                  <div className="flex flex-col sm:flex-row items-center sm:items-start gap-2 sm:gap-3 text-center sm:text-left">
                    <Eye className="h-8 w-8 sm:h-12 sm:w-12 flex-shrink-0 text-teal-600" />
                    <span>
                      Verified users are prioritized in urgent requests and
                      search results
                    </span>
                  </div>
                </div>
              </CardContent>
            </Card>

            <p className="text-xs text-gray-400 text-center">
              Your data is encrypted and processed securely. We only use it to
              verify your identity.
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
