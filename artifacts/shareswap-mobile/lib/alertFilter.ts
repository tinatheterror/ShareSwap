import { Alert } from "react-native";
import { wasJustHandled } from "./emailNotVerified";

// Kept apart from emailNotVerified.ts so that file (and lib/api.ts, which uses it) loads without React Native.

type FilteredAlert = typeof Alert.alert & { emailNotVerifiedFilter?: true };

/** Wraps Alert.alert (once: the wrapper is marked), so every screen's error alert goes through the same check without each one being edited. */
export function installAlertFilter() {
  const current = Alert.alert as FilteredAlert;
  if (current.emailNotVerifiedFilter) return;
  const original = current.bind(Alert) as (...args: unknown[]) => void;
  const filtered = ((title: string, message?: string, ...rest: unknown[]) => {
    if (wasJustHandled(message)) return;
    return original(title, message, ...rest);
  }) as FilteredAlert;
  filtered.emailNotVerifiedFilter = true;
  Alert.alert = filtered;
}
