import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import {
  cleanupOwnerReturnFixture, completeReturnWithReview, countFixtureRecords,
  expectPostReturnActivity, openInbox, suppressReturnReminderChecks,
  type FixtureRecordCounts, type OwnerReturnFixture,
} from "./owner-return-helpers";

// What a person sees for a 5xx (api-server/src/friendly-errors.ts and the clients' friendly-error.ts).
const SHIELDED_SERVER_ERROR = /Something went wrong on our side\. Please try again in a moment\. \(Reference: SS-[0-9A-F]{8}\)/;

// These tests share one E2E API fixture registry and intentionally inject
// cleanup failures; a parallel setup can observe another test's injected failure.
test.describe.configure({ mode: "serial" });

test("failed fixture setup rolls back every inserted record", async ({
  request,
}) => {
  const fixtureResponse = await request.post(
    "/api/e2e/owner-return-fixture",
    {
      headers: {
        "x-e2e-simulate-failure": "owner-return-fixture-setup",
      },
    },
  );

  expect(fixtureResponse.status()).toBe(500);
  const failure = (await fixtureResponse.json()) as {
    code: string;
    referenceId: string;
    fixtureId: string;
    remaining: FixtureRecordCounts;
  };
  // A 5xx is shielded (friendly-errors.ts): the body is kept only because it carries a code, and it gains a support reference id.
  expect(failure.code).toBe("E2E_FIXTURE_SETUP_FAILED");
  expect(failure.referenceId).toMatch(/^SS-[0-9A-F]{8}$/);
  expect(failure.fixtureId).toMatch(/^[a-f0-9]{16}$/);
  expect(failure.remaining).toEqual({
    users: 0,
    items: 0,
    requests: 0,
    shareCoinRewards: 0,
    reputationRewards: 0,
    achievements: 0,
    reviews: 0,
    notifications: 0,
  });
});

test("parallel setups retain committed unregistered records and clean up independently", async ({
  request,
}) => {
  const barrierId = randomBytes(8).toString("hex");
  const firstSetup = request.post("/api/e2e/owner-return-fixture", {
    headers: { "x-e2e-setup-barrier": barrierId },
  });
  let first: OwnerReturnFixture | undefined;
  let second: OwnerReturnFixture | undefined;
  try {
    await expect.poll(async () => {
      const status = await request.post("/api/e2e/owner-return-fixture/setup-barrier", {
        data: { barrierId },
      });
      return status.status();
    }).toBe(200);
    const pausedResponse = await request.post("/api/e2e/owner-return-fixture/setup-barrier", {
      data: { barrierId },
    });
    const paused = (await pausedResponse.json()) as OwnerReturnFixture;
    const pausedBefore = await countFixtureRecords(request, paused);
    expect(pausedBefore).toMatchObject({ users: 2, items: 1, requests: 1 });

    // This setup's orphan scan runs while the first fixture is committed but
    // absent from the active registry. No timing-based race is required.
    const secondResponse = await request.post("/api/e2e/owner-return-fixture");
    expect(secondResponse.ok()).toBe(true);
    second = (await secondResponse.json()) as OwnerReturnFixture;
    expect(await countFixtureRecords(request, paused)).toEqual(pausedBefore);
    const secondBefore = await countFixtureRecords(request, second);
    expect(secondBefore).toMatchObject({ users: 2, items: 1, requests: 1 });

    const release = await request.post("/api/e2e/owner-return-fixture/setup-barrier", {
      data: { barrierId, action: "release" },
    });
    expect(release.ok()).toBe(true);
    const firstResponse = await firstSetup;
    expect(firstResponse.ok()).toBe(true);
    first = (await firstResponse.json()) as OwnerReturnFixture;
    expect(first).toMatchObject(paused);
    for (const fixture of [first, second]) {
      for (const credentials of [fixture.owner, fixture.borrower]) {
        const login = await request.post("/api/login", { data: credentials });
        expect(login.ok()).toBe(true);
      }
    }
    await cleanupOwnerReturnFixture(request, first.fixtureId);
    expect(await countFixtureRecords(request, second)).toEqual(secondBefore);
    await cleanupOwnerReturnFixture(request, second.fixtureId);
    expect(await countFixtureRecords(request, first)).toMatchObject({
      users: 0, items: 0, requests: 0,
    });
    first = undefined;
    second = undefined;
  } finally {
    await request.post("/api/e2e/owner-return-fixture/setup-barrier", {
      data: { barrierId, action: "release" },
    });
    const firstResponse = await firstSetup;
    if (!first && firstResponse.ok()) {
      first = (await firstResponse.json()) as OwnerReturnFixture;
    }
    // Idempotent recovery also handles an assertion failing after one cleanup.
    for (const fixture of [first, second]) {
      if (fixture) {
        const cleanup = await request.post("/api/e2e/owner-return-fixture/cleanup", {
          data: { fixtureId: fixture.fixtureId },
        });
        expect(cleanup.ok()).toBe(true);
      }
    }
  }
});

