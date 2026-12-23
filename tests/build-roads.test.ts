import test from "node:test";
import assert from "node:assert/strict";
import { BuildCity, GRID, cellCentre, cellIndex } from "../src/build/city";
import { buildRoad, planRoad, type RoadWidth } from "../src/build/roads";
import { deserialize, serialize } from "../src/build/save";
import { Traffic } from "../src/build/traffic";
import { tapSignal } from "../src/build/policy-actions";
import { upkeepParts } from "../src/build/growth";

const request = { ax: 5, az: 20, bx: 15, bz: 20, width: 2, side: 1 } as const;

function town() {
  const city = new BuildCity();
  city.placeRoad(5, 20, 15, 20);
  city.addLot("residential", 7, 21, 2, 4, 0, 42);
  city.addLot("commercial", 9, 21, 1, 2, 0, 4);
  const school = city.placeFacility("school", 12, 21)!;
  city.policies.classes.add(school.id);
  return city;
}

test("planning and comparing both sides leaves buildings, trust and budget alone", () => {
  const city = town();
  const before = serialize(city);
  const plan = planRoad(city, request);
  assert.equal(plan.cost, 110);
  assert.equal(plan.demolition, 3);
  assert.equal(plan.households, 42);
  assert.deepEqual(plan.facilityNames, ["학교"]);
  const other = planRoad(city, { ...request, side: -1 });
  assert.equal(other.demolition, 0);
  assert.deepEqual(serialize(city), before);
  assert.equal(buildRoad(city, other, "heard"), null);
  assert.equal(city.community.trust, before.community!.trust);
  assert.equal(city.lots.size, 2);
  assert.equal(city.cell(8, 19)?.road, true);
  assert.equal(city.cell(8, 21)?.road, false);
});

test("one demolition per building, public hearing and support reduce trust loss", () => {
  for (const choice of ["direct", "heard", "support"] as const) {
    const city = town();
    const plan = planRoad(city, request);
    const start = city.budget;
    assert.equal(buildRoad(city, plan, choice), null);
    assert.equal(city.lots.size + city.facilities.size, 0);
    assert.equal(city.policies.classes.size, 0);
    assert.equal(city.community.trust, { direct: 37, heard: 45, support: 50 }[choice]);
    assert.equal(city.budget, start - 110 - (choice === "support" ? 144 : 0));
    assert.match(city.community.log[0].text, /42가구/);
    assert.ok(buildRoad(city, plan, choice));
  }
});

test("over budget, outdated and out of bounds plans do not demolish anything", () => {
  const city = town();
  const plan = planRoad(city, request);
  city.budget = plan.cost;
  assert.ok(buildRoad(city, plan, "support"));
  const offMap = planRoad(city, { ...request, az: 0, bz: 0, side: -1 });
  assert.ok(buildRoad(city, offMap, "direct"));
  city.paintZone(4, 19, 4, 19, "residential");
  assert.ok(buildRoad(city, plan, "direct"));
  assert.equal(city.budget, plan.cost);
  assert.equal(city.lots.size, 2);
  assert.equal(city.community.trust, 50);
});

test("widening only buys new strips, saves width and clears a whole cross-section", () => {
  const city = new BuildCity();
  const initial = upkeepParts(city).roads;
  assert.equal(buildRoad(city, planRoad(city, request), "direct"), null);
  const large = planRoad(city, { ...request, az: 21, bz: 21, width: 3 });
  assert.equal(large.fresh, 11);
  assert.equal(large.cost, 110);
  assert.equal(buildRoad(city, large, "direct"), null);
  assert.ok(upkeepParts(city).roads > initial);
  assert.equal(planRoad(city, { ...request, width: 3 }).changed, false);
  const copy = deserialize(JSON.parse(JSON.stringify(serialize(city))));
  assert.equal(copy.cell(9, 22)?.x?.width, 3);
  assert.equal(copy.clearArea(9, 21, 9, 21), 3);
  assert.equal(copy.connectedRoads()[cellIndex(15, 20)], 0);
  for (let z = 20; z < 24; z++) assert.equal(copy.cell(9, z)?.x, undefined);
});

