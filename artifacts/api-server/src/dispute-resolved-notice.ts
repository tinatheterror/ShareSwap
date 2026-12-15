import { db, notifications } from "@workspace/db";
import { sendPushToUser } from "./push-notifications";

/**
 * An admin resolved a return dispute in the borrower's favour: the deposit was released, no claim was upheld. Both people get the in-app
 * notification and, after it is written, a push with the same words through the "requests" category (so each person's settings apply).
 * The push never throws: the notification is what counts.
 */
export async function notifyReturnDisputeResolved(
  args: { borrowerId: number; ownerId: number; itemId: number; itemName: string; requestId: number },
  push: typeof sendPushToUser = sendPushToUser,
): Promise<void> {
  const { borrowerId, ownerId, itemId, itemName, requestId } = args;
  const short = itemName.length > 20 ? itemName.slice(0, 20) + "…" : itemName;
  const rows = [
    { userId: borrowerId, otherId: ownerId, message: `"${short}" return reviewed. No claim was upheld; you were not charged.` },
    { userId: ownerId, otherId: borrowerId, message: `"${short}" return reviewed. No claim was upheld; the borrower's hold was released.` },
  ];
  await db.insert(notifications).values(rows.map((r) => ({ userId: r.userId, type: "dispute_resolved", title: "Dispute Resolved", message: r.message, itemId, requestId })));
  await Promise.all(rows.map((r) =>
    Promise.resolve(push(r.userId, { title: "Dispute Resolved", body: r.message, data: { screen: "chat", chatUserId: r.otherId, requestId, itemId } }, "requests")).catch(() => {}),
  ));
}
