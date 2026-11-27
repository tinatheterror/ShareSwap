import { eq } from "drizzle-orm";
import { db, itemRequests } from "@workspace/db";

/** Anything with the test client's `post` (see auth-test-client.ts and the per-file clients). */
export interface HandoffTestClient {
  post(path: string, body?: unknown): Promise<any>;
}

/** Completes a handoff the only way there is: the requester enters the code the owner shows (POST /verify-pin). */
export async function enterHandoffCode(requester: HandoffTestClient, requestId: number, pin?: string) {
  const [row] = await db.select({ pin: itemRequests.handoffPin }).from(itemRequests).where(eq(itemRequests.id, requestId));
  const code = pin ?? row?.pin;
  if (!code) throw new Error(`request ${requestId} has no handoff code`);
  return requester.post(`/api/requests/${requestId}/verify-pin`, { pin: code });
}