test("an eight-lane upgrade leaves the fourth row and its residents untouched", () => {
  for (const side of [-1, 1] as const) {
    const city = new BuildCity();
    const lot = city.addLot("residential", 7, 20 + side * 3, 1, 2, 0, 8);
    assert.equal(buildRoad(city, planRoad(city, { ...request, side }), "direct"), null);
    const plan = planRoad(city, { ...request, side, width: 3 });
    assert.equal(plan.fresh, 11);
    assert.equal(plan.demolition, 0);
    assert.equal(plan.households, 0);
    assert.equal(buildRoad(city, plan, "direct"), null);
    assert.equal(city.cell(7, 20 + side * 3)?.lot, lot.id);
    assert.equal(city.lots.get(lot.id)?.occupants, 8);
  }
});

test("legacy four-cell boulevards reload without dropping their outer road cells", () => {
  const city = new BuildCity();
  for (let z = 20; z < 24; z++) city.placeRoad(5, z, 15, z);
  const data = serialize(city);
  data.sections = Array.from({ length: 11 }, (_, i) => ({ axis: "x", first: cellIndex(5 + i, 20), width: 4 }));
  const copy = deserialize(data);
  assert.deepEqual(serialize(copy).sections, data.sections);
  assert.equal(copy.roads.nodes[cellIndex(10, 23)], copy.roads.nodes[cellIndex(10, 20)]);
});

test("broad crossings have a single signal and preserve it when widening", () => {
  const city = new BuildCity();
  city.budget = 10000;
  city.placeRoad(5, 20, 15, 20);
  city.placeRoad(9, 10, 9, 30);
  assert.ok(tapSignal(city, 9, 20).ok);
  assert.equal(buildRoad(city, planRoad(city, { ...request, width: 3 }), "direct"), null);
  assert.equal(buildRoad(city, planRoad(city, { ...request, ax: 9, az: 10, bx: 9, bz: 30 }), "direct"), null);
  const junctions = city.cells.flatMap((_, i) => city.isJunction(i % GRID, Math.floor(i / GRID)) ? [i] : []);
  assert.equal(junctions.length, 1);
  assert.equal(city.policies.signals.get(junctions[0]), 0);
  assert.ok(tapSignal(city, 10, 22).ok);
  assert.equal(city.policies.signals.get(junctions[0]), 1);
  assert.equal(city.policies.signals.size, 1);
  assert.equal(city.roads.links.get(junctions[0])?.length, 4);
});

test("a wide road ending at a side street has just one junction", () => {
  const city = new BuildCity();
  city.placeRoad(16, 15, 16, 28);
  assert.equal(buildRoad(city, planRoad(city, { ...request, width: 3 }), "direct"), null);
  assert.deepEqual([...city.roads.links.values()].filter((a) => a.length >= 3).map((a) => a.length), [3]);
});

test("2, 4 and 8 lanes let 1, 2 and 4 cars travel abreast in one direction", () => {
  for (const [width, lanes] of [[1, 1], [2, 2], [3, 4]] as const) {
    const city = new BuildCity();
    assert.equal(buildRoad(city, planRoad(city, { ...request, width }), "direct"), null);
    assert.ok([...city.roads.links.values()].every((links) => links.length <= 2));
    const traffic = new Traffic();
    const queue = (traffic as unknown as { queue: object[] }).queue;
    // Start beyond the entrance taper where every lane is open.
    for (let i = 0; i < lanes; i++) queue.push({ at: 0, from: cellIndex(10, 20), to: cellIndex(15, 20), kind: 0, hour: 7 });
    traffic.step(city, 0.1, 0);
    assert.equal(new Set(traffic.cars.map((c) => c.z)).size, lanes);
    for (let i = 0; i < 120; i++) traffic.step(city, 0.1, 1);
    assert.equal(traffic.hourTrip.count, lanes);
    assert.equal(traffic.gaveUp, 0);
  }
});

