import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  outbox,
  locationAllowed,
  retryGateway,
  tripCards,
  place,
  roadMatches,
} from "../queue.ts";

function open(path) {
  const db = new DatabaseSync(path);
  const store = {
    runSync: (q, ...args) => db.prepare(q).run(...args),
    getAllSync: (q, ...args) => db.prepare(q).all(...args),
  };
  return {
    db,
    driver: outbox(store, "a"),
    sameDriver: outbox(store, "a"),
    other: outbox(store, "b"),
    close: () => db.close(),
  };
}

test("restart after lost response retries the same business keys", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "field-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, "field.sqlite");
  const first = open(path);
  first.driver.save({
    simulated: true,
    version: 1,
    vehicles: [{ id: "truck-1" }],
    requests: [{ id: "a" }, { id: "b" }],
    deliveries: { a: { truck_id: "truck-1" }, b: { truck_id: "truck-2" } },
  });
  first.driver.enqueue({
    key: "road",
    version: 1,
    action: "report",
    edge_id: "short",
    warning: true,
    reason: "Flood",
  });
  first.driver.enqueue({
    key: "received",
    version: 1,
    action: "receipt",
    kits: 80,
    request_id: "a",
  });
  assert.throws(() =>
    first.driver.enqueue({ key: "invalid", action: "depart" }),
  );
  assert.equal(first.other.cached(), undefined);
  assert.deepEqual(first.other.pending(), []);
  const accepted = new Set();
  await assert.rejects(
    first.driver.flush(async (cmd) => {
      accepted.add(cmd.key);
      throw Error("Connection lost");
    }),
  );
  first.close();
  const { driver, close } = open(path);
  assert.deepEqual(driver.cached().requests, [{ id: "a" }]);
  await driver.flush(async (cmd) => {
    accepted.add(cmd.key);
    return 200;
  });
  await driver.flush(async () => assert.fail("unexpected retry"));
  assert.deepEqual([...accepted], ["road", "received"]);
  assert.deepEqual(driver.pending(), []);
  close();
});
test("stale drafts require review without automatic rebase", async () => {
  const { driver, close } = open(":memory:");
  driver.enqueue({
    key: "a",
    version: 4,
    action: "receipt",
    request_id: "r",
    kits: 20,
  });
  await driver.flush(async () => 409);
  await driver.flush(async () => assert.fail("unexpected retry"));
  assert.equal(driver.pending()[0].status, "conflict");
  assert.equal(driver.pending()[0].draft.version, 4);
  driver.discard("a");
  assert.equal(driver.pending().length, 0);
  close();
});
test("GPS denial leaves manual reporting available", async () => {
  assert.equal(await locationAllowed(async () => ({ granted: false })), false);
  assert.equal(
    await locationAllowed(async () => {
      throw Error();
    }),
    false,
  );
});

test("revocation clears offline assignments but preserves pending receipts", () => {
  const { driver, other, close } = open(":memory:");
  const sample = {
    simulated: true,
    version: 1,
    vehicles: [{ id: "truck-1" }],
    requests: [],
    deliveries: {},
  };
  driver.save(sample);
  other.save(sample);
  driver.enqueue({
    key: "receipt",
    action: "receipt",
    version: 1,
    kits: 80,
    request_id: "a",
  });
  driver.invalidate();
  assert.equal(driver.cached(), undefined);
  assert.equal(other.cached().version, 1);
  assert.equal(driver.pending()[0].draft.kits, 80);
  close();
});

test("overlapping flushes join by store and driver, including failed attempts", async () => {
  const { driver, sameDriver, other, close } = open(":memory:");
  const draft = {
    action: "receipt",
    key: "r",
    version: 1,
    kits: 20,
    request_id: "a",
  };
  driver.enqueue(draft);
  other.enqueue(draft);
  let attempts = 0;
  const first = driver.flush(async () => {
    attempts++;
    return 503;
  });
  assert.equal(
    sameDriver.flush(async () => assert.fail("duplicate upload")),
    first,
  );
  await Promise.all([
    assert.rejects(first, /paused/),
    other.flush(async () => 200),
  ]);
  assert.equal(other.pending().length, 0);
  assert.equal(driver.pending().length, 1);
  const success = sameDriver.flush(async () => {
    attempts++;
    return 200;
  });
  assert.equal(
    driver.flush(async () => assert.fail("duplicate retry")),
    success,
  );
  await success;
  assert.equal(attempts, 2);
  assert.equal(driver.pending().length, 0);
  close();
});

test("late snapshots cannot replace cached or displayed assignments", () => {
  const { driver, sameDriver, other, close } = open(":memory:");
  const sample = {
    simulated: true,
    version: 8,
    vehicles: [{ id: "truck-1" }],
    requests: [{ id: "a" }],
    deliveries: { a: { truck_id: "truck-1", state: "held" } },
  };
  const latest = driver.save(sample);
  const stale = { ...sample, version: 7, requests: [], deliveries: {} };
  assert.deepEqual(sameDriver.save(stale), latest);
  assert.deepEqual(driver.cached(), latest);
  assert.equal(other.save(stale).version, 7);
  assert.throws(() => driver.save({ ...sample, version: NaN }), /revision/);
  assert.equal(driver.save({ ...sample, version: 9 }).version, 9);
  close();
});

