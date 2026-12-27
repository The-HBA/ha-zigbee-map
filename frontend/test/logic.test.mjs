import assert from "node:assert/strict";
import { test } from "node:test";

import * as L from "../src/logic.ts";

const limits = { lqi_weak: 50, lqi_good: 100 };
const link = (a, b, ab, ba) => ({ a, b, ab, ba, ra: 0, rb: 0, child: null, weak: Math.min(ab ?? 999, ba ?? 999) });
const device = (more) => ({ ieee: "x", name: "lamp", type: "Router", model: null, vendor: null, room: null, room_from: null, suggested: null, position: null, online: null, last_seen: null, battery: null, ha_device: null, joined: true, scanned: true, answered: true, best: 120, links: 1, ...more });

test("no data is not a weak signal", () => {
  assert.equal(L.quality(null, limits), "none");
  assert.equal(L.quality(0, limits), "weak");
  assert.equal(L.quality(50, limits), "fair");
  assert.equal(L.quality(100, limits), "good");
});

test("which links are drawn", () => {
  const links = [link("a", "b", 200, 40), link("a", "c", 90, 80), link("b", "c", 30, null)];
  assert.deepEqual(L.linksToShow(links, "best", null, limits, "weaker").map(L.linkKey), ["a|b", "a|c"]);
  assert.deepEqual(L.linksToShow(links, "weak", null, limits, "weaker").map(L.linkKey), ["a|b", "b|c"]);
  assert.deepEqual(L.linksToShow(links, "weak", null, limits, "stronger").map(L.linkKey), ["b|c"]);
  assert.equal(L.linksToShow(links, "none", null, limits, "weaker").length, 0);
  // A chosen device shows all its links, whatever the filter.
  assert.equal(L.linksToShow(links, "none", "c", limits, "weaker").length, 2);
});

test("both directions of a neighbour", () => {
  const [one] = L.neighbours("b", [link("a", "b", 200, 40)]);
  assert.deepEqual([one.ieee, one.hears, one.heard], ["a", 40, 200]);
});

test("filters", () => {
  const f = (more) => ({ ...L.NO_FILTER, ...more });
  assert.ok(L.matches(device({}), f({}), limits));
  assert.ok(!L.matches(device({ online: null }), f({ state: "offline" }), limits));
  assert.ok(L.matches(device({ online: false }), f({ state: "offline" }), limits));
  assert.ok(L.matches(device({ best: null }), f({ state: "nodata" }), limits));
  assert.ok(!L.matches(device({ best: null }), f({ state: "weak" }), limits));
  assert.ok(L.matches(device({ suggested: { area_id: "hall" } }), f({ room: "hall" }), limits));
  assert.ok(!L.matches(device({ room: "attic", suggested: { area_id: "hall" } }), f({ room: "hall" }), limits));
});

test("pixels and metres go back and forth, also turned", () => {
  const place = { scale: 0.01, angle: 0.4, tx: 3, ty: -2 };
  const [x, y] = L.toImage(place, L.toPlan(place, [120, 480]));
  assert.ok(Math.abs(x - 120) < 1e-9 && Math.abs(y - 480) < 1e-9);
});

test("fit and zoom keep the point under the finger", () => {
  const fitted = L.fit({ left: 0, top: 0, right: 10, bottom: 5 }, 416, 216);
  assert.equal(fitted.k, 40);
  // Room left free above moves the plan down.
  assert.equal(L.fit({ left: 0, top: 0, right: 10, bottom: 5 }, 416, 240, 8, 32, 8).oy, 32);
  const near = L.zoomed(fitted, 2, [100, 60], fitted);
  assert.ok(Math.abs((100 - near.ox) / near.k - (100 - fitted.ox) / fitted.k) < 1e-9);
  assert.equal(L.zoomed(fitted, 1000, [0, 0], fitted).k, 1200);
});