test("failed orphan cleanup rolls back and the next setup retries without deleting active fixtures", async ({
  request,
}) => {
  const activeResponses = await Promise.all([
    request.post("/api/e2e/owner-return-fixture"),
    request.post("/api/e2e/owner-return-fixture"),
  ]);
  for (const response of activeResponses) expect(response.ok()).toBe(true);
  const active = await Promise.all(
    activeResponses.map((response) => response.json() as Promise<OwnerReturnFixture>),
  );
  let retried: OwnerReturnFixture | undefined;

  try {
    // Deliberately leave one fixture untracked to represent a previous interrupted run.
    const orphanResponse = await request.post("/api/e2e/owner-return-fixture", {
      headers: { "x-e2e-simulate-failure": "owner-return-fixture-orphan" },
    });
    expect(orphanResponse.ok()).toBe(true);
    const orphan = (await orphanResponse.json()) as OwnerReturnFixture;

    const failedCleanup = await request.post("/api/e2e/owner-return-fixture", {
      headers: { "x-e2e-simulate-failure": "owner-return-orphan-cleanup" },
    });
    expect(failedCleanup.status()).toBe(500);

    // Deletions inside the failed transaction must have rolled back.
    const orphanLogin = await request.post("/api/login", {
      data: orphan.owner,
    });
    expect(orphanLogin.ok()).toBe(true);

    const retryResponse = await request.post("/api/e2e/owner-return-fixture");
    expect(retryResponse.ok()).toBe(true);
    retried = (await retryResponse.json()) as OwnerReturnFixture;

    const removedOrphanLogin = await request.post("/api/login", {
      data: orphan.owner,
    });
    expect(removedOrphanLogin.ok()).toBe(false);
    for (const fixture of active) {
      const activeLogin = await request.post("/api/login", {
        data: fixture.owner,
      });
      expect(activeLogin.ok()).toBe(true);
    }
  } finally {
    // If an assertion fails before retry, a later setup still clears the orphan.
    if (!retried) {
      const recovery = await request.post("/api/e2e/owner-return-fixture");
      if (recovery.ok()) retried = (await recovery.json()) as OwnerReturnFixture;
    }
    if (retried) await cleanupOwnerReturnFixture(request, retried.fixtureId);
    for (const fixture of active) {
      await cleanupOwnerReturnFixture(request, fixture.fixtureId);
    }
  }
});

