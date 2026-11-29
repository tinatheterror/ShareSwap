import { Alert, Platform, type AlertButton } from "react-native";

/**
 * Alert.alert on a phone; in a browser (Expo web) react-native-web's Alert.alert does nothing at all, so a message, a confirmation or the
 * "Saved!" that sends the owner back never appeared and the screen just stopped. There it uses the browser's own dialogs: one button is a
 * notice, and two or more is a question whose "OK" runs the first button that is not a cancel one (a cancel button runs on "Cancel").
 */
export function showAlert(title: string, message?: string, buttons?: AlertButton[]): void {
  if (Platform.OS !== "web") {
    // Only what was given: a caller that passed a title (and message) alone keeps calling Alert.alert with just those.
    if (buttons !== undefined) Alert.alert(title, message, buttons);
    else if (message !== undefined) Alert.alert(title, message);
    else Alert.alert(title);
    return;
  }
  const text = message ? `${title}\n\n${message}` : title;
  const list = buttons && buttons.length > 0 ? buttons : [{ text: "OK" } as AlertButton];
  if (list.length === 1) {
    window.alert(text);
    list[0].onPress?.();
    return;
  }
  const confirmButton = list.find((button) => button.style !== "cancel");
  const cancelButton = list.find((button) => button.style === "cancel");
  if (window.confirm(text)) confirmButton?.onPress?.();
  else cancelButton?.onPress?.();
}
