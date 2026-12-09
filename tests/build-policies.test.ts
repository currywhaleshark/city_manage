import test from "node:test";
import assert from "node:assert/strict";
import { BuildCity, cellIndex } from "../src/build/city";
import { context, dailyIncome, payDay, satisfaction, stepHour, totals, upkeepParts } from "../src/build/growth";
import { Traffic } from "../src/build/traffic";
import { updateServices } from "../src/build/services";
import { POLICY_TYPES } from "../src/build/policies";
import { changeTrucks, runOnce, setTax, setToggle, tapClasses, tapPatrol, tapSignal } from "../src/build/policy-actions";
import { serialize, deserialize } from "../src/build/save";

/** A built single-cell lot with people in it. */
const built = (city: BuildCity, zone: "residential" | "commercial" | "industrial", x: number, z: number, level: number, occupants: number) => {
  const l = city.addLot(zone, x, z, 1, level, 0, occupants);
  l.stage = "built";
  return l;
};

/** Cars that get through one four-way junction in two minutes of driving when every side is busy. */
function junctionThroughput(signal: boolean) {
  const city = new BuildCity(1);
  city.budget = 1e6;
  city.placeRoad(8, 20, 32, 20);
  city.placeRoad(20, 8, 20, 32);
  if (signal) assert.equal(tapSignal(city, 20, 20).ok, true);
  const t = new Traffic();
  const queue = (t as unknown as { queue: { at: number; from: number; to: number; kind: 0; hour: number }[] }).queue;
  const ends = [cellIndex(8, 20), cellIndex(32, 20), cellIndex(20, 8), cellIndex(20, 32)];
  let finished = 0;
  for (let s = 0; s < 480; s++) {
    if (s % 6 === 0) for (let k = 0; k < 4; k++) queue.push({ at: s / 480, from: ends[k], to: ends[k ^ 1], kind: 0, hour: city.hours });
    queue.sort((a, b) => a.at - b.at);
    const before = t.cars.length + queue.length;
    t.step(city, 0.25, s / 480 + 0.001);
    finished += before - (t.cars.length + queue.length);
  }
  return finished;
}

test("a signal lets opposite sides go together, so a busy junction passes far more cars", () => {
  const without = junctionThroughput(false);
  const withSignal = junctionThroughput(true);
  assert.ok(withSignal > without * 1.5, `signal ${withSignal} vs none ${without}`);
});

test("signals go on junctions only; tapping again changes the timing, then takes it down", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 20, 20);
  city.placeRoad(12, 15, 12, 25);
  assert.equal(tapSignal(city, 8, 20).ok, false, "not a junction");
  const before = city.budget;
  assert.equal(tapSignal(city, 12, 20).ok, true);
  assert.equal(city.budget, before - POLICY_TYPES.signal.cost);
  tapSignal(city, 12, 20);
  assert.equal(city.policies.signals.get(cellIndex(12, 20)), 1, "longer green east–west");
  tapSignal(city, 12, 20);
  tapSignal(city, 12, 20);
  assert.equal(city.policies.signals.size, 0, "the last tap takes it down");
  assert.equal(city.budget, before - POLICY_TYPES.signal.cost, "changing the timing is free");
  tapSignal(city, 12, 20);
  city.clearArea(12, 21, 12, 25);
  city.clearArea(12, 15, 12, 19);
  assert.equal(city.policies.signals.size, 0, "no junction, no signal");
});

test("the town bus takes cars off the road, runs buses and costs upkeep every day", () => {
  const trips = (bus: boolean) => {
    const city = new BuildCity(3);
    city.budget = 1e6;
    city.placeRoad(5, 20, 20, 20);
    for (let x = 6; x <= 14; x++) built(city, "residential", x, 19, 3, 20);
    for (let x = 6; x <= 14; x++) built(city, "industrial", x, 21, 2, 15);
    if (bus) setToggle(city, "bus", true);
    const t = new Traffic();
    city.hours = 7;
    t.planHour(city, 7);
    const q = (t as unknown as { queue: { kind: number }[] }).queue;
    return { cars: q.filter((x) => x.kind === 0).length, buses: q.filter((x) => x.kind === 3).length, upkeep: upkeepParts(city).policies };
  };
  const off = trips(false), on = trips(true);
  assert.ok(on.cars < off.cars * 0.85, `cars ${on.cars} vs ${off.cars}`);
  assert.ok(on.buses > 0 && off.buses === 0);
  assert.equal(on.upkeep, POLICY_TYPES.bus.upkeep);
});