test("next setup removes an interrupted completed return's rewards without touching active rewards", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await suppressReturnReminderChecks(page);
  const activeResponse = await page.request.post("/api/e2e/owner-return-fixture");
  expect(activeResponse.ok()).toBe(true);
  const active = (await activeResponse.json()) as OwnerReturnFixture;
  let replacement: OwnerReturnFixture | undefined;
  let orphan: OwnerReturnFixture | undefined;

  try {
    const orphanResponse = await page.request.post("/api/e2e/owner-return-fixture", {
      headers: { "x-e2e-simulate-failure": "owner-return-fixture-orphan" },
    });
    expect(orphanResponse.ok()).toBe(true);
    orphan = (await orphanResponse.json()) as OwnerReturnFixture;

    await completeReturnWithReview(page, orphan);
    await completeReturnWithReview(page, active);
    expectPostReturnActivity(await countFixtureRecords(page.request, orphan));
    const activeBefore = await countFixtureRecords(page.request, active);
    expectPostReturnActivity(activeBefore);

    // A fresh setup runs orphan cleanup; the completed orphan was never in the
    // registry, while the active completed fixture still is.
    const nextSetup = await page.request.post("/api/e2e/owner-return-fixture");
    expect(nextSetup.ok()).toBe(true);
    replacement = (await nextSetup.json()) as OwnerReturnFixture;
    expect(await countFixtureRecords(page.request, orphan)).toEqual({
      users: 0,
      items: 0,
      requests: 0,
      shareCoinRewards: 0,
      reputationRewards: 0,
      achievements: 0,
      reviews: 0,
      notifications: 0,
    });
    expect(await countFixtureRecords(page.request, active)).toEqual(activeBefore);
  } finally {
    // If the assertion fails before the next setup, recover the untracked
    // orphan so a later browser run is not contaminated.
    if (orphan && !replacement) {
      const recovery = await page.request.post("/api/e2e/owner-return-fixture");
      if (recovery.ok()) replacement = (await recovery.json()) as OwnerReturnFixture;
    }
    if (replacement) await cleanupOwnerReturnFixture(page.request, replacement.fixtureId);
    await cleanupOwnerReturnFixture(page.request, active.fixtureId);
  }
});

