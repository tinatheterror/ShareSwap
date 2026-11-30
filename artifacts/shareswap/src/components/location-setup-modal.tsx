import { useState, useEffect } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { MapPin, Loader2 } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

export const NOT_IN_CANADA_MESSAGE = "ShareSwap is only available in Canada for now.";

interface LocationSetupModalProps {
  open: boolean;
  onComplete: () => void;
  /** Given when the member is changing a saved location; the first-time setup cannot be dismissed. */
  onCancel?: () => void;
  initialPostalCode?: string | null;
  initialRadius?: number | null;
}

interface PostalArea {
  fsa: string;
  name: string;
  province: string;
}

/** The first three characters count; a whole postal code is accepted too. Anything else is not worth asking the server about yet. */
export function postalLookupKey(input: string): string | null {
  const cleaned = input.toUpperCase().replace(/[\s-]+/g, "");
  return cleaned.length === 3 || cleaned.length === 6 ? cleaned : null;
}

// Letter, digit, letter. D, F, I, O, Q and U are never used in a postal code; W and Z never start one.
const FSA_PATTERN = /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]$/;

/**
 * What to tell someone whose postal code cannot be looked up yet (null when it can, or when there is nothing to say).
 * Three or more characters that do not start like a Canadian postal code (a ZIP code, a UK postcode) are "Canada only";
 * a Canadian-looking start with the wrong length just needs fixing.
 */
export function postalInputProblem(input: string): string | null {
  const cleaned = input.toUpperCase().replace(/[\s-]+/g, "");
  if (cleaned.length < 3 || postalLookupKey(input) !== null) return null;
  return FSA_PATTERN.test(cleaned.slice(0, 3)) ? "Enter the first three characters of your postal code, like V6B." : NOT_IN_CANADA_MESSAGE;
}

const RADIUS_CHOICES = [
  { value: "5", label: "Near me (5 km)" },
  { value: "25", label: "My city (25 km)" },
  { value: "50", label: "My region (50 km)" },
];

export function LocationSetupModal({
  open,
  onComplete,
  onCancel,
  initialPostalCode,
  initialRadius,
}: LocationSetupModalProps) {
  const [postalInput, setPostalInput] = useState(initialPostalCode ?? "");
  const [radiusOption, setRadiusOption] = useState(String(initialRadius ?? 25));
  const [area, setArea] = useState<PostalArea | null>(null);
  const [error, setError] = useState("");
  const [isChecking, setIsChecking] = useState(false);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // Look the area up as soon as the first three characters (or a whole postal code) are typed, and show its name to confirm.
  useEffect(() => {
    const key = postalLookupKey(postalInput);
    setArea(null);
    if (!key) {
      setError(postalInputProblem(postalInput) ?? "");
      return;
    }
    let cancelled = false;
    setIsChecking(true);
    setError("");
    (async () => {
      try {
        const response = await apiRequest("GET", `/api/geo/postal/${encodeURIComponent(key)}`);
        if (cancelled) return;
        setArea((await response.json()) as PostalArea);
      } catch {
        if (!cancelled) setError(NOT_IN_CANADA_MESSAGE);
      } finally {
        if (!cancelled) setIsChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [postalInput]);

  const saveLocationMutation = useMutation({
    mutationFn: async (data: { postalCode: string; radius: number }) => {
      const response = await apiRequest("POST", "/api/user/location", data);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/user"] });
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      toast({
        title: "Location saved",
        description: "We'll show you items nearby!",
      });
      onComplete();
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to save location. Please try again.",
        variant: "destructive",
      });
    },
  });

  const handleContinue = () => {
    if (!area) {
      setError(postalInput.trim() ? NOT_IN_CANADA_MESSAGE : "Please enter your postal code.");
      return;
    }
    setError("");
    saveLocationMutation.mutate({ postalCode: area.fsa, radius: parseInt(radiusOption) });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onCancel?.(); }}>
      <DialogContent
        className="sm:max-w-md"
        onPointerDownOutside={(e) => { if (!onCancel) e.preventDefault(); }}
        onEscapeKeyDown={(e) => { if (!onCancel) e.preventDefault(); }}
      >
        <DialogHeader className="text-center">
          <div className="mx-auto mb-4 h-16 w-16 rounded-full bg-gradient-to-br from-teal-500 to-teal-600 flex items-center justify-center">
            <MapPin className="h-8 w-8 text-white" />
          </div>
          <DialogTitle className="text-xl font-semibold text-center">
            Find items near you
          </DialogTitle>
          <DialogDescription className="text-center text-gray-600">
            We only use the area of your postal code to show nearby neighbours.
            Your address is kept secure.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4">
          <div className="space-y-2">
            <Label htmlFor="postal-code" className="text-sm font-medium">
              Postal code
            </Label>
            <div className="relative">
              <Input
                id="postal-code"
                data-testid="location-postal-code"
                placeholder="First three characters (e.g. V6B)"
                autoComplete="postal-code"
                autoCapitalize="characters"
                maxLength={7}
                value={postalInput}
                onChange={(e) => setPostalInput(e.target.value.toUpperCase())}
                className={error ? "border-red-500" : ""}
              />
              {isChecking && (
                <div className="absolute right-3 top-1/2 -translate-y-1/2">
                  <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
                </div>
              )}
            </div>
            {error && <p className="text-sm text-red-500" data-testid="location-error">{error}</p>}
            {area && !isChecking && (
              <p className="text-sm text-teal-700" data-testid="location-area">
                {area.name}, {area.province}
              </p>
            )}
          </div>

          <div className="space-y-3">
            <Label className="text-sm font-medium">Show items from</Label>
            <RadioGroup
              value={radiusOption}
              onValueChange={setRadiusOption}
              className="space-y-2"
            >
              {RADIUS_CHOICES.map((choice) => (
                <div
                  key={choice.value}
                  className={`flex items-center space-x-3 rounded-lg border p-3 cursor-pointer hover:bg-gray-50 transition-colors ${radiusOption === choice.value ? "border-teal-500 bg-teal-50" : ""}`}
                >
                  <RadioGroupItem value={choice.value} id={`radius-${choice.value}`} />
                  <Label htmlFor={`radius-${choice.value}`} className="flex-1 cursor-pointer font-normal">
                    {choice.label}
                  </Label>
                  {choice.value === "25" && (
                    <span className="text-xs text-teal-600 font-medium">Recommended</span>
                  )}
                </div>
              ))}
            </RadioGroup>
          </div>

          <p className="text-xs text-gray-500 text-center">
            You can change this anytime in settings.
          </p>
        </div>

        <Button
          onClick={handleContinue}
          disabled={saveLocationMutation.isPending || isChecking || !area}
          className="w-full bg-teal-600 hover:bg-teal-700"
        >
          {saveLocationMutation.isPending ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Saving...
            </>
          ) : (
            "Continue"
          )}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
