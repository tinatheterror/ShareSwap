/** True only when the phone itself says it has no connection. Anything unclear (including a build without the module) is "not offline". */
export async function isPhoneOffline(): Promise<boolean> {
  try {
    // Loaded when needed: a development build made before the module was added must still open the form.
    const Network = require("expo-network") as typeof import("expo-network");
    const state = await Network.getNetworkStateAsync();
    return state.isConnected === false || state.isInternetReachable === false;
  } catch {
    return false;
  }
}