test("borrower sees a failed return request without losing the dialog", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await suppressReturnReminderChecks(page);
  const fixtureResponse = await page.request.post(
    "/api/e2e/owner-return-fixture",
    { data: { flow: "borrower-return" } },
  );
  expect(fixtureResponse.ok()).toBe(true);
  const fixture = (await fixtureResponse.json()) as OwnerReturnFixture;

  try {
    const loginResponse = await page.request.post("/api/login", {
      data: fixture.borrower,
    });
    expect(loginResponse.ok()).toBe(true);

    await page.route(`**/api/requests/${fixture.requestId}/return`, async (route) => {
      await route.continue({
        headers: {
          ...route.request().headers(),
          "x-e2e-simulate-failure": "borrower-return-request",
        },
      });
    });

    await openInbox(page);
    await page.getByRole("button", { name: /Olivia Owner/ }).click();
    await page.getByRole("button", { name: "Return item", exact: true }).last().click();

    const dialog = page.getByRole("dialog", { name: "Return Item" });
    await expect(dialog).toBeVisible();

    const returnRequest = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        request.url().endsWith(`/api/requests/${fixture.requestId}/return`),
    );
    const returnResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/requests/${fixture.requestId}/return`),
    );

    await dialog.getByRole("button", { name: "Return Item" }).click();

    const [request, response] = await Promise.all([returnRequest, returnResponse]);
    expect(request.headers()["x-e2e-simulate-failure"]).toBe(
      "borrower-return-request",
    );
    expect(response.status()).toBe(500);

    await expect(dialog).toBeVisible();
    await expect(page.getByText("Return failed", { exact: true })).toBeVisible();
    // The server's 5xx is shielded: a person sees friendly text and a support reference id, never the raw message.
    await expect(page.locator("ol > li").filter({ hasText: "Return failed" }).getByText(SHIELDED_SERVER_ERROR)).toBeVisible();
    await expect(page.getByText("Return request could not be saved")).toHaveCount(0);
  } finally {
    await cleanupOwnerReturnFixture(page.request, fixture.fixtureId);
  }
});

test("owner completes a return and failed fixture cleanup rolls back before retry", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await suppressReturnReminderChecks(page);
  const fixtureResponse = await page.request.post(
    "/api/e2e/owner-return-fixture",
  );
  expect(fixtureResponse.ok()).toBe(true);
  const fixture = (await fixtureResponse.json()) as OwnerReturnFixture;

  try {
    const loginResponse = await page.request.post("/api/login", {
      data: fixture.owner,
    });
    expect(loginResponse.ok()).toBe(true);

    await openInbox(page);
    await page.getByRole("button", { name: /Ben Borrower/ }).click();
    await page
      .getByRole("button", { name: "Confirm return", exact: true })
      .last()
      .click();

    const returnDialog = page.getByRole("dialog", {
      name: "Confirm Item Return",
    });
    await expect(returnDialog).toBeVisible();

    const confirmationResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/requests/${fixture.requestId}/confirm-return`,
        ),
    );
    const requestsRefresh = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url().includes("/api/requests") &&
        response.ok(),
    );
    const inboxRefresh = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url().includes("/api/inbox") &&
        response.ok(),
    );

    await returnDialog.getByRole("button", { name: "Confirm Return" }).click();

    const [response] = await Promise.all([
      confirmationResponse,
      requestsRefresh,
      inboxRefresh,
    ]);
    expect(response.ok()).toBe(true);

    await expect(returnDialog).toBeHidden();
    await expect(
      page.getByRole("dialog", { name: "Leave a review" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: "How was your experience with Ben?",
      }),
    ).toBeVisible();

    const reviewDialog = page.getByRole("dialog", { name: "Leave a review" });
    const reviewResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/api\/users\/\d+\/reviews$/.test(new URL(response.url()).pathname),
    );
    const reviewedRequestsRefresh = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url().includes("/api/requests") &&
        response.ok(),
    );

    await reviewDialog.locator("button").nth(4).click();
    await reviewDialog.getByRole("button", { name: "Submit review" }).click();

    const [savedReview] = await Promise.all([
      reviewResponse,
      reviewedRequestsRefresh,
    ]);
    expect(savedReview.status()).toBe(201);
    await expect(reviewDialog).toBeHidden();

    const reloadedRequestsResponse = await page.request.get("/api/requests");
    expect(reloadedRequestsResponse.ok()).toBe(true);
    const reloadedRequests = (await reloadedRequestsResponse.json()) as Array<{
      id: number;
      reviewedByCurrentUser: boolean;
    }>;
    expect(
      reloadedRequests.find((request) => request.id === fixture.requestId)
        ?.reviewedByCurrentUser,
    ).toBe(true);

    const failedCleanupResponse = await page.request.post(
      "/api/e2e/owner-return-fixture/cleanup",
      {
        data: { fixtureId: fixture.fixtureId },
        headers: {
          "x-e2e-simulate-failure": "owner-return-fixture-cleanup",
        },
      },
    );
    expect(failedCleanupResponse.status()).toBe(500);
    const failedCleanup = (await failedCleanupResponse.json()) as {
      code: string;
      referenceId: string;
      generated: FixtureRecordCounts;
      remaining: FixtureRecordCounts;
    };
    expect(failedCleanup.code).toBe("E2E_FIXTURE_CLEANUP_FAILED");
    expect(failedCleanup.referenceId).toMatch(/^SS-[0-9A-F]{8}$/);
    expect(failedCleanup.generated.users).toBe(2);
    expect(failedCleanup.generated.items).toBe(1);
    expect(failedCleanup.generated.requests).toBe(1);
    expect(failedCleanup.generated.shareCoinRewards).toBeGreaterThan(0);
    expect(failedCleanup.generated.reputationRewards).toBeGreaterThan(0);
    expect(failedCleanup.generated.achievements).toBeGreaterThan(0);
    expect(failedCleanup.generated.reviews).toBeGreaterThan(0);
    expect(failedCleanup.generated.notifications).toBeGreaterThan(0);
    expect(failedCleanup.remaining).toEqual(failedCleanup.generated);
  } finally {
    await cleanupOwnerReturnFixture(page.request, fixture.fixtureId, {
      expectPostReturnActivity: true,
    });
  }
});

