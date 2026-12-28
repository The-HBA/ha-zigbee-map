/**
 * Estimates of the signal between the devices, for the coloured areas, a new router's place and unknown devices.
 *
 * Learned from this home's own links: LQI = start + metres * slope + walls crossed * loss. With few links the
 * typical values below weigh more. Everything here is an estimate and is called that on the page. No drawing here.
 */
import { boxOf, floorBox, toImage, toPlan, type Wall } from "./logic";
import type { Device, Floor, Link, Point, Settings, Unknown } from "./types";

export interface Model {
  start: number;
  slope: number;
  wall: number;
  /** How many links it was learned from, and how far off it is on average. */
  links: number;
  error: number;
  /** How much better or worse a router does than the average, by ieee. */
  own: Map<string, number>;
}

/** Typical for Zigbee indoors: what the model starts from, and how far this home may pull it away. */
const TYPICAL = [210, -10, -14];
const SPREAD = [60, 8, 15];
const NOISE = 25;
export const ENOUGH_LINKS = 12;

type Placed = Device & { position: NonNullable<Device["position"]> };
const placedOn = (device: Device, floor: string): device is Placed => device.position?.floor === floor;
const far = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const spot = (device: Placed): Point => [device.position.x, device.position.y];

/** How many of the picture's walls lie between two points of the picture. */
export function wallsBetween([x1, y1]: Point, [x2, y2]: Point, walls: Wall[]): number {
  let count = 0;
  for (const wall of walls) {
    const [p, q, r, s] = wall.way === "v" ? [x1, x2, y1, y2] : [y1, y2, x1, x2];
    // A device that is mounted on a wall is on its own side of it.
    if (Math.abs(p - wall.at) <= wall.half * 1.5 || Math.abs(q - wall.at) <= wall.half * 1.5 || p < wall.at === q < wall.at) continue;
    const across = r + ((wall.at - p) / (q - p)) * (s - r);
    if (across >= wall.from && across <= wall.to) count++;
  }
  return count;
}

/** Solve a small system of equations (Gauss); the matrix always has a solution here. */
function solved(matrix: number[][], right: number[]): number[] {
  const rows = matrix.map((row, i) => [...row, right[i]]);
  for (let i = 0; i < rows.length; i++) {
    const pivot = rows.slice(i).reduce((best, row, k) => (Math.abs(row[i]) > Math.abs(rows[best][i]) ? i + k : best), i);
    [rows[i], rows[pivot]] = [rows[pivot], rows[i]];
    for (let j = 0; j < rows.length; j++) {
      if (j === i) continue;
      const by = rows[j][i] / rows[i][i];
      for (let k = i; k <= rows.length; k++) rows[j][k] -= by * rows[i][k];
    }
  }
  return rows.map((row, i) => row[rows.length] / row[i]);
}

/** Learn from the links between routers whose places are known. `walls` are those of each floor's picture. */
export function learn(devices: Device[], links: Link[], floors: Floor[], walls: Map<string, Wall[]>): Model {
  const routers = new Map(devices.filter((d) => d.type !== "EndDevice" && d.position && !d.position.auto).map((d) => [d.ieee, d as Placed]));
  const samples: { a: string; b: string; x: number[]; y: number }[] = [];
  for (const link of links) {
    const [a, b] = [routers.get(link.a), routers.get(link.b)];
    const floor = a && floors.find((f) => f.id === a.position.floor);
    if (!a || !b || !floor?.scaled || b.position.floor !== floor.id) continue;
    const between = wallsBetween(toImage(floor, spot(a)), toImage(floor, spot(b)), walls.get(floor.id) ?? []);
    samples.push({ a: link.a, b: link.b, x: [1, far(spot(a), spot(b)), between], y: link.weak });
  }
  const matrix = SPREAD.map((s, i) => SPREAD.map((_, j) => (i === j ? (NOISE / s) ** 2 : 0)));
  const right = SPREAD.map((s, i) => TYPICAL[i] * (NOISE / s) ** 2);
  for (const { x, y } of samples)
    for (let i = 0; i < 3; i++) {
      right[i] += x[i] * y;
      for (let j = 0; j < 3; j++) matrix[i][j] += x[i] * x[j];
    }
  const [start, slope, wall] = solved(matrix, right);
  const model: Model = { start, slope: Math.min(-1, slope), wall: Math.min(0, wall), links: samples.length, error: 0, own: new Map() };
  const rest = samples.map(({ a, b, x, y }) => ({ a, b, off: y - (model.start + model.slope * x[1] + model.wall * x[2]) }));
  model.error = rest.length ? Math.sqrt(rest.reduce((sum, r) => sum + r.off ** 2, 0) / rest.length) : NOISE;
  for (const ieee of routers.keys()) {
    const mine = rest.filter((r) => r.a === ieee || r.b === ieee);
    model.own.set(ieee, mine.reduce((sum, r) => sum + r.off, 0) / (mine.length + 4));
  }
  return model;
}

