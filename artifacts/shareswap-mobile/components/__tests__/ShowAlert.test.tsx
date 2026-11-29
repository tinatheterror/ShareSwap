import { Alert, Platform } from "react-native";
import { showAlert } from "../../lib/showAlert";

// On a phone it is Alert.alert. In a browser (Expo web) Alert.alert does nothing, so the browser's own dialogs are used: otherwise a save's
// "Saved!" or a question the owner has to answer never appears and the screen just stops.

describe("showAlert", () => {
  const g = globalThis as unknown as { window?: { alert: jest.Mock; confirm: jest.Mock } };
  let native: jest.SpyInstance;
  let os: jest.ReplaceProperty<Platform["OS"]> | undefined;
  beforeEach(() => { native = jest.spyOn(Alert, "alert").mockImplementation(() => {}); });
  afterEach(() => { native.mockRestore(); os?.restore(); os = undefined; delete g.window; });
  const onWeb = (confirmAnswer = true) => {
    os = jest.replaceProperty(Platform, "OS", "web");
    g.window = { alert: jest.fn(), confirm: jest.fn(() => confirmAnswer) };
    return g.window;
  };

  it("on a phone it is Alert.alert, buttons and all", () => {
    const buttons = [{ text: "OK" }];
    showAlert("Saved!", "Your item has been updated.", buttons);
    expect(native).toHaveBeenCalledWith("Saved!", "Your item has been updated.", buttons);
  });

  it("in a browser a single button is a notice, and its action runs after it", () => {
    const win = onWeb();
    const onPress = jest.fn();
    showAlert("Saved!", "Your item has been updated.", [{ text: "OK", onPress }]);
    expect(win.alert).toHaveBeenCalledWith("Saved!\n\nYour item has been updated.");
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(native).not.toHaveBeenCalled();
  });

  it("in a browser two buttons are a question: OK runs the action, Cancel runs the cancel button", () => {
    const action = jest.fn();
    const cancel = jest.fn();
    const buttons = [{ text: "Cancel", style: "cancel" as const, onPress: cancel }, { text: "Save changes", onPress: action }];
    let win = onWeb(true);
    showAlert("Decline pending requests?", "Saving these changes will decline 2 pending requests.", buttons);
    expect(win.confirm).toHaveBeenCalledWith("Decline pending requests?\n\nSaving these changes will decline 2 pending requests.");
    expect(action).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();

    os?.restore(); action.mockClear();
    win = onWeb(false);
    showAlert("Decline pending requests?", "…", buttons);
    expect(action).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("with no buttons a browser still shows the message", () => {
    const win = onWeb();
    showAlert("Couldn't save changes", "Something went wrong.");
    expect(win.alert).toHaveBeenCalledWith("Couldn't save changes\n\nSomething went wrong.");
  });
});
