import { test } from "node:test";
import assert from "node:assert/strict";
import { supportInbox, validateSupportMessage, SUPPORT_MESSAGE_MAX } from "./support-contact";

test("a complete message is accepted and trimmed", () => {
  const r = validateSupportMessage({ name: " Sam ", email: " sam@example.com ", message: " Hello there " });
  assert.deepEqual(r, { ok: true, value: { name: "Sam", email: "sam@example.com", message: "Hello there" } });
});

test("a missing name, a bad address, an empty or too long message are refused", () => {
  assert.equal(validateSupportMessage({ email: "a@b.co", message: "Hello there" }).ok, false);
  assert.equal(validateSupportMessage({ name: "S", email: "not-an-email", message: "Hello there" }).ok, false);
  assert.equal(validateSupportMessage({ name: "S", email: "a@b.co", message: "  " }).ok, false);
  assert.equal(validateSupportMessage({ name: "S", email: "a@b.co", message: "x".repeat(SUPPORT_MESSAGE_MAX + 1) }).ok, false);
  assert.equal(validateSupportMessage(undefined).ok, false);
});

test("messages go to the admin inbox when set, otherwise to the support address", () => {
  assert.equal(supportInbox({ MODERATION_EMAIL: "me@example.com", EMAIL_FROM: "support@shareswap.app" } as any), "me@example.com");
  assert.equal(supportInbox({ EMAIL_FROM: "help@shareswap.app" } as any), "help@shareswap.app");
  assert.equal(supportInbox({} as any), "support@shareswap.app");
});
