import test from "node:test";
import assert from "node:assert/strict";
import { BuildCity, GATES, GRID, RIVER, cellIndex, singleMax } from "../src/build/city";
import { growthStatus, mergeBlock, stepHour, totals, demand, context, satisfaction } from "../src/build/growth";

const runHours = (city: BuildCity, n: number) => {
  let last = stepHour(city);
  for (let i = 1; i < n; i++) last = stepHour(city);
  return last;
};

test("a new city has gate roads, a bridge and a river", () => {
  const city = new BuildCity();
  for (const g of GATES) assert.ok(city.cell(g.x, g.z)!.road);
  assert.ok(city.cell(RIVER.x0, 20)!.road && city.cell(RIVER.x0, 20)!.water, "bridge over the river");
  assert.ok(city.cell(RIVER.x0, 5)!.water && !city.cell(RIVER.x0, 5)!.road);
  assert.equal(city.lots.size, 0);
});

test("roads are straight along the longer drag axis and join the gate network", () => {
  const city = new BuildCity();
  const added = city.placeRoad(5, 20, 12, 22);
  assert.equal(added, 7, "cells 6..12 on row 20 are new");
  for (let x = 6; x <= 12; x++) assert.ok(city.cell(x, 20)!.road);
  assert.equal(city.cell(12, 22)!.road, false);
  assert.equal(city.connectedRoads()[cellIndex(12, 20)], 1);
  city.placeRoad(20, 5, 20, 10); // floating road, not joined
  assert.equal(city.connectedRoads()[cellIndex(20, 7)], 0);
});

test("zones can be painted up to two cells from a road, not on roads or water", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 15, 20);
  const n = city.paintZone(8, 16, 8, 24, "residential");
  assert.equal(n, 4, "rows 18,19 and 21,22 only");
  assert.equal(city.cell(8, 18)!.zone, "residential");
  assert.equal(city.cell(8, 17)!.zone, null, "three cells away is too far");
  assert.equal(city.cell(8, 20)!.zone, null, "not on the road");
  assert.equal(city.paintZone(RIVER.x0, 18, RIVER.x0, 19, "residential"), 0, "not on water");
});

test("houses grow on a connected residential zone and people move in", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 15, 20);
  city.paintZone(6, 18, 15, 19, "residential");
  runHours(city, 12);
  const t = totals(city);
  assert.ok(city.lots.size > 0, "construction started");
  assert.ok(t.households > 0, "households moved in");
});

test("nothing grows on a zone whose road is not joined to the outside", () => {
  const city = new BuildCity();
  city.placeRoad(10, 5, 18, 5);
  city.paintZone(10, 6, 18, 7, "residential");
  runHours(city, 24);
  assert.equal(city.lots.size, 0);
});

test("a grown city keeps demand in balance between homes and jobs", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 24, 20);
  city.placeRoad(12, 10, 12, 30);
  city.paintZone(6, 18, 11, 19, "residential");
  city.paintZone(6, 21, 11, 22, "residential");
  city.paintZone(13, 18, 18, 19, "commercial");
  city.paintZone(13, 21, 24, 22, "industrial");
  runHours(city, 24 * 3);
  const t = totals(city);
  assert.ok(t.households > 20, `households ${t.households}`);
  assert.ok(t.jobs > 0, `jobs ${t.jobs}`);
  const d = demand(t);
  for (const v of Object.values(d.value)) assert.ok(v >= -1 && v <= 1);
});

test("single-cell buildings only grow on cells that touch a road; back cells stay empty", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 15, 20);
  city.paintZone(6, 18, 15, 22, "residential");
  runHours(city, 48);
  assert.ok(city.lots.size > 0);
  for (const lot of city.lots.values())
    if (lot.size === 1) assert.ok(city.frontsRoad(lot.x, lot.z), `lot at ${lot.x},${lot.z} has no street front`);
  assert.equal(city.cell(8, 18)!.lot === null || city.lots.get(city.cell(8, 18)!.lot!)!.size === 2, true);
});

test("two grown front lots and two empty back cells merge into one 2x2 building; without back land the lot says why", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 15, 20);
  city.paintZone(8, 18, 9, 19, "residential"); // row 19 fronts the road, row 18 is back land
  for (const x of [8, 9]) {
    const lot = city.addLot("residential", x, 19, 1, singleMax("residential"), 0, 9);
    lot.stage = "built";
    lot.builtAt = -100;
  }
  const one = city.lots.get(city.cell(8, 19)!.lot!)!;
  assert.deepEqual(mergeBlock(city, one), { x: 8, z: 18 });
  // a grown lot whose back cells are not zoned cannot merge
  const lone = city.addLot("residential", 14, 21, 1, singleMax("residential"), 0, 9);
  lone.stage = "built";
  lone.builtAt = -100;
  assert.equal(mergeBlock(city, lone), null);
  const sat = { score: 99, reasons: [] };
  const d = demand({ households: 0, jobs: 100, service: 0, goodsNeed: 0, goodsMade: 0 });
  assert.match(growthStatus(city, lone, sat, d), /2×2/);
  // a front neighbour that is still small blocks the merge
  const small = city.lots.get(city.cell(9, 19)!.lot!)!;
  small.level = 1;
  assert.equal(mergeBlock(city, one), null);
  assert.ok(satisfaction(city, context(city), "residential", lone).score >= 0);
});