export const confidence = (model: Model): "low" | "medium" => (model.links >= ENOUGH_LINKS && model.error <= 40 ? "medium" : "low");

/** One floor, ready for many questions: places in metres in, LQI out. */
export class Field {
  readonly routers: Placed[];
  private readonly walls: Wall[];
  private readonly at: Point[];
  private readonly measured: { at: Point; off: number }[];

  constructor(
    readonly floor: Floor,
    readonly model: Model,
    walls: Wall[],
    devices: Device[],
  ) {
    this.walls = walls;
    // Those that are off, and those that people switch off, cannot be relied on.
    this.routers = devices.filter((d): d is Placed => d.type !== "EndDevice" && placedOn(d, floor.id) && usable(d));
    this.at = this.routers.map((d) => toImage(floor, spot(d)));
    this.measured = [];
    for (const device of devices) {
      if (!placedOn(device, floor.id) || device.position.auto || device.best === null || device.type === "Coordinator") continue;
      const at = spot(device);
      const expected = this.guess(at, device.ieee).lqi;
      if (expected !== null) this.measured.push({ at, off: Math.max(-120, Math.min(60, device.best - expected)) });
    }
  }

  /** From one place to another, for an average device. */
  between(from: Point, to: Point): number {
    const [a, b] = [toImage(this.floor, from), toImage(this.floor, to)];
    return this.fall(a, b);
  }

  private fall(a: Point, b: Point): number {
    return this.model.start + this.model.slope * far(a, b) * this.floor.scale + this.model.wall * wallsBetween(a, b, this.walls);
  }

  /** The best router for a place and what it would give, not looking at what was measured nearby. */
  guess(place: Point, without?: string): { lqi: number | null; router: string | null } {
    const p = toImage(this.floor, place);
    let [best, router]: [number | null, string | null] = [null, null];
    this.routers.forEach((device, i) => {
      if (device.ieee === without) return;
      const straight = this.model.start + this.model.slope * far(p, this.at[i]) * this.floor.scale + (this.model.own.get(device.ieee) ?? 0);
      if (best !== null && straight <= best) return; // walls only make it worse
      const lqi = straight + this.model.wall * wallsBetween(p, this.at[i], this.walls);
      if (best === null || lqi > best) [best, router] = [lqi, device.ieee];
    });
    return { lqi: best === null ? null : clamped(best), router };
  }

  /** The same, pulled toward what the devices nearby really measured. */
  value(place: Point): number | null {
    const { lqi } = this.guess(place);
    if (lqi === null) return null;
    let [sum, weight] = [0, 0.4];
    for (const { at, off } of this.measured) {
      const w = Math.exp(-((far(at, place) / 1.8) ** 2));
      sum += w * off;
      weight += w;
    }
    return clamped(lqi + sum / weight);
  }

  /** Is a place inside the home? With walls on at least three sides, so an open door does no harm. */
  inside(place: Point): boolean {
    if (this.walls.length < 4) return true;
    const [x, y] = toImage(this.floor, place);
    const sides = new Set<string>();
    for (const wall of this.walls) {
      const [along, across] = wall.way === "v" ? [y, x] : [x, y];
      if (Math.abs(across - wall.at) <= wall.half && along >= wall.from && along <= wall.to) return true;
      if (along >= wall.from && along <= wall.to) sides.add(`${wall.way}${across < wall.at}`);
    }
    return sides.size >= 3;
  }

  /** Is there a wall to put a socket in? */
  nearWall(place: Point, metres: number): boolean {
    if (!this.walls.length) return true;
    const [x, y] = toImage(this.floor, place);
    const reach = metres / this.floor.scale;
    return this.walls.some((wall) => {
      const [along, across] = wall.way === "v" ? [y, x] : [x, y];
      return along >= wall.from && along <= wall.to && Math.abs(across - wall.at) <= reach + wall.half;
    });
  }

