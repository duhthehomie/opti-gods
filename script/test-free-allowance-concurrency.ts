import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "../server/db";
import { storage } from "../server/storage";
import { nativeTweakTickets, performanceTweakAllowance, users } from "../shared/schema";
import { FREE_NATIVE_TWEAK_LIMIT, selectBestInstantTweaks } from "../shared/native-tweak-ids";

async function cleanup(userId: string) {
  await db.delete(nativeTweakTickets).where(eq(nativeTweakTickets.discordUserId, userId));
  await db.delete(performanceTweakAllowance).where(eq(performanceTweakAllowance.discordUserId, userId));
  await db.delete(users).where(eq(users.discordId, userId));
}

async function main() {
  const candidates = [
    "Win32PrioritySeparation", "GameModeTweaks", "SetResponsiveness",
    "NetworkThrottling", "DisableNagle", "InputLagTCP", "EnableHAGS",
    "DisableGameDVR", "DisablePointerPrecision", "DisableFastStartup",
    "DisableNDU", "SysVisualBestPerf",
    "DisableTelemetry", "SysHibernateOff", "SetDNSPriority",
  ];
  const partiallyUsed = new Set(candidates.slice(0, 7));
  const proAfterPartialUse = selectBestInstantTweaks(candidates, partiallyUsed, 0, true);
  assert.equal(proAfterPartialUse.ids.length, 15, "Pro must receive all 15 ranked compatible IDs despite prior free usage");
  assert.equal(proAfterPartialUse.requestedCount, 15);
  const fullyUsed = new Set(candidates);
  const proAfterFullUse = selectBestInstantTweaks(candidates, fullyUsed, 0, true);
  assert.equal(proAfterFullUse.ids.length, 15, "Pro must not be filtered by a fully exhausted free ledger");
  const freeAfterPartialUse = selectBestInstantTweaks(candidates, partiallyUsed, 8, false);
  assert.deepEqual(freeAfterPartialUse.ids, candidates.slice(7, 15), "Free selection must exclude charged IDs and remain ranked");

  const userId = `allowance-race-${randomUUID()}`;
  const duplicateUserId = `allowance-duplicate-${randomUUID()}`;
  const lifecycleUserId = `allowance-lifecycle-${randomUUID()}`;
  const reconcileUserId = `allowance-reconcile-${randomUUID()}`;

  try {
    await db.insert(users).values([
      { discordId: userId, username: "allowance-concurrency-test" },
      { discordId: duplicateUserId, username: "allowance-duplicate-test" },
      { discordId: lifecycleUserId, username: "allowance-lifecycle-test" },
      { discordId: reconcileUserId, username: "allowance-reconcile-test" },
    ]);

    // Exceed the configured active-tweak quota by one simultaneous request.
    // The storage layer is the authoritative quota boundary used by the API.
    const attempts = Array.from({ length: FREE_NATIVE_TWEAK_LIMIT + 1 }, (_, index) => ({
      tweakId: `ConcurrencyTweak${index + 1}`,
      key: randomUUID().replaceAll("-", ""),
    }));
    const issued = await Promise.allSettled(
      attempts.map(({ tweakId, key }) =>
        storage.authorizeNativeTweakTicket(userId, tweakId, key, true)
          .then(result => ({ ...result, tweakId })),
      ),
    );

    const accepted = issued
      .filter((result): result is PromiseFulfilledResult<{ ticket: string; reused: boolean; tweakId: string }> => result.status === "fulfilled")
      .map(result => result.value);
    const rejected = issued.filter(result => result.status === "rejected");

    if (accepted.length !== 15) {
      console.error(rejected.map(result => String((result as PromiseRejectedResult).reason)));
    }
    assert.equal(accepted.length, FREE_NATIVE_TWEAK_LIMIT, `exactly ${FREE_NATIVE_TWEAK_LIMIT} simultaneous unique requests must be accepted`);
    assert.equal(rejected.length, 1, `the request above the ${FREE_NATIVE_TWEAK_LIMIT}-tweak limit must be rejected`);
    assert.match(String((rejected[0] as PromiseRejectedResult).reason), /FREE_ALLOWANCE_EXHAUSTED/);

    // Simulate the trusted native executor consuming and successfully
    // finalizing every accepted ticket.
    const consumed = await Promise.all(
      accepted.map(({ ticket, tweakId }) => storage.consumeNativeTweakTicket(userId, ticket, tweakId)),
    );
    assert.ok(consumed.every(Boolean), "all reserved tickets must consume exactly once");

    const finalized = await Promise.all(
      accepted.map(({ ticket }, index) =>
        storage.finalizeNativeTweakTicket(
          userId,
          ticket,
          consumed[index]!.resultSecret,
          true,
          accepted[index]!.tweakId,
        ),
      ),
    );
    assert.ok(finalized.every(result => result.ok && result.status === "success"));

    const status = await storage.getPerformanceAllowance(userId);
    assert.deepEqual(status, { used: FREE_NATIVE_TWEAK_LIMIT, remaining: 0 });

    await assert.rejects(
      storage.authorizeNativeTweakTicket(
        userId,
        "ConcurrencyOverflowTweak",
        randomUUID().replaceAll("-", ""),
        true,
      ),
      /FREE_ALLOWANCE_EXHAUSTED/,
    );
    assert.equal(await storage.releasePerformanceTweak(userId, accepted[0]!.tweakId), true);
    assert.deepEqual(await storage.getPerformanceAllowance(userId), { used: FREE_NATIVE_TWEAK_LIMIT - 1, remaining: 1 });
    const reusable = await storage.authorizeNativeTweakTicket(
      userId,
      "ConcurrencyOverflowTweak",
      randomUUID().replaceAll("-", ""),
      true,
    );
    assert.ok(reusable.ticket, "a released free slot must be reusable for a different tweak");

    // Repeated simultaneous clicks for the same operation must all resolve to
    // one ticket and one reserved credit, never sibling executable tickets.
    const duplicateKey = randomUUID().replaceAll("-", "");
    const duplicates = await Promise.all(
      Array.from({ length: 15 }, () =>
        storage.authorizeNativeTweakTicket(
          duplicateUserId,
          "ConcurrencySameTweak",
          duplicateKey,
          true,
        ),
      ),
    );
    assert.equal(new Set(duplicates.map(result => result.ticket)).size, 1);
    assert.deepEqual(await storage.getPerformanceAllowance(duplicateUserId), { used: 1, remaining: FREE_NATIVE_TWEAK_LIMIT - 1 });

    // Expiry cleanup and consumption share the account lock. Even with an
    // artificially stale reservation, exactly one operation wins: cleanup
    // invalidates execution, or consumption protects the begun execution.
    const cleanupKey = randomUUID().replaceAll("-", "");
    const cleanupTicket = await storage.authorizeNativeTweakTicket(
      lifecycleUserId, "CleanupRaceTweak", cleanupKey, true,
    );
    await db.update(performanceTweakAllowance)
      .set({ reservedAt: sql`now() - interval '16 minutes'` })
      .where(and(
        eq(performanceTweakAllowance.discordUserId, lifecycleUserId),
        eq(performanceTweakAllowance.tweakId, "CleanupRaceTweak"),
      ));
    const [cleanupResult, cleanupConsume] = await Promise.all([
      storage.reclaimExpiredPerformanceReservations(lifecycleUserId),
      storage.consumeNativeTweakTicket(lifecycleUserId, cleanupTicket.ticket, "CleanupRaceTweak"),
    ]);
    void cleanupResult;
    if (cleanupConsume) {
      assert.deepEqual(await storage.getPerformanceAllowance(lifecycleUserId), { used: 1, remaining: FREE_NATIVE_TWEAK_LIMIT - 1 });
      const protectedResult = await storage.finalizeNativeTweakTicket(
        lifecycleUserId, cleanupTicket.ticket, cleanupConsume.resultSecret, true, "CleanupRaceTweak",
      );
      assert.deepEqual(protectedResult, { ok: true, status: "success" });
    } else {
      assert.deepEqual(await storage.getPerformanceAllowance(lifecycleUserId), { used: 0, remaining: FREE_NATIVE_TWEAK_LIMIT });
    }

    // Once consume marks execution begun, cancellation must not release the
    // reservation. Repeated cancellation remains safely false.
    const cancellation = await storage.authorizeNativeTweakTicket(
      lifecycleUserId, "CancellationRaceTweak", randomUUID().replaceAll("-", ""), true,
    );
    const cancellationConsume = await storage.consumeNativeTweakTicket(
      lifecycleUserId, cancellation.ticket, "CancellationRaceTweak",
    );
    assert.ok(cancellationConsume);
    const cancellations = await Promise.all([
      storage.cancelNativeTweakTicket(lifecycleUserId, cancellation.ticket),
      storage.cancelNativeTweakTicket(lifecycleUserId, cancellation.ticket),
    ]);
    assert.deepEqual(cancellations, [false, false]);
    assert.equal(
      (await storage.getConsumedPerformanceTweakIds(lifecycleUserId)).includes("CancellationRaceTweak"),
      true,
    );

    // Detector-confirmed entries reconcile into the same server-authoritative
    // ledger even though native execution was skipped.
    const confirmedIds = Array.from({ length: FREE_NATIVE_TWEAK_LIMIT }, (_, index) => `ConfirmedTweak${index + 1}`);
    const confirmedResults = await Promise.all(
      confirmedIds.map(id => storage.reconcileConfirmedPerformanceTweak(reconcileUserId, id)),
    );
    assert.equal(confirmedResults.filter(result => result === "consumed").length, FREE_NATIVE_TWEAK_LIMIT);
    assert.deepEqual(await storage.getPerformanceAllowance(reconcileUserId), { used: FREE_NATIVE_TWEAK_LIMIT, remaining: 0 });
    assert.equal(
      await storage.reconcileConfirmedPerformanceTweak(reconcileUserId, `ConfirmedTweak${FREE_NATIVE_TWEAK_LIMIT + 1}`),
      "full",
    );
    assert.equal(await storage.releasePerformanceTweak(reconcileUserId, confirmedIds[0]!), true);
    assert.deepEqual(await storage.getPerformanceAllowance(reconcileUserId), { used: FREE_NATIVE_TWEAK_LIMIT - 1, remaining: 1 });
    assert.equal(
      await storage.reconcileConfirmedPerformanceTweak(reconcileUserId, `ConfirmedTweak${FREE_NATIVE_TWEAK_LIMIT + 1}`),
      "consumed",
    );
    assert.deepEqual(await storage.getPerformanceAllowance(reconcileUserId), { used: FREE_NATIVE_TWEAK_LIMIT, remaining: 0 });

    // Competing success/failure reports are one-shot. Repeating the winning
    // result is idempotent; the opposite result can never overwrite it.
    const [successResult, failureResult] = await Promise.all([
      storage.finalizeNativeTweakTicket(
        lifecycleUserId, cancellation.ticket, cancellationConsume!.resultSecret, true, "CancellationRaceTweak",
      ),
      storage.finalizeNativeTweakTicket(
        lifecycleUserId, cancellation.ticket, cancellationConsume!.resultSecret, false, "CancellationRaceTweak",
      ),
    ]);
    const winner = successResult.ok ? "success" : "failure";
    assert.equal(successResult.status, failureResult.status);
    assert.equal(successResult.status, winner);
    assert.equal(successResult.ok, winner === "success");
    assert.equal(failureResult.ok, winner === "failure");
    assert.deepEqual(
      await storage.finalizeNativeTweakTicket(
        lifecycleUserId,
        cancellation.ticket,
        cancellationConsume!.resultSecret,
        winner === "success",
        "CancellationRaceTweak",
      ),
      { ok: true, status: winner },
    );
    assert.deepEqual(
      await storage.finalizeNativeTweakTicket(
        lifecycleUserId,
        cancellation.ticket,
        cancellationConsume!.resultSecret,
        winner !== "success",
        "CancellationRaceTweak",
      ),
      { ok: false, status: winner },
    );

    console.log(`PASS: ${FREE_NATIVE_TWEAK_LIMIT + 1} simultaneous unique clicks accepted exactly ${FREE_NATIVE_TWEAK_LIMIT} and rejected 1.`);
    console.log(`PASS: successful finalization filled exactly ${FREE_NATIVE_TWEAK_LIMIT} active free slots.`);
    console.log("PASS: 15 duplicate simultaneous clicks produced one ticket and one reservation.");
    console.log("PASS: cleanup and consumption cannot invalidate a begun execution.");
    console.log("PASS: cancellation cannot release a begun execution.");
    console.log("PASS: finalization is one-shot and repeated winning results are idempotent.");
    console.log("PASS: Undo releases an active slot for a different tweak.");
    console.log("PASS: detector-confirmed entries fill the active allowance and Undo makes one slot reusable.");
  } finally {
    await cleanup(userId);
    await cleanup(duplicateUserId);
    await cleanup(lifecycleUserId);
    await cleanup(reconcileUserId);
    await pool.end();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});