import test from "node:test";
import assert from "node:assert/strict";
import { BuildCity, DIRS, GRID, cellIndex } from "../src/build/city";
import { lotCapacity, stepHour, totals } from "../src/build/growth";
import { reviewRedevelopment, updateRedevelopment } from "../src/build/redevelopment";
import { planEstate, squareAt, startEstate, units } from "../src/build/estate";
import { buildRoad, planRoad } from "../src/build/roads";
import { serialize, deserialize } from "../src/build/save";
import { estateGround, estateTower } from "../src/build/buildings/estate";
import { Traffic } from "../src/build/traffic";

function approved(vertical = false, length = 10) {
  const city = new BuildCity();
  city.budget = 10000;
  city.placeRoad(5, 20, 23, 20);
  if (vertical) city.placeRoad(12, 6, 12, 20);
  if (vertical) city.paintZone(10, 7, 11, 6 + length, "residential");
  else city.paintZone(5, 18, 4 + length, 19, "residential");
  for (let n = 0; n < length; n++) {
    const lot = city.addLot("residential", vertical ? 11 : n + 5, vertical ? 7 + n : 19, 1, 2, 0, 4);
    lot.stage = "built";
  }
  updateRedevelopment(city);
  for (const hour of [33, 57, 81]) {
    city.hours = hour;
    updateRedevelopment(city, true);
  }
  const [site] = city.community.redevelopments;
  assert.ok(reviewRedevelopment(city, site, "hear").ok);
  assert.ok(reviewRedevelopment(city, site, "support").ok);
  return city;
}

function verifyLayout(city: BuildCity) {
  const [site] = city.community.redevelopments;
  const plan = planEstate(city, site);
  assert.deepEqual(planEstate(city, site), plan);
  assert.equal(plan.error, "");
  const { layout } = plan;
  assert.ok(layout.towers.length >= 2);
  const occupied = new Set<number>();
  for (const [k, tower] of layout.towers.entries()) {
    assert.equal(tower.number, 101 + k);
    for (const i of squareAt(tower.i)) {
      assert.ok(site.cells.includes(i) && !occupied.has(i));
      occupied.add(i);
    }
    const [dx, dz] = DIRS[tower.dir];
    assert.equal(city.connectedRoads()[tower.gate + dx + dz * GRID], 1);
    assert.ok(layout.lanes.some((l) => l.gate && l.i === tower.gate && l.dir === tower.dir));
  }
  assert.ok(site.cells.includes(layout.playground));
  assert.ok(!occupied.has(layout.playground));
  assert.ok(layout.lanes.every((l) => l.i !== layout.playground && site.cells.includes(l.i)));
  assert.equal(layout.capacity, layout.towers.reduce((sum, t) => sum + units(t), 0));
  return layout;
}

test("two-deep strips place pairs around a central garden and rotate to the connected street", () => {
  for (const vertical of [true, false]) {
    const layout = verifyLayout(approved(vertical));
    assert.equal(layout.towers.length, 4);
    assert.deepEqual(layout.towers.map((t) => vertical ? Math.floor(t.i / GRID) - 7 : t.i % GRID - 5), [0, 2, 6, 8]);
    assert.ok(layout.towers.every((t) => t.dir === (vertical ? 1 : 2)));
    assert.equal(layout.lanes.filter((l) => l.gate).length, 1);
    assert.equal(verifyLayout(approved(vertical, 6)).towers.length, 2);
  }
});

test("a bent block keeps open space and does not occupy the missing corner", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 18, 20);
  city.placeRoad(14, 10, 14, 20);
  city.paintZone(6, 18, 13, 19, "residential");
  city.paintZone(12, 12, 13, 17, "residential");
  for (let x = 6; x <= 13; x++) city.addLot("residential", x, 19, 1, 2, 0, 4).stage = "built";
  updateRedevelopment(city);
  const layout = verifyLayout(city);
  assert.ok(new Set(layout.towers.map((t) => t.dir)).size > 1);
});