  /** The middles of squares that cover the home, in metres. */
  spots(step: number): Point[] {
    const box = this.box();
    const result: Point[] = [];
    for (let y = box.top + step / 2; y < box.bottom; y += step)
      for (let x = box.left + step / 2; x < box.right; x += step) if (this.inside([x, y])) result.push([x, y]);
    return result;
  }

  /** The home on the picture, or the whole picture. */
  box(): ReturnType<typeof boxOf> {
    if (this.walls.length < 4) return floorBox(this.floor);
    const ends = this.walls.flatMap(({ way, at, from, to }): Point[] => (way === "v" ? [[at, from], [at, to]] : [[from, at], [to, at]]));
    return boxOf(ends.map((p) => toPlan(this.floor, p)));
  }
}

const clamped = (lqi: number): number => Math.max(0, Math.min(255, lqi));

/** Can others count on this router? */
export const usable = (device: Device): boolean => device.online !== false && device.joined !== false && !device.wall_off && device.answered !== false;

// ------------------------------------------------------------------------- the coloured areas

export interface Raster {
  /** In metres: the left top corner, and the size of one square. */
  left: number;
  top: number;
  step: number;
  columns: number;
  rows: number;
  /** LQI of each square, row by row; -1 outside the home. */
  values: Float32Array;
}

/** Spots between two open doors see too few walls: what the home surrounds is part of it. */
function filled(columns: number, rows: number, inside: (i: number) => boolean): boolean[] {
  const home = Array.from({ length: columns * rows }, (_, i) => inside(i));
  const outside = new Set<number>();
  const look = (x: number, y: number): void => {
    const i = y * columns + x;
    if (x >= 0 && y >= 0 && x < columns && y < rows && !home[i]) outside.add(i);
  };
  for (let x = 0; x < columns; x++) [0, rows - 1].forEach((y) => look(x, y));
  for (let y = 0; y < rows; y++) [0, columns - 1].forEach((x) => look(x, y));
  for (const i of outside) {
    const [x, y] = [i % columns, Math.floor(i / columns)];
    look(x - 1, y);
    look(x + 1, y);
    look(x, y - 1);
    look(x, y + 1);
  }
  return home.map((_, i) => !outside.has(i));
}

export function raster(field: Field, most = 5000): Raster | null {
  if (!field.routers.length || !field.floor.scaled) return null;
  const box = field.box();
  const step = Math.max(0.15, Math.sqrt(((box.right - box.left) * (box.bottom - box.top)) / most));
  const columns = Math.max(1, Math.ceil((box.right - box.left) / step));
  const rows = Math.max(1, Math.ceil((box.bottom - box.top) / step));
  const values = new Float32Array(columns * rows);
  const middle = (i: number): Point => [box.left + ((i % columns) + 0.5) * step, box.top + (Math.floor(i / columns) + 0.5) * step];
  const inside = filled(columns, rows, (i) => field.inside(middle(i)));
  for (let i = 0; i < values.length; i++) values[i] = inside[i] ? (field.value(middle(i)) ?? -1) : -1;
  return { left: box.left, top: box.top, step, columns, rows, values };
}

export type Colour = [number, number, number];

/** From weak over fair to good, without steps, so that no border looks more exact than it is. */
export function colourOf(lqi: number, limits: Pick<Settings, "lqi_weak" | "lqi_good">, [good, fair, weak]: [Colour, Colour, Colour]): Colour {
  const middle = (limits.lqi_weak + limits.lqi_good) / 2;
  const [low, high] = [limits.lqi_weak * 0.7, limits.lqi_good * 1.3];
  const mix = (a: Colour, b: Colour, t: number): Colour => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * Math.max(0, Math.min(1, t)))) as Colour;
  return lqi < middle ? mix(weak, fair, (lqi - low) / (middle - low)) : mix(fair, good, (lqi - middle) / (high - middle));
}

/** The share of the home with a good, fair and weak signal, in percent. */
export function shares(area: Raster, limits: Pick<Settings, "lqi_weak" | "lqi_good">): { good: number; fair: number; weak: number } {
  const inside = area.values.filter((v) => v >= 0);
  const part = (test: (v: number) => boolean): number => Math.round((100 * inside.filter(test).length) / (inside.length || 1));
  const [good, weak] = [part((v) => v >= limits.lqi_good), part((v) => v < limits.lqi_weak)];
  return { good, fair: 100 - good - weak, weak };
}

