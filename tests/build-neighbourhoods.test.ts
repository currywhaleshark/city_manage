import assert from "node:assert/strict";
import test from "node:test";
import { BuildCity, cellIndex } from "../src/build/city";
import { householdsIn } from "../src/build/neighbourhoods";
import { buildRoad, planRoad } from "../src/build/roads";
import { deserialize, serialize } from "../src/build/save";

function areas(city: BuildCity) {
  return city.neighbourhoods.areas;
}

test("only edge-connected residential land forms a block, including empty plots", () => {
  const city = new BuildCity();
  assert.deepEqual(areas(city), []);
  city.paintZone(0, 18, 1, 18, "residential");
  city.paintZone(2, 19, 3, 19, "residential");
  city.paintZone(1, 19, 1, 19, "commercial");
  assert.deepEqual(areas(city).map((a) => a.cells.length), [2, 2]);
  city.paintZone(1, 19, 1, 19, "residential");
  assert.equal(areas(city).length, 1);
  assert.equal(areas(city)[0].blocks.length, 1);
  assert.equal(householdsIn(city, areas(city)[0]), 0);
});

test("facing blocks share a neighbourhood across a long local street, but split at a wide road", () => {
  const city = new BuildCity();
  city.paintZone(1, 19, 4, 19, "residential");
  city.paintZone(1, 21, 2, 22, "residential");
  const [both] = areas(city);
  assert.equal(both.blocks.length, 2);
  assert.equal(both.cells.length, 8);
  city.placeRoad(5, 20, 14, 20);
  assert.equal(areas(city).length, 1);
  const plan = planRoad(city, { ax: 1, az: 20, bx: 4, bz: 20, width: 2, side: 1 });
  assert.equal(buildRoad(city, plan, "direct"), null);
  const split = areas(city);
  assert.equal(split.length, 2);
  assert.equal(split[0].id, both.id);
  assert.notEqual(split[1].id, both.id);
  city.clearArea(1, 20, 4, 21);
  city.placeRoad(1, 20, 4, 20);
  city.paintZone(1, 21, 2, 21, "residential");
  assert.deepEqual(areas(city).map((a) => a.id), [both.id]);
});

test("a bridge does not merge the two banks and a vertical through road separates homes", () => {
  const city = new BuildCity();
  city.placeRoad(0, 20, 39, 20);
  const vertical = planRoad(city, { ax: 10, az: 12, bx: 10, bz: 23, width: 2, side: 1 });
  assert.equal(buildRoad(city, vertical, "direct"), null);
  city.paintZone(9, 17, 12, 19, "residential");
  city.paintZone(24, 19, 30, 19, "residential");
  assert.equal(areas(city).length, 4);
  assert.equal(city.neighbourhoods.byCell.has(cellIndex(27, 20)), false);
});

test("infill and household changes keep identities, apartments count once, and old saves still work", () => {
  const city = new BuildCity();
  city.paintZone(2, 18, 4, 19, "residential");
  const original = areas(city)[0].id;
  const tower = city.addLot("residential", 2, 18, 2, 4, 0, 40);
  city.addLot("residential", 4, 19, 1, 1, 0, 1);
  city.paintZone(0, 18, 0, 19, "residential");
  const village = areas(city)[1];
  assert.equal(village.id, original);
  assert.equal(householdsIn(city, village), 41);
  tower.occupants = 50;
  assert.equal(householdsIn(city, village), 51);
  const save = JSON.parse(JSON.stringify(serialize(city)));
  assert.deepEqual(areas(deserialize(save)), areas(city));
  delete save.neighbourhoods;
  assert.equal(areas(deserialize(save)).length, 2);
  city.clearArea(0, 18, 4, 19);
  assert.deepEqual(areas(city), []);
});
