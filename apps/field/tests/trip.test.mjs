import { test } from "node:test";
import assert from "node:assert/strict";
import {
  exerciseTime,
  nextAction,
  place,
  searchRoads,
  segmentName,
  receiptAmount,
} from "../trip.ts";

const order = { id: "request-1", destination: "shelter-1", kits: 80 };
function fixture() {
  return {
    vehicles: [{ id: "truck-1" }],
    edges: [
      { id: "short", source: "beyond", target: "shelter-1" },
      { id: "outbound", source: "fork", target: "beyond" },
    ],
    locations: [
      { id: "shelter-1", name: "East hall" },
      { id: "beyond", name: "East ramp" },
      { id: "fork", name: "Canal fork" },
    ],
    deliveries: {
      [order.id]: {
        state: "approved",
        truck_id: "truck-1",
        location: "fork",
        remaining: ["outbound", "short"],
      },
    },
  };
}
test("directed search also handles caches from before place labels", () => {
  const district = fixture();
  assert.equal(
    segmentName(district, district.edges[0]),
    "East ramp → East hall",
  );
  assert.equal(searchRoads(district, "HALL")[0].id, "short");
  assert.equal(searchRoads(district, " OutBound ")[0].target, "beyond");
  delete district.locations;
  assert.equal(place(district, order.destination), "shelter-1");
  assert.equal(
    segmentName(district, { id: "short", target: "shelter-1" }),
    "short",
  );
  assert.equal(exerciseTime("2018-08-21T08:00:00Z"), "13:30 IST");
});
test("checkpoint must match the approved route and receipts require recorded arrival", () => {
  const data = fixture();
  const trip = data.deliveries[order.id];
  const action = () => nextAction(data, order, []);
  assert.equal(action().action, "depart");
  trip.state = "dispatched";
  assert.deepEqual(action(), { action: "position", target: "beyond" });
  trip.state = "held";
  assert.equal(action().action, "wait");
  trip.state = "dispatched";
  trip.remaining = [];
  assert.equal(action().action, "wait");
  trip.location = order.destination;
  trip.remaining = ["missing"];
  assert.equal(action().action, "wait");
  trip.remaining = [];
  assert.deepEqual(action(), { action: "receipt", limit: 80, followUp: false });
  assert.equal(
    nextAction(data, order, [
      { draft: { action: "receipt", request_id: order.id } },
    ]).action,
    "outbox",
  );
  trip.truck_id = "truck-2";
  assert.equal(action().action, "wait");
});
test("partial receipts require the custody policy and confirmed remaining load", () => {
  const data = fixture();
  const trip = data.deliveries[order.id];
  Object.assign(trip, {
    state: "partial",
    received: 70,
    outstanding: 10,
    loaded: false,
    remaining: [],
    location: order.destination,
  });
  const action = () => nextAction(data, order, []);
  assert.equal(action().action, "wait");
  data.custody_policy = "truck-v1";
  assert.equal(action().action, "wait");
  trip.loaded = true;
  assert.deepEqual(action(), { action: "receipt", limit: 10, followUp: true });
  trip.outstanding = 0;
  assert.equal(action().action, "wait");
});
test("receipt validation refuses invalid quantities and allows partial amounts", () => {
  for (const value of [
    "",
    "0",
    "-1",
    "+4",
    "1.1",
    "1e1",
    "0xA",
    "100",
    "NaN",
    " 2 ",
  ])
    assert.equal(receiptAmount(value, 80), null);
  assert.equal(receiptAmount("70", 80), 70);
  assert.equal(receiptAmount("80", 80), 80);
});
