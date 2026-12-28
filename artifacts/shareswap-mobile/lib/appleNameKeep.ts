import AsyncStorage from "@react-native-async-storage/async-storage";

// Apple sends a person's name ONCE: the first time they authorize ShareSwap. If that first request is lost on the way (no signal, a
// timeout, Apple unreachable) the retry carries no name, and the app would ask "What's your name?" of someone who did share it. So the
// name Apple sent is kept on this device, tied to that Apple account, until a sign-in has succeeded (or an hour has passed), and the
// retry sends it again. A kept name is never used for a different Apple account.

const KEY = "appleNameKept";
const KEEP_MS = 60 * 60 * 1000;

type FullName = { givenName: string | null; familyName: string | null };
type Kept = { appleUser: string; fullName: FullName; at: number };

const hasName = (name: FullName | null | undefined): name is FullName => !!(name && (name.givenName || name.familyName));

/** Storage trouble must never stop a sign-in: every call here is best effort. */
async function read(): Promise<Kept | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Kept) : null;
  } catch {
    return null;
  }
}

export async function forgetAppleName(): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {
    // best effort
  }
}

/**
 * The payload to send: with the name Apple just sent (which is kept for a retry), or, when Apple sent none, the name kept from an
 * earlier attempt by this same Apple account. Anything else goes through as it is.
 */
export async function withKeptAppleName<P extends { fullName?: FullName }>(payload: P, appleUser: string, now = Date.now()): Promise<P> {
  if (hasName(payload.fullName)) {
    try {
      await AsyncStorage.setItem(KEY, JSON.stringify({ appleUser, fullName: payload.fullName, at: now } satisfies Kept));
    } catch {
      // best effort
    }
    return payload;
  }
  const kept = await read();
  if (kept && kept.appleUser === appleUser && hasName(kept.fullName) && now - kept.at < KEEP_MS) return { ...payload, fullName: kept.fullName };
  return payload;
}