test("server rollback needs explicit reset and old drafts require review", async () => {
  const { driver, other, close } = open(":memory:");
  const snapshot = {
    simulated: true,
    version: 10,
    vehicles: [{ id: "truck-1" }],
    requests: [],
    deliveries: {},
  };
  driver.accept(snapshot);
  other.accept(snapshot);
  const draft = {
    action: "receipt",
    key: "offline",
    version: 10,
    kits: 80,
    request_id: "a",
  };
  driver.enqueue(draft);
  other.enqueue(draft);
  const restored = { ...snapshot, version: 3 };
  assert.throws(() => driver.accept(restored), /Older server revision/);
  assert.equal(driver.cached().version, 10);
  driver.resetAfterRestore();
  assert.equal(driver.cached(), undefined);
  assert.equal(driver.accept(restored).version, 3);
  assert.deepEqual(driver.pending(), [
    { draft, status: "conflict", cause: "restore" },
  ]);
  await driver.flush(async () => assert.fail("no replay across restore"));
  assert.equal(other.cached().version, 10);
  assert.equal(other.pending()[0].status, "pending");
  close();
});

test("sync reports outcomes and protects conflicting receipts across review", async (t) => {
  const { driver, other, close } = open(":memory:");
  t.after(close);
  const receipt = {
    action: "receipt",
    key: "r1",
    version: 1,
    request_id: "trip",
    kits: 10,
  };
  const snapshot = {
    simulated: true,
    version: 2,
    vehicles: [{ id: "truck" }],
    requests: [{ id: "trip", kits: 20, destination: "hall" }],
    deliveries: {
      trip: {
        truck_id: "truck",
        location: "hall",
        remaining: [],
        state: "held",
      },
    },
  };
  assert.equal(driver.enqueue(receipt), true);
  assert.equal(driver.enqueue({ ...receipt, key: "r2" }), false);
  assert.equal(other.enqueue(receipt), true);
  driver.enqueue({
    action: "report",
    key: "alert",
    version: 1,
    edge_id: "closed",
  });
  driver.enqueue({
    action: "report",
    key: "ok",
    version: 1,
    edge_id: "bridge",
  });
  const result = await driver.flush(
    async (d) => ({ r1: 409, alert: 422, ok: 200 })[d.key],
  );
  assert.deepEqual(result, { sent: 1, rejected: 2 });
  assert.deepEqual(
    driver.pending().map((x) => x.cause),
    ["changed", "invalid"],
  );
  driver.accept(snapshot);
  assert.throws(() => driver.requeue("r1", 2, "new"), /unavailable/);
  snapshot.deliveries.trip.state = "dispatched";
  driver.accept({ ...snapshot, version: 3 });
  assert.throws(() => driver.requeue("r1", 2, "new"), /unavailable/);
  assert.throws(() => driver.requeue("alert", 3, "other"), /unavailable/);
  assert.throws(() => driver.requeue("r1", 3, "alert"), /UNIQUE/);
  assert.equal(driver.pending()[0].draft.key, "r1");
  driver.requeue("r1", 3, "new");
  assert.deepEqual(driver.pending()[0], {
    status: "pending",
    draft: { ...receipt, key: "new", version: 3 },
  });
  assert.equal(other.pending()[0].draft.key, "r1");
});

test("retry only temporary gateway failures within a bounded budget", async () => {
  const delays = [];
  const wait = async (ms) => delays.push(ms);
  const codes = [503, 504, 200];
  assert.equal(await retryGateway(async () => codes.shift(), wait), 200);
  assert.deepEqual(delays, [500, 1500]);
  delays.length = 0;
  for (const code of [401, 403, 409, 422, 429])
    assert.equal(await retryGateway(async () => code, wait), code);
  assert.deepEqual(delays, []);
  let attempts = 0;
  assert.equal(
    await retryGateway(async () => {
      attempts++;
      return 502;
    }, wait),
    502,
  );
  assert.equal(attempts, 3);
});

test("failed restore rolls back draft quarantine and preserves the cache", (t) => {
  const { db, driver, close } = open(":memory:");
  t.after(close);
  driver.save({
    simulated: true,
    version: 4,
    vehicles: [{ id: "truck" }],
    requests: [],
    deliveries: {},
  });
  driver.enqueue({
    action: "report",
    key: "warning",
    version: 4,
    edge_id: "bridge",
  });
  db.exec(`CREATE TRIGGER block_reset BEFORE DELETE ON cache BEGIN
    SELECT RAISE(ABORT, 'simulated disk failure');
  END`);
  assert.throws(() => driver.resetAfterRestore(), /simulated disk failure/);
  assert.equal(driver.cached().version, 4);
  assert.equal(driver.pending()[0].status, "pending");
  db.exec("DROP TRIGGER block_reset");
  driver.resetAfterRestore();
  assert.equal(driver.pending()[0].cause, "restore");
});