test("a parking patrol clears the street but shops lose customers; a car park clears it and shops like it", () => {
  const setup = () => {
    const city = new BuildCity();
    city.budget = 1e6;
    city.placeRoad(5, 20, 20, 20);
    const shop = built(city, "commercial", 10, 19, 2, 5);
    city.hours = 24 + 12;
    return { city, shop, street: cellIndex(10, 20) };
  };
  const shopSat = (city: BuildCity, id: number) => satisfaction(city, context(city), "commercial", city.lots.get(id)!);
  {
    const { city, shop, street } = setup();
    city.services = updateServices(city);
    assert.ok((city.services.parked.get(street) ?? 0) > 0, "cars stop in the street");
    const plain = shopSat(city, shop.id).score;
    assert.equal(tapPatrol(city, 12, 20).ok, true);
    city.services = updateServices(city);
    assert.equal(city.services.parked.size, 0);
    assert.ok(shopSat(city, shop.id).score < plain, "fewer customers");
  }
  {
    const { city, shop } = setup();
    city.services = updateServices(city);
    const plain = shopSat(city, shop.id).score;
    assert.ok(city.placeFacility("parking", 11, 19), "a car park on empty land by the road");
    city.services = updateServices(city);
    assert.equal(city.services.parked.size, 0);
    assert.ok(shopSat(city, shop.id).score > plain, "customers can park");
  }
});

test("more trucks collect more rubbish; a campaign makes less of it, but only for a while", () => {
  const city = new BuildCity();
  city.budget = 1e6;
  city.placeRoad(5, 20, 25, 20);
  city.placeFacility("recycling", 6, 21);
  for (let x = 6; x <= 20; x++) built(city, "residential", x, 19, 3, 50);
  const collectDay = () => {
    for (const l of city.lots.values()) l.garbage = 0;
    for (let h = 0; h < 16; h++) {
      city.hours = 24 * 3 + 6 + h;
      city.services = updateServices(city);
    }
    return [...city.lots.values()].reduce((s, l) => s + (l.garbage ?? 0), 0);
  };
  const base = collectDay();
  changeTrucks(city, 1);
  const trucks = collectDay();
  assert.ok(trucks < base, `left ${trucks} vs ${base}`);
  assert.equal(upkeepParts(city).policies, POLICY_TYPES.trucks.upkeep, "one centre, one more truck");
  changeTrucks(city, -1);
  city.hours = 24 * 3 + 6;
  runOnce(city, "campaign");
  const campaign = collectDay();
  assert.ok(campaign < base);
  city.policies.campaignAt = 1; // started on day 1, long over
  assert.equal(collectDay(), base, "the effect is gone after three days");
});

test("a factory rule cleans what factories put in the river; a clean-up only helps for a day", () => {
  const city = new BuildCity();
  city.budget = 1e6;
  city.placeRoad(20, 5, 20, 35);
  for (let z = 6; z <= 30; z += 2) built(city, "industrial", 21, z, 2, 20);
  const dirt = () => Math.max(...updateServices(city).river);
  const base = dirt();
  assert.ok(base > 0.5);
  const works = [...city.lots.values()][0];
  const before = satisfaction(city, context(city), "industrial", works).score;
  setToggle(city, "factoryRule", true);
  assert.ok(dirt() < base * 0.4);
  assert.ok(satisfaction(city, context(city), "industrial", works).score < before, "factories pay for cleaning");
  setToggle(city, "factoryRule", false);
  runOnce(city, "cleanup");
  assert.ok(dirt() < base * 0.5);
  city.hours += 25;
  assert.equal(dirt(), base, "dirty water keeps coming");
});