test("same actions give the same city", () => {
  const build = () => {
    const city = new BuildCity(7);
    city.placeRoad(5, 20, 20, 20);
    city.paintZone(6, 18, 20, 19, "residential");
    city.paintZone(6, 21, 20, 22, "commercial");
    runHours(city, 48);
    return [...city.lots.values()].map((l) => `${l.zone}${l.x},${l.z}:${l.level}/${l.occupants}`).join(";");
  };
  assert.equal(build(), build());
  assert.ok(GRID >= 40);
});

// ---------- phase 2: budget, facilities, vacancy ----------
import { COSTS, FACILITY_TYPES } from "../src/build/facilities";
import { payDay, MOVE_OUT } from "../src/build/growth";
import { serialize, deserialize } from "../src/build/save";

test("roads cost money and nothing is laid without enough budget", () => {
  const city = new BuildCity();
  assert.equal(city.budget, COSTS.start);
  city.placeRoad(5, 20, 10, 20);
  assert.equal(city.budget, COSTS.start - 5 * COSTS.road);
  city.budget = 15;
  assert.equal(city.placeRoad(10, 20, 15, 20), 0, "five cells need 50");
  assert.equal(city.cell(12, 20)!.road, false);
  assert.equal(city.budget, 15);
});

test("facilities need land next to a road, the sewage works needs the river, and they cost money", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 24, 20);
  assert.equal(city.canPlaceFacility("park", 8, 16).ok, false, "not touching a road");
  assert.ok(city.placeFacility("park", 8, 19));
  assert.equal(city.budget, COSTS.start - 19 * COSTS.road - FACILITY_TYPES.park.cost);
  assert.equal(city.canPlaceFacility("sewage", 10, 21).reason, "강가에 지어야 해요");
  assert.ok(city.placeFacility("sewage", 24, 21), "beside the river and the bridge road");
  assert.equal(city.canPlaceFacility("library", 8, 19).ok, false, "cell taken");
  city.budget = 10;
  assert.equal(city.canPlaceFacility("school", 12, 21).reason, "예산이 부족해요");
});

test("a growing town without facilities stalls, and facilities let it grow again", () => {
  const build = (withFacilities: boolean) => {
    const city = new BuildCity(3);
    city.budget = 100000;
    city.placeRoad(5, 20, 25, 20);
    city.placeRoad(12, 8, 12, 32);
    city.placeRoad(20, 8, 20, 32);
    city.paintZone(6, 14, 11, 26, "residential");
    city.paintZone(13, 14, 19, 17, "commercial");
    city.paintZone(13, 21, 19, 26, "residential");
    city.paintZone(21, 21, 25, 30, "industrial");
    if (withFacilities) {
      assert.ok(city.placeFacility("school", 13, 18));
      assert.ok(city.placeFacility("recycling", 21, 8));
      assert.ok(city.placeFacility("library", 13, 27));
    }
    runHours(city, 24 * 5);
    return totals(city).households;
  };
  const without = build(false), withF = build(true);
  assert.ok(withF > without * 2, `with facilities ${withF}, without ${without}`);
});

test("upkeep is paid from morning taxes; without money facilities pause", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 15, 20);
  city.placeFacility("library", 8, 19);
  const lot = city.addLot("residential", 9, 19, 1, 1, 0, 5);
  lot.stage = "built";
  city.budget = 0;
  payDay(city);
  assert.equal(city.lastIncome, Math.round(5 * COSTS.taxPerHousehold));
  assert.equal(city.unpaid, true, "a few households' taxes cannot pay a library's upkeep");
  assert.equal(context(city).facilities.library.length, 0, "a paused library helps nobody");
  city.budget = 100;
  payDay(city);
  assert.equal(city.unpaid, false);
  assert.equal(context(city).facilities.library.length, 1);
});

test("people leave a place they dislike and the building can stand empty", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 15, 20);
  // a house right next to big works
  const house = city.addLot("residential", 8, 19, 1, 2, 0, 4);
  house.stage = "built";
  for (const x of [9, 10]) {
    const works = city.addLot("industrial", x, 19, 1, 2, 0, 15);
    works.stage = "built";
  }
  for (const x of [7, 8, 9]) {
    const w = city.addLot("industrial", x, 21, 1, 2, 0, 15);
    w.stage = "built";
  }
  assert.ok(satisfaction(city, context(city), "residential", house).score < MOVE_OUT);
  runHours(city, 72);
  assert.ok(city.lots.get(house.id)!.occupants < 4, "some households moved out");
});

