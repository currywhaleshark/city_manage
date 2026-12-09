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