test("reviewed warning retains original observation metadata", async (t) => {
  const { driver, close } = open(":memory:");
  t.after(close);
  const report = {
    key: "observation",
    action: "report",
    version: 4,
    edge_id: "bridge",
    reason: "Water",
    captured_at: "2025-01-01T08:00:00Z",
    warning: true,
  };
  driver.enqueue(report);
  await driver.flush(async () => 409);
  const latest = {
    simulated: true,
    version: 5,
    vehicles: [{ id: "truck" }],
    requests: [],
    deliveries: {},
    clock: "2025-01-01T09:00:00Z",
    edges: [],
  };
  driver.accept(latest);
  assert.throws(() => driver.requeue(report.key, 5, "new"), /unavailable/);
  driver.accept({ ...latest, version: 6, edges: [{ id: "bridge" }] });
  driver.requeue(report.key, 6, "new");
  assert.deepEqual(driver.pending()[0].draft, {
    ...report,
    version: 6,
    key: "new",
  });
});

test("unfinished warnings stay local to the driver and survive a restart", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "field-warning-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, "field.sqlite");
  const first = open(path);
  const form = {
    edge: "service",
    reason: "Ramp submerged",
    capturedAt: "2018-08-21T10:00:00Z",
  };
  first.driver.saveWarning(form);
  first.close();
  const { driver, other, close } = open(path);
  t.after(close);
  assert.deepEqual(driver.warning(), form);
  assert.equal(other.warning(), undefined);
  assert.equal(driver.pending().length, 0);
  other.saveWarning(form);
  driver.invalidate();
  assert.equal(driver.warning(), undefined);
  assert.deepEqual(other.warning(), form);
  other.resetAfterRestore();
  assert.equal(other.warning(), undefined);
});

test("warning submission is atomic and rejects stale or repeated taps", (t) => {
  const { driver, db, close } = open(":memory:");
  t.after(close);
  const form = {
    edge: "service",
    reason: "Water",
    capturedAt: "2018-08-21T10:00:00Z",
  };
  driver.saveWarning(form);
  const command = {
    action: "report",
    key: "r",
    version: 3,
    edge_id: form.edge,
    reason: form.reason,
    captured_at: form.capturedAt,
    warning: true,
  };
  assert.throws(
    () => driver.queueWarning({ ...command, reason: "stale" }),
    /changed/,
  );
  db.exec(
    "CREATE TRIGGER fail_submit BEFORE DELETE ON warning_form BEGIN SELECT RAISE(ABORT, 'full'); END",
  );
  assert.throws(() => driver.queueWarning(command), /full/);
  assert.deepEqual(driver.warning(), form);
  assert.equal(driver.pending().length, 0);
  db.exec("DROP TRIGGER fail_submit");
  driver.queueWarning(command);
  assert.equal(driver.warning(), undefined);
  assert.throws(
    () => driver.queueWarning({ ...command, key: "again" }),
    /changed/,
  );
  assert.deepEqual(driver.pending(), [{ draft: command, status: "pending" }]);
});

test("cached trip cards prioritize holds, distinguish arrival and search stops", (t) => {
  const { driver, close } = open(":memory:");
  t.after(close);
  const trip = { truck_id: "one", location: "hall", remaining: [] };
  const original = ["done", "moving", "hold", "ready"];
  const cached = driver.save({
    simulated: true,
    version: 1,
    vehicles: [{ id: "one" }],
    requests: original.map((id) => ({ id, destination: "hall", kits: 40 })),
    deliveries: {
      done: { ...trip, state: "received" },
      moving: { ...trip, state: "dispatched", remaining: ["missing"] },
      hold: { ...trip, state: "held" },
      ready: { ...trip, state: "dispatched" },
    },
    locations: [
      { id: "hall", name: "East Hall" },
      { id: "ramp", name: "Lake Ramp" },
    ],
    edges: [{ id: "service", source: "ramp", target: "hall" }],
  });
  const cards = tripCards(cached);
  assert.deepEqual(
    cards.map((c) => c.request.id),
    ["hold", "moving", "ready", "done"],
  );
  assert.deepEqual(
    cached.requests.map((r) => r.id),
    original,
  );
  assert.equal(cards[1].arrived, false);
  assert.equal(cards[2].arrived, true);
  assert.equal(place(cached, "hall"), "East Hall");
  assert.equal(place({ ...cached, locations: undefined }, "hall"), "hall");
  for (const text of [" East ", "RAMP", "ser"])
    assert.deepEqual(roadMatches(cached, text), cached.edges);
  assert.deepEqual(roadMatches(cached, "unknown"), []);
});
