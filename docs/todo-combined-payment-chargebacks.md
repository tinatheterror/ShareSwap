# TODO: chargebacks on the combined rental payment

Opened 2026-11-27. Not a launch blocker for test data; look at it before real members rent with a charged deposit.

## What changed

A rental whose deposit is **charged** (not held) is now one card payment: rental + deposit + processing fee. The owner's held
payout row (`rental_payouts.stripe_payment_intent_id`) and the request's `deposit_payment_intent_id` both point at that one
PaymentIntent. Before, they pointed at two different PaymentIntents (a bare deposit, and rental + fee).

## The gap

Chargeback handling looks a payment up by PaymentIntent id and tries the **rental payout first**, then the deposit
(`findDisputeContext` in `artifacts/api-server/src/platform-disputes.ts`). For the combined payment the payout lookup now always wins.

Before, a chargeback on the deposit PaymentIntent was matched through the deposit side, which is the path that sets up the
claim-award accounting (the dispute liability that matches each payment to its own claim award, see `chargeback-policy.ts` and
`dispute-webhook.ts`). For the combined payment, a chargeback after a claim award may be classified as a rental-payment dispute
instead of a deposit dispute, so the liability split between the rental and the deposit/claim award could be wrong.

It only matters when all of these hold: a charged-deposit rental, a claim award taken from the deposit, and then a chargeback on
that payment. It does not affect cancellations, returns or claim settlement, which refund by `metadata.depositAmount`.

This note comes from the workstream that built the combined payment; the exact effect on the liability numbers has not been
tested.

## What to do

1. Decide how a chargeback on a combined payment should split: the rental part (owner payout and fee) versus the deposit part
   (claim award). The payment's metadata already records `depositAmount`, `rentalAmountCharged` and `processingFee`.
2. Make `findDisputeContext` (and whatever reads its result) distinguish the two roles of the same PaymentIntent instead of
   returning on the first match.
3. Add a test: a charged-deposit rental with a claim award, then a chargeback on the combined payment; assert the liability matches
   the award for the deposit portion and the payout for the rental portion.