test("each phase survives reload, reserves common areas, and returns precisely the displaced households", () => {
  let city = approved();
  const [initial] = city.community.redevelopments;
  const funds = city.budget;
  assert.ok(startEstate(city, initial).ok);
  assert.equal(startEstate(city, initial).ok, false);
  assert.equal(city.budget, funds);
  for (let h = 1; h <= 36; h++) {
    stepHour(city);
    if ([4, 9, 28, 36].includes(h)) {
      city = deserialize(JSON.parse(JSON.stringify(serialize(city))));
      updateRedevelopment(city);
    }
    const site = city.community.redevelopments[0];
    const w = site.works!;
    assert.equal(w.phase, h < 6 ? "moving" : h < 12 ? "demolition" : h < 36 ? "building" : "complete");
    assert.equal(totals(city).households + w.away, 40);
    if (h === 9) {
      assert.equal(city.clearArea(5, 18, 14, 19), 0);
      assert.equal(city.paintZone(5, 18, 14, 19, "industrial"), 0);
      assert.equal(city.placeFacility("park", 6, 19), null);
      const plan = planRoad(city, { ax: 5, az: 20, bx: 14, bz: 20, width: 2, side: -1 });
      assert.ok(buildRoad(city, plan, "direct"));
      assert.equal(city.budget, funds);
    }
    if (h >= 6 && h < 12) assert.equal(city.lots.size, 0);
    if (h >= 12) assert.equal(city.lots.size, w.layout.towers.length);
  }
  const [site] = city.community.redevelopments;
  const w = site.works!;
  assert.equal(w.away, 0);
  assert.equal(site.households, 40);
  for (const lot of city.lots.values()) {
    assert.equal(lot.stage, "built");
    assert.equal(lotCapacity(lot), units(lot.tower!));
    const a = city.lotAccess(lot)!;
    assert.equal(cellIndex(a.x, a.z), lot.tower!.gate + GRID);
  }
  for (let i = 0; i < 48; i++) stepHour(city);
  assert.equal(city.cells[w.layout.playground].lot, null);
  assert.equal(city.community.redevelopments.length, 1);
  assert.ok([...city.lots.values()].every((lot) => !!lot.tower));
});

test("approval alone never moves residents, and extra moving costs are collected only at start", () => {
  const city = approved();
  const [site] = city.community.redevelopments;
  const home = [...city.lots.values()][0];
  home.occupants += 2;
  city.budget = 3;
  assert.equal(startEstate(city, site).ok, false);
  assert.equal(city.budget, 3);
  assert.equal(site.works, undefined);
  assert.equal(home.occupants, 6);
  city.budget = 10;
  assert.ok(startEstate(city, site).ok);
  assert.equal(city.budget, 6);
  assert.equal(site.approval!.reserved, 0);
  assert.equal(site.works!.households, 42);
});

test("completed buildings have bounded new meshes and real door-to-shop trips via the gate", () => {
  const city = approved();
  const [site] = city.community.redevelopments;
  startEstate(city, site);
  for (let h = 0; h < 36; h++) stepHour(city);
  const t = site.works!.layout.towers[0];
  const mesh = estateTower(t);
  const b = mesh.geometry.boundingBox!;
  assert.ok(b.min.x >= -8 && b.max.x <= 8 && b.min.z >= -8 && b.max.z <= 8);
  assert.ok(b.max.y > 25);
  mesh.geometry.dispose();
  const ground = estateGround(site);
  assert.ok(ground.boundingBox!.max.y > 3);
  ground.dispose();
  city.addLot("commercial", 16, 19, 1, 1, 0, 1).stage = "built";
  const traffic = new Traffic();
  traffic.planHour(city, 8);
  traffic.step(city, 0.1, 1);
  const walkers = traffic.pedestrians.walkers;
  assert.ok(walkers.length > 0);
  assert.ok(walkers.every((w) => city.lots.get(w.home)?.tower && w.path.length >= 4));
  for (let i = 0; i < 320; i++) traffic.step(city, 0.25, 1);
  assert.equal(traffic.pedestrians.arrived, walkers.length);
});

test("a road cutting through the gate after completion gives both surviving rows their own access", () => {
  const city = approved();
  const [site] = city.community.redevelopments;
  startEstate(city, site);
  for (let h = 0; h < 36; h++) stepHour(city);
  const oldGate = site.works!.layout.towers[0].gate;
  const x = oldGate % GRID;
  const plan = planRoad(city, { ax: x, az: 19, bx: x, bz: 20, width: 1, side: 1 });
  assert.equal(buildRoad(city, plan, "direct"), null);
  updateRedevelopment(city);
  const gates = site.works!.layout.lanes.filter((l) => l.gate).map((l) => l.i);
  assert.equal(gates.length, 2);
  assert.ok(!gates.includes(oldGate));
  for (const lot of city.lots.values()) assert.ok(gates.includes(lot.tower!.gate));
});

test("an organically grown neighbourhood fills spare homes only after locals return", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 24, 20);
  city.paintZone(5, 18, 14, 19, "residential");
  city.paintZone(5, 21, 10, 22, "commercial");
  city.paintZone(17, 18, 23, 19, "industrial");
  for (let h = 0; h < 98; h++) stepHour(city);
  const [site] = city.community.redevelopments;
  const before = totals(city).households;
  assert.ok(reviewRedevelopment(city, site, "direct").ok);
  assert.ok(startEstate(city, site).ok);
  for (let h = 0; h < 36; h++) stepHour(city);
  assert.equal(totals(city).households, before);
  for (let h = 0; h < 24; h++) stepHour(city);
  assert.ok(totals(city).households > before);
  assert.ok(totals(city).households <= site.works!.layout.capacity);
});
