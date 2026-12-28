/** Everything that can be worked out without a page (tested in test/logic.test.mjs). */
import type { Device, Floor, Link, Point, RoomNode, ScanHead, Settings, Shape } from "./types";

export type Quality = "good" | "fair" | "weak" | "none";
export type Direction = "weaker" | "stronger";
export type LinkFilter = "best" | "weak" | "all" | "none";

export type Limits = Pick<Settings, "lqi_weak" | "lqi_good">;

export function quality(lqi: number | null, limits: Limits): Quality {
  if (lqi === null) return "none";
  if (lqi < limits.lqi_weak) return "weak";
  return lqi < limits.lqi_good ? "fair" : "good";
}

export const QUALITY_WORD: Record<Quality, string> = { good: "Good", fair: "Fair", weak: "Weak", none: "No data" };

/** The number a link is shown with: its weaker direction, unless the user asks for the stronger. */
export function linkValue(link: Link, direction: Direction = "weaker"): number {
  return direction === "weaker" ? link.weak : Math.max(link.ab ?? 0, link.ba ?? 0);
}

export const linkKey = (link: { a: string; b: string }): string => `${link.a}|${link.b}`;

/** The strongest link of every device, as a set of link keys. */
export function bestLinks(links: Link[], direction: Direction = "weaker"): Set<string> {
  const best = new Map<string, Link>();
  for (const link of links)
    for (const end of [link.a, link.b]) {
      const old = best.get(end);
      if (!old || linkValue(link, direction) > linkValue(old, direction)) best.set(end, link);
    }
  return new Set([...best.values()].map(linkKey));
}

/** ``best`` shows each router's best link and every link of the battery devices, which have few. */
export function linksToShow(
  links: Link[],
  filter: LinkFilter,
  selected: string | null,
  limits: Limits,
  direction: Direction,
  battery: Set<string> = new Set(),
): Link[] {
  if (selected) return links.filter((link) => link.a === selected || link.b === selected);
  if (filter === "none") return [];
  if (filter === "all") return links;
  if (filter === "weak") return links.filter((link) => quality(linkValue(link, direction), limits) === "weak");
  const best = bestLinks(links, direction);
  return links.filter((link) => best.has(linkKey(link)) || battery.has(link.a) || battery.has(link.b));
}

export interface Neighbour {
  ieee: string;
  link: Link;
  /** How well this device hears the other one, and is heard by it. */
  hears: number | null;
  heard: number | null;
}

export function neighbours(ieee: string, links: Link[]): Neighbour[] {
  return links
    .filter((link) => link.a === ieee || link.b === ieee)
    .map((link) =>
      link.a === ieee
        ? { ieee: link.b, link, hears: link.ab, heard: link.ba }
        : { ieee: link.a, link, hears: link.ba, heard: link.ab },
    )
    .sort((one, two) => two.link.weak - one.link.weak);
}

/** The links on which a router calls this device its child. A battery device uses only one of them. */
export const claims = (ieee: string, links: Link[]): Link[] => links.filter((link) => link.child === ieee);

/** Links of battery devices that several routers claim, without the strongest claim: probably old entries. */
export function doubtful(links: Link[], battery: Set<string>): Set<string> {
  const best = new Map<string, Link>();
  const found = new Set<string>();
  for (const link of links) {
    const device = link.child;
    if (!device || !battery.has(device)) continue;
    const old = best.get(device);
    if (old) found.add(linkKey(old.weak >= link.weak ? link : old));
    if (!old || link.weak > old.weak) best.set(device, link);
  }
  return found;
}

/** Metres between two devices on the same floor plan, or null. */
export function metresBetween(a: Device | undefined, b: Device | undefined): number | null {
  if (!a?.position || !b?.position || a.position.floor !== b.position.floor) return null;
  return Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y);
}

// ------------------------------------------------------------------------- filters

export interface Filter {
  text: string;
  state: "all" | "weak" | "offline" | "nodata";
  type: "all" | "Router" | "EndDevice";
  room: string;
}
export const NO_FILTER: Filter = { text: "", state: "all", type: "all", room: "" };

export const filterOn = (filter: Filter): boolean =>
  filter.state !== "all" || filter.type !== "all" || filter.room !== "" || filter.text.trim() !== "";