test("scale bar and straight lines", () => {
  assert.deepEqual(L.scaleBar(50), { metres: 2, pixels: 100 });
  assert.deepEqual(L.straightened([0, 0], [100, 3]), [100, 0]);
  assert.deepEqual(L.straightened([0, 0], [2, -100]), [0, -100]);
  assert.deepEqual(L.straightened([0, 0], [100, 30]), [100, 30]);
});

test("names never lie on each other, the chosen one always shows", () => {
  const at = (id, x, rank) => ({ id, x, y: 0, width: 60, rank });
  assert.deepEqual([...L.placeLabels([at("a", 0, 2), at("b", 30, 1), at("c", 200, 2)])].sort(), ["b", "c"]);
  assert.ok(L.placeLabels([at("a", 0, 1), at("b", 10, -1)]).has("b"));
});

test("how far back the kept scans reach", () => {
  const s = (more) => ({ schedule_mode: "daily", schedule_hours: 6, ...more });
  assert.equal(L.reach(s({}), 30), "about 30 days");
  assert.equal(L.reach(s({ schedule_mode: "hours" }), 30), "about 8 days");
  assert.equal(L.reach(s({ schedule_mode: "weekly" }), 30), "about 7 months");
  assert.equal(L.reach(s({ schedule_mode: "off" }), 30), "");
  assert.equal(L.reach(s({}), 0), "");
});

test("words", () => {
  assert.equal(L.ago(0, 3 * 3600e3), "3 h ago");
  assert.equal(L.ago(0, 72 * 3600e3), "3 days ago");
  assert.equal(L.duration(75), "75 s");
  assert.equal(L.duration(200), "3 min 20 s");
  assert.equal(L.bytes(3900), "3.9 kB");
  assert.equal(L.bytes(640000), "640 kB");
});

test("what needs a look, worst first", () => {
  assert.equal(L.problem(device({}), limits), null);
  assert.equal(L.problem(device({ online: false, best: 20 }), limits).word, "Offline");
  assert.equal(L.problem(device({ best: null }), limits).quality, "none");
  assert.equal(L.problem(device({ best: null, scanned: false }), limits), null);
});

test("battery devices show all their links, and the weaker claims are marked", () => {
  const child = (a, b, lqi, of) => ({ ...link(a, b, lqi, null), child: of });
  const links = [link("a", "b", 200, 190), child("a", "s", 90, "s"), child("b", "s", 60, "s"), child("a", "c", 50, "c"), child("b", "c", 40, "c")];
  const battery = new Set(["s"]);
  assert.deepEqual(L.linksToShow(links, "best", null, limits, "weaker", battery).map(L.linkKey), ["a|b", "a|s", "b|s", "a|c"]);
  assert.deepEqual([...L.doubtful(links, battery)], ["b|s"]); // a router that is called a child is not doubtful
  assert.equal(L.claims("s", links).length, 2);
});

test("the rooms of a floor", () => {
  const at = (floor, area) => device({ room: area, position: floor && { floor, x: 0, y: 0 } });
  const devices = [at("g", "hall"), at("f", "attic"), at(null, "cellar")];
  const shapes = [{ id: "1", floor: "g", area: "study", path: [] }];
  assert.deepEqual([...L.roomsOn("g", 2, devices, shapes)], ["study", "hall"]);
  assert.deepEqual([...L.roomsOn("g", 1, devices, shapes)], ["study", "hall", "attic", "cellar"]);
});

