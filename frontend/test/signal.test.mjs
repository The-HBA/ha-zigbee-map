import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./load.mjs";

const S = await load("signal");
const limits = { lqi_weak: 50, lqi_good: 100 };
// A home of 12 by 8 m at 100 pixels a metre, with one wall down the middle that has a door.
const floor = { id: "f", name: "Ground", image: "x", width: 1200, height: 800, scaled: true, scale: 0.01, angle: 0, tx: 0, ty: 0, line: null };
const wall = (way, at, from, to) => ({ way, at, from, to, half: 5 });
const walls = [wall("v", 5, 0, 800), wall("v", 1195, 0, 800), wall("h", 5, 0, 1200), wall("h", 795, 0, 1200), wall("v", 600, 0, 500)];
const device = (ieee, x, y, more = {}) => ({ ieee, name: ieee, type: "Router", position: { floor: "f", x, y }, online: true, joined: true, answered: true, best: null, links: 1, ...more });
const truth = (a, b) => 200 - 12 * Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y) - 30 * S.wallsBetween([a.position.x * 100, a.position.y * 100], [b.position.x * 100, b.position.y * 100], walls);
const mesh = (routers) => routers.flatMap((a, i) => routers.slice(i + 1).map((b) => ({ a: a.ieee, b: b.ieee, ab: null, ba: null, ra: 0, rb: 0, child: null, weak: Math.max(0, Math.round(truth(a, b))) })));
const routers = [device("hub", 1, 1, { type: "Coordinator" }), device("a", 4, 1), device("b", 1, 6), device("c", 5, 7), device("d", 8, 1), device("e", 8, 7), device("f", 3, 4)];
const known = new Map([["f", walls]]);

test("walls between two places", () => {
  assert.equal(S.wallsBetween([100, 100], [900, 100], walls), 1);
  assert.equal(S.wallsBetween([100, 700], [900, 700], walls), 0); // through the door
  assert.equal(S.wallsBetween([100, 100], [600, 100], walls), 0); // mounted on that wall
  assert.equal(S.wallsBetween([100, 100], [100, 700], walls), 0);
});

test("the loss per metre and wall is learned from the links", () => {
  const model = S.learn(routers, mesh(routers), [floor], known);
  assert.ok(Math.abs(model.slope + 12) < 2, `slope ${model.slope}`);
  assert.ok(Math.abs(model.wall + 30) < 8, `wall ${model.wall}`);
  assert.equal(model.links, 21);
  assert.equal(S.confidence(model), "medium");
  // Without links: typical values, and it says so.
  const none = S.learn(routers, [], [floor], known);
  assert.deepEqual([Math.round(none.slope), Math.round(none.wall), none.links, S.confidence(none)], [-10, -14, 0, "low"]);
  // A floor without a scale teaches nothing about metres.
  assert.equal(S.learn(routers, mesh(routers), [{ ...floor, scaled: false }], known).links, 0);
});

test("the signal falls with the distance, inside the home only", () => {
  const model = S.learn(routers, mesh(routers), [floor], known);
  const field = new S.Field(floor, model, walls, routers);
  assert.ok(field.value([1.5, 1]) > field.value([11.5, 4]));
  assert.ok(field.inside([6, 7]) && !field.inside([13, 4]));
  const area = S.raster(field);
  assert.ok(area.values.every((v) => v === -1 || (v >= 0 && v <= 255)));
  const part = S.shares(area, limits);
  assert.equal(part.good + part.fair + part.weak, 100);
  assert.equal(S.raster(new S.Field(floor, model, walls, [])), null);
});

test("a router that is off or switched off at the wall does not count", () => {
  const model = S.learn(routers, mesh(routers), [floor], known);
  const field = new S.Field(floor, model, walls, [routers[0], { ...routers[4], wall_off: true }, { ...routers[5], online: false }]);
  assert.deepEqual(field.routers.map((r) => r.ieee), ["hub"]);
});

test("a measured device pulls the estimate near it", () => {
  const model = S.learn(routers, mesh(routers), [floor], known);
  const near = [4, 3];
  const plain = new S.Field(floor, model, walls, routers).value(near);
  const weak = new S.Field(floor, model, walls, [...routers, device("s", 4, 3, { type: "EndDevice", best: 20 })]);
  assert.ok(weak.value(near) < plain - 15);
  assert.ok(Math.abs(weak.value([1, 1]) - new S.Field(floor, model, walls, routers).value([1, 1])) < 8);
});

test("a new router goes where weak devices are, and still hears the old ones", () => {
  const few = [routers[0], device("a", 4, 1)];
  const model = S.learn(routers, mesh(routers), [floor], known);
  const weak = [device("s1", 11, 6, { type: "EndDevice", best: 25 }), device("s2", 11.5, 4, { type: "EndDevice", best: 30 })];
  const devices = [...few, ...weak];
  const field = new S.Field(floor, model, walls, devices);
  const [first] = S.newPlaces(field, devices, limits);
  assert.ok(first, "a place is found");
  assert.ok(first.helps.length && first.helps.every((h) => h.after >= h.before + 15));
  assert.ok(first.lqi >= 75);
  assert.ok(field.nearWall(first.at, 0.7));
  // Nothing to gain: nothing is suggested.
  assert.deepEqual(S.newPlaces(new S.Field(floor, model, walls, routers), routers, { lqi_weak: 5, lqi_good: 10 }), []);
});

test("an unknown device is guessed near those that hear it", () => {
  const model = S.learn(routers, mesh(routers), [floor], known);
  const fields = new Map([["f", new S.Field(floor, model, walls, routers)]]);
  const real = device("?", 9, 6);
  const heard = routers.map((r) => ({ ieee: r.ieee, lqi: Math.round(truth(r, real)) })).filter((h) => h.lqi > 0).sort((a, b) => b.lqi - a.lqi);
  const found = S.whereabouts({ ieee: "?", router: true, maker: null, heard }, routers, fields);
  assert.ok(Math.hypot(found.at[0] - 9, found.at[1] - 6) < 2.5, `${found.at}`);
  assert.equal(S.whereabouts({ ieee: "?", router: true, maker: null, heard: heard.slice(0, 1) }, routers, fields), null);
});

test("colours go from weak to good without a step", () => {
  const c = [[0, 0, 0], [100, 100, 100], [200, 200, 200]];
  assert.deepEqual(S.colourOf(0, limits, c), [200, 200, 200]);
  assert.deepEqual(S.colourOf(75, limits, c), [100, 100, 100]);
  assert.deepEqual(S.colourOf(200, limits, c), [0, 0, 0]);
});