export const roomOf = (device: Device): string | null => device.room ?? device.suggested?.area_id ?? null;

export function matches(device: Device, filter: Filter, limits: Limits): boolean {
  if (filter.state === "weak" && quality(device.best, limits) !== "weak") return false;
  if (filter.state === "offline" && device.online !== false) return false;
  if (filter.state === "nodata" && device.best !== null) return false;
  if (filter.type !== "all" && device.type !== filter.type) return false;
  if (filter.room && roomOf(device) !== filter.room) return false;
  const text = filter.text.trim().toLowerCase();
  return !text || `${device.name} ${device.model ?? ""} ${device.vendor ?? ""} ${device.ieee}`.toLowerCase().includes(text);
}

/** The rooms of a floor: drawn on it, or with a device on it. With a single floor that is every room. */
export function roomsOn(floor: string, floors: number, devices: Device[], shapes: Shape[]): Set<string> {
  const rooms = new Set(shapes.filter((s) => s.floor === floor).map((s) => s.area));
  for (const device of devices) {
    const room = roomOf(device);
    if (room && (floors < 2 || device.position?.floor === floor)) rooms.add(room);
  }
  return rooms;
}

// ------------------------------------------------------------------------- drawing a room

export const corner = (p: Point): RoomNode => ({ p, i: null, o: null });

export const box = (a: Point, b: Point): RoomNode[] => [a, [b[0], a[1]] as Point, b, [a[0], b[1]] as Point].map(corner);

export const mirrored = (centre: Point, [x, y]: Point): Point => [2 * centre[0] - x, 2 * centre[1] - y];

export const movedPath = (path: RoomNode[], move: (p: Point) => Point): RoomNode[] =>
  path.map(({ p, i, o }) => ({ p: move(p), i: i && move(i), o: o && move(o) }));

/** The path for an SVG. */
export function pathData(path: RoomNode[], closed: boolean, screen: (p: Point) => Point): string {
  const at = (p: Point): string => screen(p).map((v) => v.toFixed(1)).join(" ");
  if (!path.length) return "";
  const edges = path.map((node, k) => [node, path[(k + 1) % path.length]] as const);
  if (!closed) edges.pop();
  const lines = edges.map(([a, b]) => (a.o || b.i ? `C${at(a.o ?? a.p)} ${at(b.i ?? b.p)} ${at(b.p)}` : `L${at(b.p)}`));
  return `M${at(path[0].p)}${lines.join("")}${closed ? "Z" : ""}`;
}

/** Three corners, or two with a curve between them. */
export const canClose = (path: RoomNode[]): boolean => path.length > 2 || (path.length === 2 && path.some((n) => n.i || n.o));

/** A new corner in the middle of an edge; a curve keeps its form. */
export function divided(path: RoomNode[], edge: number): RoomNode[] {
  const next = (edge + 1) % path.length;
  const [a, b] = [path[edge], path[next]];
  const mid = (p: Point, q: Point): Point => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const result = [...path];
  if (!a.o && !b.i) {
    result.splice(edge + 1, 0, corner(mid(a.p, b.p)));
    return result;
  }
  const [c1, c2] = [a.o ?? a.p, b.i ?? b.p];
  const [q0, q1, q2] = [mid(a.p, c1), mid(c1, c2), mid(c2, b.p)];
  const [r0, r1] = [mid(q0, q1), mid(q1, q2)];
  result[edge] = { ...a, o: q0 };
  result[next] = { ...result[next], i: q2 };
  result.splice(edge + 1, 0, { p: mid(r0, r1), i: r0, o: r1 });
  return result;
}

/** The middle of an edge, where a new corner can be pulled out. */
export const middleOf = (path: RoomNode[], edge: number): Point => divided(path, edge)[edge + 1].p;

/** A corner becomes a curve along its two neighbours, or a curve becomes a corner. */
export function bent(path: RoomNode[], index: number): RoomNode[] {
  const node = path[index];
  if (node.i || node.o) return path.map((n, k) => (k === index ? corner(n.p) : n));
  const [before, after] = [path[(index + path.length - 1) % path.length].p, path[(index + 1) % path.length].p];
  const [dx, dy] = [(after[0] - before[0]) / 5, (after[1] - before[1]) / 5];
  const [x, y] = node.p;
  return path.map((n, k) => (k === index ? { p: n.p, i: [x - dx, y - dy], o: [x + dx, y + dy] } : n));
}

