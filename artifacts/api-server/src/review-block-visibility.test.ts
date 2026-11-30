import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { inArray, or } from "drizzle-orm";
import { db, pool, userBlocks, userReviews, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";

// A block hides a person's reviews everywhere, not only on their own profile: a review they wrote about a third
// party must disappear (with its share of the count and average) for the other side of the block, in both directions.

const UNIQUE = `rvb-${Date.now()}`;
const PASSWORD = "Reviews!42";
const userIds: number[] = [];
let baseUrl: string;
let closeServer: () => Promise<void>;
let counter = 0;

async function makeUser(label: string) {
  const n = ++counter;
  const [row] = await db
    .insert(users)
    .values({ username: `${UNIQUE}-${label}`, password: await hashPassword(PASSWORD), emailVerified: true, handle: `${UNIQUE}h${n}`, displayName: `Name ${label}`, referralCode: `${UNIQUE}r${n}` })
    .returning();
  userIds.push(row.id);
  return row;
}

async function signIn(user: { username: string }) {
  await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
  const client = new Client(baseUrl);
  assert.equal((await client.post("/api/login", { username: user.username, password: PASSWORD })).status, 200);
  await client.fetchCsrfToken();
  return client;
}

before(async () => {
  ({ baseUrl, close: closeServer } = await startApp());
});

after(async () => {
  try {
    if (userIds.length) {
      await db.delete(userReviews).where(or(inArray(userReviews.reviewerId, userIds), inArray(userReviews.reviewedUserId, userIds)));
      await db.delete(userBlocks).where(or(inArray(userBlocks.blockerId, userIds), inArray(userBlocks.blockedId, userIds)));
      await db.delete(users).where(inArray(users.id, userIds));
    }
    await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
  } finally {
    await closeServer?.();
    await pool.end();
  }
});

type Surfaces = { listed: string[]; listedByReputation: string[]; publicCount: number; publicAverage: number | null; profileCount: number };

async function surfaces(client: Client, target: { id: number; username: string }): Promise<Surfaces> {
  const list = (await (await client.get(`/api/users/username/${encodeURIComponent(target.username)}/reviews`)).json()) as { comment: string }[];
  const reputation = (await (await client.get(`/api/users/${target.id}/reputation`)).json()) as { reviews: { comment: string }[] };
  const publicProfile = (await (await client.get(`/api/users/${target.id}/public-profile`)).json()) as { reviewCount: number; averageRating: number | null };
  const profile = (await (await client.get(`/api/users/username/${encodeURIComponent(target.username)}`)).json()) as { reviewCount: number };
  return {
    listed: list.map((r) => r.comment).sort(),
    listedByReputation: reputation.reviews.map((r) => r.comment).sort(),
    publicCount: publicProfile.reviewCount,
    publicAverage: publicProfile.averageRating,
    profileCount: profile.reviewCount,
  };
}

test("a blocked reviewer's reviews of a third party vanish for the other side, in both directions, and return on unblock", async () => {
  const viewer = await makeUser("viewer");
  const reviewer = await makeUser("reviewer");
  const friend = await makeUser("friend");
  const target = await makeUser("target");
  await db.insert(userReviews).values([
    { reviewerId: reviewer.id, reviewedUserId: target.id, rating: 1, comment: "from-reviewer" },
    { reviewerId: friend.id, reviewedUserId: target.id, rating: 5, comment: "from-friend" },
  ]);
  const client = await signIn(viewer);

  const before = await surfaces(client, target);
  assert.deepEqual(before.listed, ["from-friend", "from-reviewer"]);
  assert.equal(before.publicCount, 2);

  // The viewer blocks the reviewer.
  assert.equal((await client.post(`/api/blocks/${reviewer.id}`, {})).status, 201);
  const blocked = await surfaces(client, target);
  assert.deepEqual(blocked.listed, ["from-friend"], "review list");
  assert.deepEqual(blocked.listedByReputation, ["from-friend"], "reputation reviews");
  assert.equal(blocked.publicCount, 1, "public profile count");
  assert.equal(blocked.publicAverage, 5, "public profile average ignores the hidden review");
  assert.equal(blocked.profileCount, 1, "username profile count");

  // Somebody else still sees both: the block is personal.
  const bystander = await makeUser("bystander");
  assert.deepEqual((await surfaces(await signIn(bystander), target)).listed, ["from-friend", "from-reviewer"]);

  // Unblock, then the reviewer blocks the viewer instead: same result, "whoever pressed the button".
  assert.equal((await client.delete(`/api/blocks/${reviewer.id}`)).status, 200);
  assert.deepEqual((await surfaces(client, target)).listed, ["from-friend", "from-reviewer"], "back after unblock");
  await db.insert(userBlocks).values({ blockerId: reviewer.id, blockedId: viewer.id });
  const reverse = await surfaces(client, target);
  assert.deepEqual(reverse.listed, ["from-friend"], "reviewer blocked the viewer");
  assert.equal(reverse.publicCount, 1);
});