test("confirmed return with a held deposit tells the borrower once that it returned and once that the hold was released", async ({ request }) => {
  test.setTimeout(180_000);
  const fixtureResponse = await request.post("/api/e2e/owner-return-fixture", {
    data: { depositHeld: true },
  });
  expect(fixtureResponse.ok()).toBe(true);
  const fixture = await fixtureResponse.json() as OwnerReturnFixture;
  try {
    expect((await request.post("/api/login", { data: fixture.owner })).ok()).toBe(true);
    const csrfResponse = await request.get("/api/csrf-token");
    expect(csrfResponse.ok()).toBe(true);
    const { csrfToken } = await csrfResponse.json() as { csrfToken: string };
    // APIRequestContext omits Secure CSRF cookies over local HTTP. Forward this
    // isolated fixture's cookie jar explicitly; keep production CSRF unchanged.
    const cookie = (await request.storageState()).cookies
      .map(entry => `${entry.name}=${entry.value}`).join("; ");
    const confirmed = await request.post(`/api/requests/${fixture.requestId}/confirm-return`, {
      headers: { "x-csrf-token": csrfToken, cookie },
      data: { conditionRating: 5, sameCondition: true },
    });
    expect(confirmed.status(), await confirmed.text()).toBe(200);

    // Retrying a completed return must not generate another success alert.
    const retry = await request.post(`/api/requests/${fixture.requestId}/confirm-return`, {
      headers: { "x-csrf-token": csrfToken, cookie },
      data: { conditionRating: 5, sameCondition: true },
    });
    expect(retry.status(), await retry.text()).toBe(200);

    type ReturnNotification = { requestId: number | null; type: string; message: string };
    const returnAlerts = (notifications: ReturnNotification[]) => notifications.filter(notification =>
      notification.requestId === fixture.requestId &&
      ["return_confirmed", "deposit_hold_released"].includes(notification.type),
    );
    const ownerResponse = await request.get("/api/notifications");
    expect(ownerResponse.ok()).toBe(true);
    expect(returnAlerts(await ownerResponse.json())).toHaveLength(0);

    expect((await request.post("/api/login", { data: fixture.borrower })).ok()).toBe(true);
    const borrowerResponse = await request.get("/api/notifications");
    expect(borrowerResponse.ok()).toBe(true);
    const alerts = returnAlerts(await borrowerResponse.json());
    // One notice says the item is back and one says the hold was released; neither repeats the other, and a retry adds none.
    expect(alerts.map(alert => [alert.type, alert.message]).sort()).toEqual([
      ["deposit_hold_released", "$20 deposit hold released. You were not charged."],
      ["return_confirmed", "\"Camping stove\" returned to owner."],
    ]);
  } finally {
    await cleanupOwnerReturnFixture(request, fixture.fixtureId);
  }
});

test("owner sees a failed return confirmation without losing the dialog", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await suppressReturnReminderChecks(page);
  const fixtureResponse = await page.request.post(
    "/api/e2e/owner-return-fixture",
  );
  expect(fixtureResponse.ok()).toBe(true);
  const fixture = (await fixtureResponse.json()) as OwnerReturnFixture;

  try {
    const loginResponse = await page.request.post("/api/login", {
      data: fixture.owner,
    });
    expect(loginResponse.ok()).toBe(true);

    await page.route(
      `**/api/requests/${fixture.requestId}/confirm-return`,
      async (route) => {
        await route.continue({
          headers: {
            ...route.request().headers(),
            "x-e2e-simulate-failure": "owner-return-confirmation",
          },
        });
      },
    );

    await openInbox(page);
    await page.getByRole("button", { name: /Ben Borrower/ }).click();
    await page
      .getByRole("button", { name: "Confirm return", exact: true })
      .last()
      .click();

    const dialog = page.getByRole("dialog", { name: "Confirm Item Return" });
    await expect(dialog).toBeVisible();

    const confirmationRequest = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        request.url().endsWith(
          `/api/requests/${fixture.requestId}/confirm-return`,
        ),
    );
    const confirmationResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/requests/${fixture.requestId}/confirm-return`,
        ),
    );

    await dialog.getByRole("button", { name: "Confirm Return" }).click();

    const [request, response] = await Promise.all([
      confirmationRequest,
      confirmationResponse,
    ]);
    expect(request.headers()["x-e2e-simulate-failure"]).toBe(
      "owner-return-confirmation",
    );
    expect(response.status()).toBe(500);

    await expect(dialog).toBeVisible();
    await expect(
      page.getByText("Confirmation failed", { exact: true }),
    ).toBeVisible();
    await expect(page.locator("ol > li").filter({ hasText: "Confirmation failed" }).getByText(SHIELDED_SERVER_ERROR)).toBeVisible();
    await expect(page.getByText("Return could not be saved")).toHaveCount(0);
  } finally {
    await cleanupOwnerReturnFixture(page.request, fixture.fixtureId);
  }
});