/** Pull a point onto a corner nearby, else into line with corners above, below or beside it. */
export function snapped([x, y]: Point, targets: Point[], reach: number): Point {
  let near: Point | null = null;
  let best = reach;
  for (const t of targets) {
    const away = Math.hypot(t[0] - x, t[1] - y);
    if (away < best) [best, near] = [away, t];
  }
  if (near) return [near[0], near[1]];
  const line = (value: number, values: number[]): number => {
    let found = value;
    let least = reach * 0.6;
    for (const v of values) if (Math.abs(v - value) < least) [least, found] = [Math.abs(v - value), v];
    return found;
  };
  return [line(x, targets.map((t) => t[0])), line(y, targets.map((t) => t[1]))];
}

// ------------------------------------------------------------------------- walls in the picture

/** A straight wall in the picture, in its pixels: v upright, h level; its middle, its ends and half its thickness. */
export interface Wall {
  way: "h" | "v";
  at: number;
  from: number;
  to: number;
  half: number;
}

/** The brightness that best parts the lines of a plan from its paper (Otsu). */
function threshold(grey: Uint8Array): number {
  const count = new Array<number>(256).fill(0);
  for (const g of grey) count[g]++;
  const total = count.reduce((sum, n, g) => sum + n * g, 0);
  let [best, found, dark, darkSum] = [-1, 127, 0, 0];
  for (let g = 0; g < 255; g++) {
    dark += count[g];
    darkSum += g * count[g];
    const light = grey.length - dark;
    if (!dark || !light) continue;
    const apart = dark * light * (darkSum / dark - (total - darkSum) / light) ** 2;
    if (apart > best) [best, found] = [apart, g];
  }
  return found;
}

/** The straight walls of a plan: long level and upright strokes. Thin lines beside thick walls (doors, furniture) do not count. */
export function findWalls(grey: Uint8Array, width: number, height: number): Wall[] {
  const limit = threshold(grey);
  let ink = 0;
  for (const g of grey) if (g <= limit) ink++;
  const light = ink * 2 > grey.length; // a dark plan with light lines
  const isInk = (x: number, y: number): boolean => grey[y * width + x] <= limit !== light;
  const long = Math.max(8, Math.max(width, height) * 0.02);
  const thick = Math.max(width, height) * 0.04;
  const walls: Wall[] = [];
  const look = (way: "h" | "v", lines: number, length: number, on: (line: number, k: number) => boolean): void => {
    let open: { first: number; from: number; to: number }[] = [];
    const close = (stroke: { first: number; from: number; to: number }, last: number): void => {
      const half = (last - stroke.first + 1) / 2;
      if (half * 2 <= thick) walls.push({ way, at: stroke.first + half, from: stroke.from, to: stroke.to, half });
    };
    for (let line = 0; line <= lines; line++) {
      const runs: [number, number][] = [];
      if (line < lines)
        for (let k = 0, start = -1; k <= length; k++) {
          const now = k < length && on(line, k);
          if (now && start < 0) start = k;
          else if (!now && start >= 0) {
            if (k - start >= long) runs.push([start, k]);
            start = -1;
          }
        }
      const next: typeof open = [];
      for (const stroke of open) {
        // One end may run on a little further line by line: there a curve begins.
        const same = runs.findIndex(([from, to]) => {
          const [a, b] = [Math.abs(from - stroke.from), Math.abs(to - stroke.to)];
          return Math.min(a, b) < 3 && Math.max(a, b) < Math.max(3, (stroke.to - stroke.from) / 4);
        });
        if (same < 0) close(stroke, line - 1);
        else {
          const [[from, to]] = runs.splice(same, 1);
          next.push({ first: stroke.first, from: Math.max(from, stroke.from), to: Math.min(to, stroke.to) });
        }
      }
      open = [...next, ...runs.map(([from, to]) => ({ first: line, from, to }))];
    }
  };
  look("h", height, width, (y, x) => isInk(x, y));
  look("v", width, height, (x, y) => isInk(x, y));
  // Half of all the ink is in walls at least this thick.
  const inkOf = (w: Wall): number => (w.to - w.from) * w.half;
  let left = walls.reduce((sum, w) => sum + inkOf(w), 0) / 2;
  let usual = 0;
  for (const w of [...walls].sort((a, b) => b.half - a.half)) {
    usual = w.half;
    if ((left -= inkOf(w)) <= 0) break;
  }
  return walls.filter((w) => w.half >= usual * 0.35);
}