test("drawing a room", () => {
  const same = (p) => p;
  const room = L.box([0, 0], [4, 2]);
  assert.equal(L.pathData(room, true, same), "M0.0 0.0L4.0 0.0L4.0 2.0L0.0 2.0L0.0 0.0Z");
  assert.ok(L.canClose(room) && !L.canClose(room.slice(0, 2)));
  assert.deepEqual(L.divided(room, 3)[4].p, [0, 1]); // the edge back to the start
  const bent = L.bent(room, 1);
  assert.ok(bent[1].i && bent[1].o && L.canClose(bent.slice(0, 2)));
  assert.deepEqual(L.bent(bent, 1), room);
  // Dividing a curve keeps its form: the new point lies on it.
  const curve = [{ p: [0, 0], i: null, o: [0, 4] }, { p: [4, 0], i: [4, 4], o: null }];
  assert.deepEqual(L.divided(curve, 0)[1], { p: [2, 3], i: [1, 3], o: [3, 3] });
  assert.deepEqual(L.movedPath(curve, ([x, y]) => [x + 1, y])[0], { p: [1, 0], i: null, o: [1, 4] });
});

test("corners snap to corners, else into line", () => {
  const targets = [[0, 0], [10, 5]];
  assert.deepEqual(L.snapped([9.4, 5.4], targets, 1), [10, 5]);
  assert.deepEqual(L.snapped([9.7, 2], targets, 1), [10, 2]);
  assert.deepEqual(L.snapped([4, 2], targets, 1), [4, 2]);
});

/** A picture of black strokes [x, y, width, height] on white, or the other way round. */
const picture = (w, h, strokes, dark = false) => {
  const grey = new Uint8Array(w * h).fill(dark ? 20 : 250);
  for (const [x, y, sw, sh] of strokes) for (let r = y; r < y + sh; r++) grey.fill(dark ? 230 : 40, r * w + x, r * w + x + sw);
  return grey;
};
const HOME = [[20, 20, 360, 10], [20, 270, 360, 10], [20, 20, 10, 260], [370, 20, 10, 260], [200, 30, 6, 240], [60, 150, 60, 1]];

test("the walls of a picture, without its thin lines", () => {
  for (const dark of [false, true]) {
    const walls = L.findWalls(picture(400, 300, HOME, dark), 400, 300);
    const at = (way) => walls.filter((w) => w.way === way).map((w) => w.at).sort((a, b) => a - b);
    assert.deepEqual(at("v"), [25, 203, 375]);
    assert.deepEqual([...new Set(at("h"))], [25, 275]);
    assert.equal(walls.find((w) => w.at === 203).half, 3);
  }
  assert.deepEqual(L.findWalls(new Uint8Array(100).fill(255), 10, 10), []);
});

test("corners go onto walls, devices onto their side of one", () => {
  const walls = L.findWalls(picture(400, 300, HOME), 400, 300);
  assert.deepEqual(L.onWalls([210, 34], walls, 8), [203, 25]);
  assert.deepEqual(L.onWalls([210, 100], walls, 8), [203, null]);
  assert.deepEqual(L.onWalls([100, 100], walls, 8), [null, null]);
  assert.deepEqual(L.besideWall([211, 100], walls, 8), [206, 100]);
  assert.deepEqual(L.besideWall([195, 100], walls, 8), [200, 100]);
  assert.deepEqual(L.besideWall([202, 100], walls, 8), [200, 100]);
  assert.deepEqual(L.besideWall([100, 150], walls, 8), [100, 150]);
});

test("marks stand beside the walls, not over them", () => {
  const walls = L.findWalls(picture(400, 300, HOME), 400, 300); // the upright one in the middle covers 200 to 206
  const at = (p, radius = 12) => L.clearOfWalls(p, walls, radius);
  assert.deepEqual(at([206, 100]), [218, 100]);
  assert.deepEqual(at([200, 100]), [188, 100]);
  assert.deepEqual(at([212, 100]), [218, 100]); // too near counts too, so a mark never jumps while it moves away
  assert.deepEqual(at([230, 100]), [230, 100]);
  assert.deepEqual(at([206, 30]), [218, 42]); // a corner
  assert.deepEqual(at([203, 100]), [203, 100]); // in the wall on purpose
  assert.deepEqual(at([206, 150], 100), [288, 150]); // no room for it: the middle between the walls
  assert.deepEqual(at([206, 100], 2), [208, 100]); // zoomed in
});