test("more classrooms let a crowded school take more households", () => {
  const city = new BuildCity();
  city.budget = 1e6;
  city.placeRoad(5, 20, 20, 20);
  const school = city.placeFacility("school", 8, 21)!;
  for (let x = 6; x <= 14; x++) built(city, "residential", x, 19, 3, 32);
  assert.ok(updateServices(city).schoolLoad.get(school.id)! > 1, "288 households for a school of 250");
  assert.equal(tapClasses(city, 12, 20).ok, false, "a road is not a school");
  assert.equal(tapClasses(city, 9, 22).ok, true);
  assert.ok(updateServices(city).schoolLoad.get(school.id)! <= 1);
  assert.equal(tapClasses(city, 8, 21).ok, false, "only once per school");
});

test("higher taxes bring more money and less happy residents", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 20, 20);
  const home = built(city, "residential", 9, 19, 2, 10);
  const at = (level: "low" | "normal" | "high") => {
    setTax(city, level);
    return { income: dailyIncome(city), sat: satisfaction(city, context(city), "residential", home).score };
  };
  const low = at("low"), normal = at("normal"), high = at("high");
  assert.ok(low.income < normal.income && normal.income < high.income);
  assert.ok(low.sat > normal.sat && normal.sat > high.sat);
});

test("upkeep counts roads and policies; a morning without money stops paid policies", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 20, 20);
  city.placeRoad(12, 15, 12, 25);
  tapSignal(city, 12, 20);
  setToggle(city, "bus", true);
  const parts = upkeepParts(city);
  assert.ok(parts.roads > 0);
  assert.equal(parts.policies, POLICY_TYPES.signal.upkeep + POLICY_TYPES.bus.upkeep);
  city.budget = 0;
  payDay(city);
  assert.equal(city.unpaid, true);
  built(city, "residential", 9, 19, 3, 20);
  built(city, "industrial", 9, 21, 2, 10);
  const t = new Traffic();
  t.planHour(city, 7);
  assert.equal((t as unknown as { queue: { kind: number }[] }).queue.filter((q) => q.kind === 3).length, 0, "no bus while unpaid");
});

test("a save keeps the policies", () => {
  const city = new BuildCity();
  city.budget = 1e6;
  city.placeRoad(5, 20, 20, 20);
  city.placeRoad(12, 15, 12, 25);
  tapSignal(city, 12, 20);
  tapSignal(city, 12, 20);
  tapPatrol(city, 8, 20);
  setToggle(city, "bus", true);
  setTax(city, "high");
  changeTrucks(city, 1);
  runOnce(city, "cleanup");
  const school = city.placeFacility("school", 14, 21)!;
  tapClasses(city, 14, 21);
  const copy = deserialize(JSON.parse(JSON.stringify(serialize(city))));
  assert.deepEqual([...copy.policies.signals], [[cellIndex(12, 20), 1]]);
  assert.deepEqual([...copy.policies.patrols], [cellIndex(8, 20)]);
  assert.deepEqual([...copy.policies.classes], [school.id]);
  assert.equal(copy.policies.bus, true);
  assert.equal(copy.policies.tax, "high");
  assert.equal(copy.policies.trucks, 1);
  assert.equal(copy.policies.cleanupAt, city.policies.cleanupAt);
});

test("trips that cannot set off are given up after two hours, so jams do not pile up for days", () => {
  const city = new BuildCity(1);
  city.budget = 1e6;
  city.placeRoad(5, 20, 25, 20);
  city.placeRoad(12, 8, 12, 32);
  city.paintZone(6, 13, 11, 19, "residential");
  city.paintZone(6, 21, 11, 26, "residential");
  city.paintZone(13, 13, 19, 19, "commercial");
  const t = new Traffic();
  for (let h = 0; h < 24 * 4; h++) {
    stepHour(city, t.congestion);
    t.planHour(city, city.hours % 24);
    const q = (t as unknown as { queue: { hour: number }[] }).queue;
    assert.ok(q.every((x) => x.hour >= city.hours - 1));
    for (let k = 0; k < 40; k++) t.step(city, 0.25, (k + 1) / 40);
  }
  assert.ok(totals(city).households > 50);
});