/** The nearest wall of one direction. Its ends reach a little further: doors stand beside corners. */
function nearestWall([x, y]: Point, walls: Wall[], reach: number, way: "h" | "v" | "", beyond: number): Wall | null {
  let found: Wall | null = null;
  let best = reach;
  for (const w of walls) {
    if (way && w.way !== way) continue;
    const [across, along] = w.way === "v" ? [x, y] : [y, x];
    if (along < w.from - beyond || along > w.to + beyond) continue;
    const away = Math.max(0, Math.abs(across - w.at) - w.half) + Math.abs(across - w.at) / 1000;
    if (away < best) [best, found] = [away, w];
  }
  return found;
}

/** Where a corner of a room snaps to: the middle of an upright and of a level wall, null without one nearby. */
export const onWalls = (p: Point, walls: Wall[], reach: number): [number | null, number | null] => [
  nearestWall(p, walls, reach, "v", 2 * reach)?.at ?? null,
  nearestWall(p, walls, reach, "h", 2 * reach)?.at ?? null,
];

/** A device near a wall goes onto the side of the wall it is on. */
export function besideWall(p: Point, walls: Wall[], reach: number): Point {
  const wall = nearestWall(p, walls, reach, "", 0);
  if (!wall) return p;
  const side = (value: number): number => wall.at + (value < wall.at ? -wall.half : wall.half);
  return wall.way === "v" ? [side(p[0]), p[1]] : [p[0], side(p[1])];
}

/**
 * Where a mark is drawn so that it stands beside the walls around it instead of covering them; between two walls
 * that are too close, in the middle. What is put into the middle of a wall on purpose stays there.
 */
export function clearOfWalls(p: Point, walls: Wall[], radius: number): Point {
  const clear = (way: "h" | "v", across: number, along: number): number => {
    let [low, high] = [-Infinity, Infinity];
    for (const w of walls) {
      if (w.way !== way || along < w.from || along > w.to) continue;
      if (Math.abs(across - w.at) < w.half / 2) return across;
      if (across > w.at) low = Math.max(low, w.at + w.half + radius);
      else high = Math.min(high, w.at - w.half - radius);
    }
    return low > high ? (low + high) / 2 : Math.min(Math.max(across, low), high);
  };
  return [clear("v", p[0], p[1]), clear("h", p[1], p[0])];
}

// ------------------------------------------------------------------------- metres and pixels

export type Placement = Pick<Floor, "scale" | "angle" | "tx" | "ty">;

/** Metres on the floor of a picture's pixel (the same as geometry.py). */
export function toPlan(p: Placement, [x, y]: Point): Point {
  const c = Math.cos(p.angle) * p.scale;
  const s = Math.sin(p.angle) * p.scale;
  return [c * x - s * y + p.tx, s * x + c * y + p.ty];
}