test("a save keeps facilities and budget", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 15, 20);
  city.placeFacility("park", 8, 19);
  const back = deserialize(JSON.parse(JSON.stringify(serialize(city))));
  assert.equal(back.budget, city.budget);
  assert.equal(back.facilities.size, 1);
  assert.equal(back.cell(8, 19)!.facility, [...back.facilities.keys()][0]);
});

// ---------- phase 3: traffic, services, problems ----------
import { Traffic } from "../src/build/traffic";
import { updateServices, parkingSlowdown } from "../src/build/services";
import { ProblemTracker } from "../src/build/problems";

const busyTown = () => {
  const city = new BuildCity(1);
  city.budget = 1e6;
  city.placeRoad(5, 20, 25, 20);
  city.placeRoad(12, 8, 12, 32);
  city.placeRoad(20, 8, 20, 32);
  city.placeRoad(5, 12, 25, 12);
  city.paintZone(6, 13, 11, 19, "residential");
  city.paintZone(6, 21, 11, 26, "residential");
  city.paintZone(13, 13, 19, 17, "commercial");
  city.paintZone(13, 21, 19, 26, "residential");
  city.paintZone(21, 21, 25, 30, "industrial");
  city.placeFacility("school", 13, 18);
  city.placeFacility("recycling", 21, 8);
  return city;
};

test("rush-hour traffic keeps moving: no car is stuck for half a day", () => {
  const city = busyTown();
  const traffic = new Traffic();
  let watched = new Set<object>();
  for (let h = 1; h <= 24 * 4; h++) {
    stepHour(city, traffic.congestion);
    traffic.planHour(city, city.hours % 24);
    for (let k = 0; k < 40; k++) traffic.step(city, 0.25, (k + 1) / 40);
    if (h % 12 === 0) {
      const still = traffic.cars.filter((c) => watched.has(c)).length;
      assert.equal(still, 0, `${still} cars from 12 hours ago are still on the road (hour ${city.hours})`);
      watched = new Set(traffic.cars);
    }
  }
  assert.ok(totals(city).households > 100);
});

test("rubbish piles up without collection and is cleared within a centre's range", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 15, 20);
  const house = city.addLot("residential", 8, 19, 1, 3, 0, 9);
  house.stage = "built";
  city.hours = 7;
  for (let i = 0; i < 12; i++) {
    city.hours++;
    city.services = updateServices(city);
  }
  assert.ok((house.garbage ?? 0) >= 4, `bags ${house.garbage}`);
  city.placeFacility("recycling", 10, 21);
  city.hours++;
  city.services = updateServices(city);
  assert.equal(house.garbage, 0);
});

test("factories by the river dirty it downstream; untreated homes add to it", () => {
  const city = new BuildCity();
  city.placeRoad(15, 10, 15, 30);
  for (let z = 10; z <= 12; z++) {
    const w = city.addLot("industrial", 24, z, 1, 2, 0, 20);
    w.stage = "built";
  }
  const s = updateServices(city);
  assert.ok(s.river[20] > s.river[5], "dirt flows south");
  assert.equal(s.river[5], 0, "upstream stays clean");
});

test("a school over 250 households is crowded", () => {
  const city = new BuildCity();
  city.budget = 1e6;
  city.placeRoad(5, 20, 20, 20);
  city.placeFacility("school", 8, 21);
  for (let x = 6; x <= 14; x++) {
    const l = city.addLot("residential", x, 19, 1, 3, 0, 30);
    l.stage = "built";
  }
  const s = updateServices(city);
  assert.ok([...s.schoolLoad.values()][0] > 1);
});

test("busy shops park cars in the street in the daytime, which slows traffic", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 15, 20);
  const shop = city.addLot("commercial", 8, 19, 1, 3, 0, 5);
  shop.stage = "built";
  city.hours = 24 + 12;
  const s = updateServices(city);
  const cell = cellIndex(8, 20);
  assert.equal(s.parked.get(cell), 3);
  assert.ok(parkingSlowdown(s)[cell] > 0);
  city.hours = 24 + 23;
  assert.equal(updateServices(city).parked.size, 0, "nobody parks at night");
});

test("a lasting rubbish problem is announced once and reported solved after it is fixed", () => {
  const city = new BuildCity();
  city.budget = 1e6;
  city.placeRoad(5, 20, 15, 20);
  for (let x = 6; x <= 10; x++) {
    const l = city.addLot("residential", x, 19, 1, 3, 0, 9);
    l.stage = "built";
    l.garbage = 10;
  }
  city.hours = 12;
  const tracker = new ProblemTracker();
  city.services = updateServices(city);
  assert.equal(tracker.update(city, null).opened.length, 0, "must last two checks");
  const second = tracker.update(city, null);
  assert.deepEqual(second.opened.map((p) => p.kind), ["garbage"]);
  city.placeFacility("recycling", 11, 21);
  let solved: string[] = [];
  for (let i = 0; i < 4; i++) {
    city.hours++;
    city.services = updateServices(city);
    solved = solved.concat(tracker.update(city, null).solved);
  }
  assert.deepEqual(solved, ["garbage"]);
});
