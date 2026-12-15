import assert from "node:assert/strict";
import test from "node:test";
import { compactNotificationCopy, notificationCopyLimits } from "./notification-copy";

test("serious overdue owner copy fits the mobile notification card", () => {
  const copy = compactNotificationCopy({
    title: "Serious overdue: 101d",
    message: '"Brown Suede Clogs" is seriously overdue with Tina L.. Please coordinate an immediate return.',
  });

  assert.equal(copy.title, "Serious overdue: 101d - Get Your Item Back");
  assert.equal(copy.message, '"Brown Suede Clogs" with Tina L. Arrange return.');
  assert.ok(copy.message.length <= notificationCopyLimits.body);
  assert.doesNotMatch(copy.message, /…|\.\.\./);
});

test("a long dynamic notification is never cut mid-sentence: whole sentences are kept, with no ellipsis", () => {
  const long = "A very long dynamic notification body that cannot fit inside the compact mobile notification card without truncation.";
  const one = compactNotificationCopy({ title: "Deposit authorization needs attention", message: long });
  assert.ok(one.title.length <= notificationCopyLimits.title);
  assert.equal(one.message, long, "a single long sentence is shown whole, not cut");
  assert.doesNotMatch(`${one.title}${one.message}`, /…|\.\.\./);

  // Two sentences that do not fit together: the second is dropped whole, never cut.
  const two = compactNotificationCopy({ title: "Update", message: "Your request was updated by the owner. Please open the chat to see what changed and reply." });
  assert.equal(two.message, "Your request was updated by the owner.");
  const three = compactNotificationCopy({ title: "Update", message: "Owner replied. Open the chat to read it. Thanks for sharing!" });
  assert.equal(three.message, "Owner replied. Open the chat to read it.");
});

test("renames existing trust score notifications", () => {
  const copy = compactNotificationCopy({
    title: "Trust score already updated",
    message: "The serious overdue penalty was already applied.",
  });

  assert.equal(copy.title, "Trust score update");
});

test("combined return notice preserves deposit release even with a long item name", () => {
  for (const name of ["Hermes scarf", "Camping stove", "A very long item name that must be shortened"]) {
    const copy = compactNotificationCopy({
      title: "Return Confirmed",
      message: `"${name}" returned to owner. Deposit hold released.`,
    });
    assert.equal(copy.title, "Return Confirmed");
    assert.match(copy.message, /returned\. Hold released\.$/);
    assert.ok(copy.message.length <= notificationCopyLimits.body);
  }
});

test("in-person return notice does not gain a deposit release claim", () => {
  const copy = compactNotificationCopy({
    title: "Return Confirmed",
    message: '"Camping stove" returned to owner.',
  });
  assert.equal(copy.message, '"Camping stove" returned to owner.');
});

test("pending return copy keeps both the release and pending state visible", () => {
  for (const name of ["Camping stove", "A very long item name that must be shortened"]) {
    const copy = compactNotificationCopy({
      title: "Deposit hold released",
      message: `"${name}" — deposit hold released; return confirmation is pending while we finish updating your request.`,
    });
    assert.match(copy.message, /Hold released\. Return pending:/);
    assert.ok(copy.message.length <= notificationCopyLimits.body);
  }
});

test("partially released return copy does not imply the entire deposit was released", () => {
  const copy = compactNotificationCopy({
    title: "Deposit Release Pending",
    message: '"A very long item name that must be shortened" — part of the deposit hold was released; return confirmation is pending while we release the rest.',
  });
  assert.match(copy.message, /^Partial release; return pending:/);
  assert.ok(copy.message.length <= notificationCopyLimits.body);
  assert.doesNotMatch(copy.message, /Hold released/);
});

test("renames existing overdue notifications by recipient role", () => {
  assert.equal(
    compactNotificationCopy({
      title: "Return overdue",
      message: '"Jeans" is overdue. Arrange return or request an extension.',
    }).title,
    "Overdue - Return Item to Owner",
  );
  assert.equal(
    compactNotificationCopy({
      title: "Return overdue",
      message: '"Jeans" remains overdue.',
    }).title,
    "Overdue - Get Your Item Back",
  );
  assert.equal(
    compactNotificationCopy({
      title: "Return overdue by 9d",
      message: '"Jeans" is 9 days overdue with Tina. Please arrange its return.',
    }).title,
    "9d Overdue - Get Your Item Back",
  );
  assert.equal(
    compactNotificationCopy({
      title: "Serious overdue: 15d",
      message: '"Jeans" is seriously overdue. Return it to Sam immediately.',
    }).title,
    "Serious overdue: 15d - Return to Owner",
  );
});
test("charge, refund and hold-release notices keep their full wording", () => {
  const body = "A claim was opened for your Tineco vacuum mop. Your $105 deposit was charged to your card while the claim is reviewed and may be refunded depending on the outcome.";
  const copy = compactNotificationCopy({ type: "security_deposit_charged", title: "Claim opened — deposit charged", message: body });
  assert.equal(copy.message, body);
  assert.equal(copy.title, "Claim opened — deposit charged");
});

test("a badge notice is never cut mid-sentence (the Weekly Warrior notice used to end 'Completed 3 transactions in a.')", () => {
  const weekly = compactNotificationCopy({
    type: "badge_earned", title: "🏅 Badge Unlocked: Weekly Warrior",
    message: "+1 ShareCoin earned. Completed 3 transactions in a single week — on a roll!",
  });
  assert.equal(weekly.message, "+1 ShareCoin earned. Completed 3 transactions in a single week.");

  const descriptions = [
    "You completed your first transaction on ShareSwap!",
    "Maintained a 4.8+ star rating across 5+ reviews — consistently excellent.",
    "One of the founding members of the ShareSwap community — thank you for being here early!",
    "Stepped up when a neighbour needed something urgently — thank you!",
    "Completed a transaction with a user who joined in the last 30 days — welcome them warmly!",
    "Reached 500 trust score and lent 20+ items — a true legend of the community.",
  ];
  for (const d of descriptions) {
    const copy = compactNotificationCopy({ type: "badge_earned", title: "🏅 Badge Unlocked: X", message: `+1 ShareCoin earned. ${d}` });
    assert.ok(copy.message.startsWith("+1 ShareCoin earned. "), d);
    assert.match(copy.message, /[.!?]$/, d);
    const sentence = copy.message.slice("+1 ShareCoin earned. ".length);
    assert.ok(d.startsWith(sentence.replace(/\.$/, "")) || d.startsWith(sentence), `the description is whole, not cut: ${copy.message}`);
    assert.ok(copy.message.length <= 90, copy.message);
  }
});

test("compacting is idempotent for the new badge and long-sentence results", () => {
  const once = compactNotificationCopy({ type: "badge_earned", title: "🏅 Badge Unlocked: Weekly Warrior", message: "+1 ShareCoin earned. Completed 3 transactions in a single week — on a roll!" });
  assert.equal(compactNotificationCopy(once).message, once.message);
});