// ------------------------------------------------------------------------- a place for a new router

export interface NewPlace {
  at: Point;
  /** The devices that would hear it better than what they have. */
  helps: { ieee: string; before: number; after: number }[];
  /** Square metres that are weak now and would not be. */
  area: number;
  /** The router it would talk to, and how well. */
  via: string;
  lqi: number;
}

export function newPlaces(field: Field, devices: Device[], limits: Pick<Settings, "lqi_weak" | "lqi_good">, count = 3): NewPlace[] {
  if (!field.routers.length || !field.floor.scaled) return [];
  const { lqi_weak: weak, lqi_good: good } = limits;
  const needs = devices
    .filter((d): d is Placed => placedOn(d, field.floor.id) && d.type !== "Coordinator" && d.best !== null && d.best < good && d.online !== false)
    .map((d) => {
      const expected = field.guess(spot(d), d.ieee).lqi ?? d.best!;
      // Its own aerial: a device behind metal stays behind metal.
      return { ieee: d.ieee, at: spot(d), now: d.best!, own: Math.max(-90, Math.min(30, (d.best! - expected) / 2)) };
    });
  const squares = field.spots(1).map((at) => ({ at, now: field.value(at) ?? 0 }));
  const candidates = field
    .spots(0.5)
    .filter((at) => field.nearWall(at, 0.6))
    .map((at) => ({ at, up: field.guess(at) }))
    .filter(({ up }) => up.lqi !== null && up.lqi >= (weak + good) / 2);
  const result: NewPlace[] = [];
  while (result.length < count) {
    let best: { place: NewPlace; score: number } | null = null;
    for (const { at, up } of candidates) {
      if (result.some((other) => far(other.at, at) < 2.5)) continue;
      const helps: NewPlace["helps"] = [];
      let score = 0;
      for (const need of needs) {
        // A chain is as good as its worse link.
        const after = Math.min(up.lqi!, clamped(field.between(at, need.at) + need.own));
        if (after < need.now + 15 || after < weak) continue;
        helps.push({ ieee: need.ieee, before: need.now, after: Math.round(after) });
        score += (Math.min(good, after) - need.now) * (need.now < weak ? 2 : 1);
      }
      const area = squares.filter((s) => s.now < weak && Math.min(up.lqi!, field.between(at, s.at)) >= weak).length;
      score += area * 4;
      if (!best || score > best.score) best = { place: { at, helps, area, via: up.router!, lqi: Math.round(up.lqi!) }, score };
    }
    if (!best || best.score < 40) break;
    const { place } = best;
    place.helps.sort((a, b) => b.after - b.before - (a.after - a.before));
    result.push(place);
    for (const need of needs) need.now = Math.max(need.now, place.helps.find((h) => h.ieee === need.ieee)?.after ?? 0);
    for (const s of squares) s.now = Math.max(s.now, Math.min(place.lqi, field.between(place.at, s.at)));
  }
  return result;
}

// ------------------------------------------------------------------------- unknown devices

/** Where an unknown device probably is: the place that fits best to how well the routers hear it. */
export function whereabouts(unknown: Unknown, devices: Device[], fields: Map<string, Field>): { floor: string; at: Point; heard: number } | null {
  const byId = new Map(devices.map((d) => [d.ieee, d]));
  const heard = unknown.heard.flatMap(({ ieee, lqi }) => {
    const device = byId.get(ieee);
    return device?.position && lqi > 0 ? [{ ieee, lqi, floor: device.position.floor, at: spot(device as Placed) }] : [];
  });
  if (!heard.length) return null;
  const floor = heard.reduce((a, b) => (b.lqi > a.lqi ? b : a)).floor;
  const field = fields.get(floor);
  const here = heard.filter((h) => h.floor === floor);
  if (!field || !field.floor.scaled || here.length < 2) return null;
  let best: { at: Point; off: number } | null = null;
  for (const at of field.spots(0.5)) {
    let off = 0;
    for (const h of here) off += (h.lqi / 100) * (field.between(h.at, at) + (field.model.own.get(h.ieee) ?? 0) - h.lqi) ** 2;
    if (!best || off < best.off) best = { at, off };
  }
  return best && { floor, at: best.at, heard: here.length };
}