test("three cells fit four evenly spaced lanes each way between the kerbs", () => {
  for (const horizontal of [true, false]) {
    const city = new BuildCity();
    const line = horizontal ? { ax: 5, az: 10, bx: 18, bz: 10 } : { ax: 10, az: 5, bx: 10, bz: 18 };
    assert.equal(buildRoad(city, planRoad(city, { ...line, width: 3, side: 1 }), "direct"), null);
    const traffic = new Traffic();
    const queue = (traffic as unknown as { queue: object[] }).queue;
    const at = (t: number) => horizontal ? cellIndex(t, 10) : cellIndex(10, t);
    for (const [from, to] of [[at(6), at(17)], [at(17), at(6)]])
      for (let i = 0; i < 4; i++) queue.push({ at: 0, from, to, kind: 0, hour: 7 });
    traffic.step(city, 0.1, 0);
    const lateral = horizontal ? "z" : "x";
    const offsets = traffic.cars.map((c) => Math.round((c[lateral] - cellCentre(11, 11)[lateral]) * 100));
    assert.deepEqual(offsets.sort((a, b) => a - b), [-945, -675, -405, -135, 135, 405, 675, 945]);
  }
});

test("tapers match the narrow road, stay within the purchased strip and work on both axes", () => {
  for (const horizontal of [true, false]) for (const side of [-1, 1] as const) {
    for (const [narrow, wide] of [[1, 2], [1, 3], [2, 3]] as const) {
      const city = new BuildCity();
      city.budget = 10000;
      const road = (a: number, b: number, width: RoadWidth) => {
        const line = horizontal ? { ax: a, az: 12, bx: b, bz: 12 } : { ax: 12, az: a, bx: 12, bz: b };
        assert.equal(buildRoad(city, planRoad(city, { ...line, width, side }), "direct"), null);
      };
      road(1, 23, narrow);
      road(5, 18, wide);
      const at = (n: number) => {
        const i = horizontal ? cellIndex(n, 12) : cellIndex(12, n);
        const id = city.roads.nodes[i];
        return city.roads.tapers.get(id);
      };
      const expected = { mid: 12 + side * (narrow - 1) / 2, width: narrow, lanes: narrow };
      assert.deepEqual(at(5)!(0), expected);
      assert.deepEqual(at(18)!(1), expected);
      assert.equal(at(11), undefined);
      const wideMid = 12 + side * (wide - 1) / 2;
      let previous = expected;
      for (let n = 5; at(n); n++) {
        const sample = at(n)!;
        assert.deepEqual(sample(0), previous);
        for (const t of [0.25, 0.5, 0.75, 1]) {
          const p = sample(t);
          assert.ok(p.width >= previous.width && p.width <= wide);
          assert.ok(Math.abs(p.mid - wideMid) + p.width / 2 <= wide / 2 + 1e-8);
          previous = p;
        }
      }
      assert.equal(previous.width, wide);
    }
  }
});

test("cars merge from four lanes to one without leaving the tapered roadway or giving up", () => {
  const city = new BuildCity();
  city.placeRoad(5, 20, 24, 20);
  assert.equal(buildRoad(city, planRoad(city, { ...request, ax: 1, bx: 17, width: 3 }), "direct"), null);
  const traffic = new Traffic();
  const queue = (traffic as unknown as { queue: object[] }).queue;
  for (let i = 0; i < 4; i++) queue.push({ at: 0, from: cellIndex(7, 20), to: cellIndex(23, 20), kind: 0, hour: 7 });
  for (let i = 0; i < 360; i++) {
    traffic.step(city, 0.1, 1);
    for (const car of traffic.cars) {
      const u = car.x / 8 + GRID / 2;
      const id = city.roads.nodes[cellIndex(Math.floor(u), 20)];
      const p = city.roads.tapers.get(id)?.(u % 1);
      if (p) assert.ok(Math.abs(car.z / 8 + GRID / 2 - 0.5 - p.mid) < p.width / 2);
    }
  }
  assert.equal(traffic.hourTrip.count, 4);
  assert.equal(traffic.gaveUp, 0);
});