export function toImage(p: Placement, [x, y]: Point): Point {
  const c = Math.cos(p.angle) / p.scale;
  const s = Math.sin(p.angle) / p.scale;
  return [c * (x - p.tx) + s * (y - p.ty), -s * (x - p.tx) + c * (y - p.ty)];
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function boxOf(points: Point[]): Box {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

export function floorBox(floor: Floor): Box {
  const w = floor.width ?? 1000;
  const h = floor.height ?? 700;
  return boxOf([[0, 0], [w, 0], [w, h], [0, h]].map((p) => toPlan(floor, p as Point)));
}

/** screen = k * metres + (ox, oy) */
export interface View {
  k: number;
  ox: number;
  oy: number;
}

/** The whole box in the window. More room can be left free above and below, for what is written there. */
export function fit(box: Box, width: number, height: number, margin = 8, above = margin, below = margin): View {
  const k = Math.max(
    1e-6,
    Math.min((width - 2 * margin) / (box.right - box.left), (height - above - below) / (box.bottom - box.top)),
  );
  return {
    k,
    ox: (width - k * (box.left + box.right)) / 2,
    oy: (above + height - below - k * (box.top + box.bottom)) / 2,
  };
}

/** Zoom by a factor around a point of the screen, between a third and thirty times the fitted size. */
export function zoomed(view: View, factor: number, [x, y]: Point, fitted: View): View {
  const k = Math.min(fitted.k * 30, Math.max(fitted.k / 3, view.k * factor));
  const f = k / view.k;
  return { k, ox: x - f * (x - view.ox), oy: y - f * (y - view.oy) };
}

/** A round length for the scale bar that is 50 to 140 pixels long. */
export function scaleBar(k: number): { metres: number; pixels: number } {
  let metres = 0.01;
  for (let power = -2; power < 5; power++)
    for (const step of [1, 2, 5]) if (step * 10 ** power * k <= 140) metres = step * 10 ** power;
  return { metres, pixels: metres * k };
}

/** A line within 3 degrees of level or upright becomes exactly that: walls are. */
export function straightened(from: Point, to: Point): Point {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const limit = Math.tan((3 * Math.PI) / 180);
  if (Math.abs(dy) < Math.abs(dx) * limit) return [to[0], from[1]];
  if (Math.abs(dx) < Math.abs(dy) * limit) return [from[0], to[1]];
  return to;
}

// ------------------------------------------------------------------------- names on the map

export interface Label {
  id: string;
  x: number;
  y: number;
  width: number;
  rank: number;
}

/** The names that fit without lying on each other or on a device; the lowest rank goes first. */
export function placeLabels(labels: Label[], radius = 15, height = 15): Set<string> {
  const taken: Box[] = labels.map((l) => ({ left: l.x - 11, right: l.x + 11, top: l.y - 11, bottom: l.y + 11 }));
  const shown = new Set<string>();
  const order = labels.map((label, index) => ({ label, index })).sort((a, b) => a.label.rank - b.label.rank);
  for (const { label, index } of order) {
    const box = {
      left: label.x - label.width / 2,
      right: label.x + label.width / 2,
      top: label.y + radius,
      bottom: label.y + radius + height,
    };
    const free = taken.every(
      (t, i) => i === index || t.left >= box.right || t.right <= box.left || t.top >= box.bottom || t.bottom <= box.top,
    );
    if (free || label.rank < 0) {
      taken.push(box);
      shown.add(label.id);
    }
  }
  return shown;
}

// ------------------------------------------------------------------------- words

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
export { plural };

export function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 48 * 3600) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} days ago`;
}

export function duration(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)} s`;
  const min = Math.floor(seconds / 60);
  if (min < 60) return min >= 10 || Math.round(seconds % 60) === 0 ? `${min} min` : `${min} min ${Math.round(seconds % 60)} s`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

export function bytes(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} kB`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)} MB`;
}

export const metres = (m: number): string => `${m < 10 ? m.toFixed(2) : m.toFixed(1)} m`;

/** How far back a number of scans reaches with a schedule, or "" without one. */
export function reach(settings: Settings, keep: number): string {
  const hours = { off: 0, hours: settings.schedule_hours, daily: 24, weekly: 168 }[settings.schedule_mode];
  if (!hours || !keep) return "";
  const days = (hours * keep) / 24;
  if (days < 2) return `about ${plural(Math.round(hours * keep), "hour")}`;
  if (days < 60) return `about ${plural(Math.round(days), "day")}`;
  return days < 730 ? `about ${plural(Math.round(days / 30.4), "month")}` : `about ${plural(Math.round(days / 365), "year")}`;
}

export const TRIGGER_WORD: Record<ScanHead["trigger"], string> = {
  manual: "By hand",
  schedule: "Schedule",
  external: "Started in Zigbee2MQTT",
};

/** What is wrong with a device, worst first; the reason it is worth a look. */
export function problem(device: Device, limits: Limits): { word: string; quality: Quality | "offline" | "silent"; rank: number } | null {
  if (device.online === false) return { word: "Offline", quality: "offline", rank: 0 };
  if (device.answered === false) return { word: "Did not answer the scan", quality: "silent", rank: 1 };
  if (quality(device.best, limits) === "weak") return { word: `Best link is weak (${device.best})`, quality: "weak", rank: 2 };
  if (device.scanned && device.best === null) return { word: "No router reported it", quality: "none", rank: 3 };
  return null;
}
