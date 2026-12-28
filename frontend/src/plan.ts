/**
 * The floor plan with devices and links. It only draws and reports what the user does:
 * `pick` {ieee|null}, `pick-link` {a, b}, `move` {ieee, x, y}, `tap` {plan, pixel?}, `line` {from, to}.
 * `pick-ghost` {id}: a mark for something unknown.
 * Drawing a room: `draft` {path, closed, node}, in metres; `pick-room` {id}.
 * Everything is drawn in screen pixels; devices are stored in metres.
 */
import { css, html, LitElement, nothing, svg, type PropertyValues } from "lit";
import { mdiAlertCircle, mdiFitToPageOutline, mdiMinus, mdiPlus } from "@mdi/js";
import { iconOf } from "./icons";
import {
  besideWall, box, canClose, clearOfWalls, corner, divided, fit, floorBox, linkKey, linkValue, middleOf, mirrored, movedPath, onWalls, pathData, placeLabels, quality, scaleBar, snapped, straightened, toImage, toPlan, zoomed,
  type Direction, type View, type Wall,
} from "./logic";
import { shared } from "./styles";
import type { Device, Floor, Link, Point, RoomNode, Settings } from "./types";
import { fire, icon } from "./ui";
import { wallsFor } from "./walls";

/** rect and pen draw a room, shape changes the one that is drawn. */
export type PlanMode = "look" | "place" | "line" | "tap" | "rect" | "pen" | "shape";
const DRAWS: readonly PlanMode[] = ["rect", "pen", "shape"];

export interface RoomOnPlan {
  id: string;
  name: string;
  path: RoomNode[];
}

/** A picture of the estimated signal, laid on the plan. Lengths in metres. */
export interface Layer {
  url: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Something that is probably about here, in metres. */
export interface Ghost {
  id: string;
  at: Point;
  name: string;
}

const CLICK_PX = 6;
/** How near a wall must be, on the screen, for a corner of a room to go onto it. */
const WALL_PX = 14;
/** The same for a device: from the edge of its mark, which stands this far off the wall. */
const NEAR_PX = 6;
const GAP_PX = 1.5;
/** Half the size of a device's mark, on the screen. */
function radiusOf(device: Device): number {
  if (device.type === "Coordinator") return 14;
  const router = device.type === "Router";
  return iconOf(device) ? (router ? 11.5 : 10.5) : router ? 9 : 7.5;
}

export class PlanView extends LitElement {
  static override properties = {
    floor: { attribute: false },
    devices: { attribute: false },
    links: { attribute: false },
    settings: { attribute: false },
    image: {},
    mode: {},
    direction: {},
    selected: {},
    selectedLink: {},
    faded: { attribute: false },
    line: { attribute: false },
    marks: { attribute: false },
    layer: { attribute: false },
    ghosts: { attribute: false },
    names: { type: Boolean },
    dark: { type: Boolean },
    otherFloor: { attribute: false },
    doubtful: { attribute: false },
    rooms: { attribute: false },
    roomNames: { type: Boolean },
    draft: { attribute: false },
    node: { attribute: false },
    cursor: { state: true },
    hint: {},
    view: { state: true },
    drag: { state: true },
    hover: { state: true },
    walls: { state: true },
  };

  floor!: Floor;
  /** The devices on this floor. */
  devices: Device[] = [];
  links: Link[] = [];
  settings!: Settings;
  image = "";
  mode: PlanMode = "look";
  direction: Direction = "weaker";
  selected: string | null = null;
  selectedLink: string | null = null;
  faded: Set<string> = new Set();
  /** The measuring line, in pixels of the picture. */
  line: { from: Point; to: Point } | null = null;
  /** Numbered spots, in pixels of the picture. */
  marks: Point[] = [];
  layer: Layer | null = null;
  ghosts: Ghost[] = [];
  names = true;
  dark = false;
  /** Devices whose best link goes to another floor: its quality. */
  otherFloor: Map<string, string> = new Map();
  /** Links that are probably old entries, by key. */
  doubtful: Set<string> = new Set();
  rooms: RoomOnPlan[] = [];
  /** Rooms with their names, to choose from. */
  roomNames = false;
  /** The room being drawn or changed, in metres. */
  draft: RoomNode[] = [];
  /** The chosen corner of it. */
  node: number | null = null;
  hint = "";

  view: View | null = null;
  drag: { ieee: string; x: number; y: number } | null = null;
  hover: string | null = null;
  /** In pixels of the picture. Found a moment after it is there. */
  walls: Wall[] = [];
  /** Where the mouse is while the pen waits for the next corner. */
  cursor: Point | null = null;

  private fitted: View = { k: 1, ox: 0, oy: 0 };
  private size: Point = [0, 0];
  private pointers = new Map<number, Point>();
  private start: { at: Point; spot: Point; view: View; moved: boolean; ieee: string | null; link: string | null; ghost: string | null; end: "from" | "to" | null; room: string | null; grip: { kind: string; index: number } | null; draft: RoomNode[] } | null = null;
  private watcher = new ResizeObserver(() => this.resized());
  private ink: CanvasRenderingContext2D | null = null;
  /** Alt is held: nothing snaps. */
  private free = false;

  static override styles = [
    shared,
    css`
      :host { display: block; position: relative; overflow: hidden; border-radius: var(--ir); background: var(--plan-back, var(--bg)); touch-action: none; user-select: none; -webkit-user-select: none; }
      :host([fits]) { touch-action: pan-y; }
      :host([mode="line"]), :host([mode="tap"]), :host([mode="rect"]), :host([mode="pen"]) { touch-action: none; cursor: crosshair; }
      :host([mode="shape"]) { touch-action: none; }
      .room { fill: color-mix(in srgb, var(--primary-color) 9%, transparent); stroke: color-mix(in srgb, var(--primary-color) 45%, transparent); stroke-width: 1.2; pointer-events: none; }
      .room.go { pointer-events: auto; cursor: pointer; }
      .room.go:hover { fill: color-mix(in srgb, var(--primary-color) 20%, transparent); }
      .room.draft { fill: color-mix(in srgb, var(--primary-color) 22%, transparent); stroke: var(--primary-color); stroke-width: 2.5; }
      .room.draft.open { fill: none; }
      .shape .room.draft { pointer-events: auto; cursor: move; }
      .rubber { stroke: var(--primary-color); stroke-width: 1.5; stroke-dasharray: 5 4; fill: none; pointer-events: none; }
      .arm { stroke: var(--primary-color); stroke-width: 1.2; pointer-events: none; }
      .knot { fill: var(--bg); stroke: var(--primary-color); stroke-width: 2.5; pointer-events: none; }
      .knot.on { fill: var(--primary-color); }
      .knot.mid { stroke-width: 1.5; opacity: 0.75; }
      .knot.hand { fill: var(--primary-color); stroke: var(--bg); stroke-width: 1.5; }
      .take { fill: transparent; cursor: grab; }
      text.roomn { font-size: 12px; font-weight: 600; opacity: 0.85; }
      img { position: absolute; left: 0; top: 0; transform-origin: 0 0; pointer-events: none; max-width: none; }
      img.layer { opacity: 0.55; }
      .ghost { cursor: pointer; }
      .ghost:focus { outline: none; }
      .ghost:focus-visible circle { stroke: var(--primary-color); }
      .ghost circle { fill: var(--bg); stroke: var(--warning-color, #ffa600); stroke-width: 2; stroke-dasharray: 4 3; }
      .ghost circle.wide { fill: color-mix(in srgb, var(--warning-color, #ffa600) 12%, transparent); stroke-width: 1; }
      .ghost.on circle { stroke-width: 3; }
      .ghost text { font-size: 14px; font-weight: 700; stroke: none; }
      img.dark { filter: invert(0.89) hue-rotate(180deg); }
      svg.map { position: absolute; inset: 0; width: 100%; height: 100%; }
      .link { stroke-width: 2; fill: none; stroke-linecap: butt; }
      .link.strong { stroke-width: 3.5; }
      .link.doubt { stroke-width: 1.2; opacity: 0.75; }
      .place .auto .halo { stroke: var(--primary-color); stroke-width: 1.5; stroke-dasharray: 3 3; }
      .hit { stroke: transparent; stroke-width: 14; cursor: pointer; }
      .faded { opacity: 0.16; }
      .dev { cursor: pointer; }
      .dev:focus { outline: none; }
      .dev:focus-visible .halo { stroke: var(--primary-color); stroke-width: 2; }
      .place .dev { cursor: grab; touch-action: none; }
      .halo { fill: transparent; stroke: none; }
      .dev.on .halo { fill: color-mix(in srgb, var(--primary-color) 28%, transparent); stroke: var(--primary-color); stroke-width: 2; }
      .shape { fill: var(--bg); stroke-width: 3; }
      .shape.q-good { stroke: var(--q-good); }
      .shape.q-fair { stroke: var(--q-fair); }
      .shape.q-weak { stroke: var(--q-weak); }
      .shape.q-none { stroke: var(--t2); stroke-dasharray: 3 2.5; stroke-width: 2; }
      .core { fill: var(--primary-text-color); }
      .shape.with { stroke-width: 2.2; }
      .shape.with.q-none { stroke-width: 1.8; }
      .icon { fill: var(--primary-text-color); }
      .q-none + .icon { fill: var(--t2); }
      .hub .shape { fill: var(--primary-color); stroke: var(--bg); stroke-width: 2; }
      .hub path { fill: var(--text-primary-color, #fff); }
      .off .shape { fill: var(--disabled-color, #9e9e9e); }
      .badge { fill: var(--error-color, #db4437); stroke: var(--bg); stroke-width: 1.5; }
      .cross { stroke: #fff; stroke-width: 1.8; stroke-linecap: round; }
      .alert circle { fill: var(--bg); }
      .alert path { fill: var(--warning-color, #ffa600); }
      text { font-size: 11px; font-weight: 500; fill: var(--primary-text-color); text-anchor: middle; paint-order: stroke; stroke: var(--plan-paper, var(--bg)); stroke-width: 3px; stroke-linejoin: round; pointer-events: none; }
      text.val { font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; stroke-width: 4px; }
      .stairs { stroke-width: 2; fill: none; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: none; }
      .measure { stroke: var(--primary-color); stroke-width: 3; }
      .measure.back { stroke: var(--bg); stroke-width: 6; opacity: 0.85; }
      .grip { fill: var(--bg); stroke: var(--primary-color); stroke-width: 3; cursor: grab; }
      .grab { fill: transparent; }
      .spot { fill: var(--primary-color); stroke: var(--bg); stroke-width: 2; }
      text.spotn { fill: var(--text-primary-color, #fff); stroke: none; font-size: 12px; }
      .tools { position: absolute; right: 8px; bottom: 8px; display: flex; background: var(--bg); border: 1px solid var(--line); border-radius: 20px; }
      .tools .ico { width: 38px; height: 38px; }
      @media (hover: none) { .tools .z { display: none; } :host([fits]) .tools { display: none; } }
      .bar { position: absolute; left: 12px; bottom: 10px; font-size: 11px; font-weight: 500; padding: 2px 6px; border-radius: 6px; background: color-mix(in srgb, var(--bg) 82%, transparent); pointer-events: none; }
      .bar i { display: block; height: 5px; border: 2px solid var(--primary-text-color); border-top: 0; margin-top: 1px; }
      .hint { position: absolute; left: 50%; top: 8px; transform: translateX(-50%); max-width: calc(100% - 24px); padding: 7px 14px; border-radius: 18px; background: var(--primary-color); color: var(--text-primary-color, #fff); font-size: 13px; font-weight: 500; pointer-events: none; text-align: center; width: max-content; }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    this.watcher.observe(this);
    this.addEventListener("wheel", this.wheel, { passive: false });
    this.addEventListener("touchmove", this.ours, { passive: false });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.watcher.disconnect();
    this.removeEventListener("wheel", this.wheel);
    this.removeEventListener("touchmove", this.ours);
  }

  /** A finger that draws or drags is not a flick: after a flick the browser would swallow the next tap. */
  private ours = (e: TouchEvent): void => {
    if (e.cancelable && (this.mode === "line" || DRAWS.includes(this.mode) || this.drag || e.touches.length > 1)) e.preventDefault();
  };

  /** Room for the scale bar below and, while editing, for the hint above. */
  private whole(): View {
    return fit(floorBox(this.floor), ...this.size, 8, this.mode === "look" ? 8 : 46, 32);
  }

  private resized(): void {
    const size: Point = [this.clientWidth, this.clientHeight];
    if (!size[0] || !size[1] || (size[0] === this.size[0] && size[1] === this.size[1])) return;
    const all = !this.view || this.view.k === this.fitted.k;
    this.size = size;
    this.fitted = this.whole();
    if (all) this.view = this.fitted;
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("floor") && this.size[0]) {
      const old = changed.get("floor") as Floor | undefined;
      const same = old?.id === this.floor.id && old.image === this.floor.image && old.scale === this.floor.scale && old.angle === this.floor.angle && old.tx === this.floor.tx;
      if (!same) {
        this.fitted = this.whole();
        this.view = this.fitted;
      }
    }
    if (changed.has("image")) void this.lookForWalls();
    this.toggleAttribute("fits", !this.view || this.view.k <= this.fitted.k * 1.01);
    this.setAttribute("mode", this.mode);
  }

  private async lookForWalls(): Promise<void> {
    const { image } = this;
    this.walls = [];
    if (!image) return;
    const walls = await wallsFor(image);
    if (this.image === image) this.walls = walls;
  }

  /** Bring a device into view when it was chosen in a list. */
  show(ieee: string): void {
    const device = this.devices.find((d) => d.ieee === ieee);
    if (!device?.position || !this.view) return;
    const [x, y] = this.screen([device.position.x, device.position.y]);
    if (x > 20 && y > 20 && x < this.size[0] - 20 && y < this.size[1] - 20) return;
    this.view = { ...this.view, ox: this.view.ox + this.size[0] / 2 - x, oy: this.view.oy + this.size[1] / 2 - y };
  }

  /** Where a device goes that is dropped on a point of the browser window, or null outside the plan. */
  dropAt(clientX: number, clientY: number, free: boolean): Point | null {
    const box = this.getBoundingClientRect();
    if (clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom) return null;
    const at = this.metres([clientX - box.left, clientY - box.top]);
    return free ? at : this.toWall(at);
  }

  /** A device near a wall goes onto it: switches and sockets are there. */
  private toWall(p: Point, device?: Device): Point {
    const reach = (device ? radiusOf(device) : 11.5) + GAP_PX + NEAR_PX;
    return toPlan(this.floor, besideWall(toImage(this.floor, p), this.walls, reach / this.view!.k / this.floor.scale));
  }

  /** Where a device's mark is on the screen: beside a wall, not over it. While it is dragged, where it would go. */
  private spot(device: Device): Point {
    const { x, y } = this.drag?.ieee === device.ieee ? this.drag : device.position!;
    const clear = clearOfWalls(toImage(this.floor, [x, y]), this.walls, (radiusOf(device) + GAP_PX) / this.view!.k / this.floor.scale);
    return this.screen(toPlan(this.floor, clear));
  }

  private screen([x, y]: Point): Point {
    const v = this.view!;
    return [v.k * x + v.ox, v.k * y + v.oy];
  }

  private metres([x, y]: Point): Point {
    const v = this.view!;
    return [(x - v.ox) / v.k, (y - v.oy) / v.k];
  }

  // ----------------------------------------------------------------------- fingers and mouse

  private at(e: PointerEvent | WheelEvent): Point {
    const box = this.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  }

  private wheel = (e: WheelEvent): void => {
    if (!this.view) return;
    e.preventDefault();
    const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.view = zoomed(this.view, Math.exp(-step * (e.ctrlKey ? 0.01 : 0.002)), this.at(e), this.fitted);
  };

  private down = (e: PointerEvent): void => {
    if (!this.view || (e.pointerType === "mouse" && e.button !== 0)) return;
    const at = this.at(e);
    this.free = e.altKey;
    this.pointers.set(e.pointerId, at);
    if (this.pointers.size > 1) {
      if (this.start && this.drawing) this.draft = this.start.draft;
      this.start = null; // a second finger: pinch, and forget the drag
      this.drag = null;
      this.capture(e);
      return;
    }
    const path = e.composedPath() as Element[];
    const data = (name: string): string | null =>
      path.map((el) => (el instanceof Element ? el.getAttribute(name) : null)).find((v) => v !== null) ?? null;
    // Where rooms are chosen, the devices are only there to see.
    const ieee = this.roomNames ? null : this.nearest(at) ?? data("data-ieee");
    const held = this.devices.find((d) => d.ieee === ieee);
    this.start = {
      at,
      spot: held?.position ? this.spot(held) : at,
      view: this.view,
      moved: false,
      ieee,
      link: data("data-link"),
      ghost: data("data-ghost"),
      end: data("data-end") as "from" | "to" | null,
      room: data("data-room"),
      grip: this.drawing ? this.gripAt(at) ?? (data("data-draft") ? { kind: "all", index: 0 } : null) : null,
      draft: this.draft,
    };
    if (this.mode === "line" || this.drawing || (this.mode === "place" && this.start.ieee)) this.capture(e);
  };

  /** Markers can overlap: the one closest to the finger counts, not the one drawn on top. */
  private nearest(at: Point): string | null {
    let found: string | null = null;
    let best = 22;
    for (const d of this.devices) {
      if (!d.position) continue;
      const [x, y] = this.spot(d);
      const away = Math.hypot(x - at[0], y - at[1]);
      if (away < best) [best, found] = [away, d.ieee];
    }
    return found;
  }

  private get drawing(): boolean {
    return DRAWS.includes(this.mode);
  }

  /** What of the drawn room is under the finger: a handle, a corner, or the middle of an edge. */
  private gripAt(at: Point): { kind: string; index: number } | null {
    let found: { kind: string; index: number } | null = null;
    let best = 18;
    const look = (kind: string, index: number, p: Point | null, less = 0): void => {
      if (!p) return;
      const [x, y] = this.screen(p);
      const away = Math.hypot(x - at[0], y - at[1]) + less;
      if (away < best) [best, found] = [away, { kind, index }];
    };
    this.draft.forEach((node, k) => {
      look("p", k, node.p);
      if (this.mode !== "shape") return;
      if (k === this.node) {
        look("i", k, node.i);
        look("o", k, node.o);
      }
      look("mid", k, middleOf(this.draft, k), 6);
    });
    return found;
  }

  /** A corner goes onto the walls of the picture, onto other corners nearby, or into line with them. */
  private snap(at: Point, own: RoomNode[], from?: Point): Point {
    const p = this.metres(at);
    if (this.free) return p;
    const { floor } = this;
    const [x, y] = onWalls(toImage(floor, p), this.walls, WALL_PX / this.view!.k / floor.scale);
    const targets = [...own, ...this.rooms.flatMap((room) => room.path)].map((n) => n.p);
    // Rooms on both sides of a wall share their corners exactly, not to the nearest pixel.
    if (x !== null && y !== null) return snapped(toPlan(floor, [x, y]), targets, 0.03);
    let result = snapped(p, targets, 11 / this.view!.k);
    if ((x !== null || y !== null) && !targets.some((t) => t[0] === result[0] && t[1] === result[1])) {
      const pixel = toImage(floor, result);
      result = toPlan(floor, [x ?? pixel[0], y ?? pixel[1]]);
    }
    return from && result[0] === p[0] && result[1] === p[1] ? straightened(from, result) : result;
  }

  private drew(path: RoomNode[], closed: boolean, node: number | null = null): void {
    this.draft = path;
    this.node = node;
    this.cursor = null;
    fire(this, "draft", { path, closed, node });
  }

  /** A finger moves while a room is drawn or changed. Returns false when the plan itself should move. */
  private draw(at: Point, start: NonNullable<PlanView["start"]>): boolean {
    const { grip, draft } = start;
    if (this.mode === "rect") {
      this.draft = box(this.snap(start.at, []), this.snap(at, []));
      return true;
    }
    if (this.mode === "pen") {
      if (grip?.kind === "p") return true;
      const p = this.snap(start.at, draft, draft[draft.length - 1]?.p);
      const o = this.metres(at);
      this.draft = [...draft, { p, i: mirrored(p, o), o }];
      return true;
    }
    if (!grip) return false;
    const { kind, index } = grip;
    const by = this.metres([at[0] - start.at[0] + this.view!.ox, at[1] - start.at[1] + this.view!.oy]);
    const shift = ([x, y]: Point): Point => [x + by[0], y + by[1]];
    if (kind === "all") {
      this.draft = movedPath(draft, shift);
    } else if (kind === "i" || kind === "o") {
      const other = kind === "i" ? "o" : "i";
      this.draft = draft.map((n, k) => {
        if (k !== index) return n;
        const hand = this.metres(at);
        const old = n[other];
        // Both handles stay in one line, so the curve stays smooth; with Alt only this one moves.
        const [dx, dy] = [n.p[0] - hand[0], n.p[1] - hand[1]];
        const f = old && !this.free ? Math.hypot(old[0] - n.p[0], old[1] - n.p[1]) / (Math.hypot(dx, dy) || 1) : 0;
        return { ...n, [kind]: hand, [other]: f ? [n.p[0] + dx * f, n.p[1] + dy * f] : old };
      });
    } else {
      const base = kind === "mid" ? divided(draft, index) : draft;
      const which = kind === "mid" ? index + 1 : index;
      const node = base[which];
      const [x, y] = this.screen(node.p);
      const p = this.snap([x + at[0] - start.at[0], y + at[1] - start.at[1]], base.filter((_, k) => k !== which));
      const move = ([a, b]: Point): Point => [a + p[0] - node.p[0], b + p[1] - node.p[1]];
      this.draft = base.map((n, k) => (k === which ? movedPath([n], move)[0] : n));
      this.node = which;
    }
    return true;
  }

  private drawn(start: NonNullable<PlanView["start"]>): void {
    const { grip, draft } = start;
    if (this.mode === "rect") {
      if (start.moved) this.drew(this.draft, true);
    } else if (this.mode === "pen") {
      if (grip?.kind === "p") {
        if (grip.index === 0 && canClose(draft)) this.drew(draft, true);
      } else {
        this.drew(start.moved ? this.draft : [...draft, corner(this.snap(start.at, draft, draft[draft.length - 1]?.p))], false);
      }
    } else if (start.moved) {
      if (grip) this.drew(this.draft, true, this.node);
    } else if (grip?.kind === "mid") this.drew(divided(draft, grip.index), true, grip.index + 1);
    else this.drew(draft, true, grip && grip.kind !== "all" ? grip.index : null);
  }

  private capture(e: PointerEvent): void {
    try {
      (this.renderRoot.querySelector("svg.map") as Element).setPointerCapture(e.pointerId);
    } catch {
      // the pointer is already gone
    }
  }

  private move = (e: PointerEvent): void => {
    if (!this.view) return;
    this.free = e.altKey;
    if (!this.pointers.has(e.pointerId)) {
      if (this.mode === "pen" && e.pointerType === "mouse" && this.draft.length) this.cursor = this.snap(this.at(e), this.draft, this.draft[this.draft.length - 1].p);
      return;
    }
    const at = this.at(e);
    if (this.pointers.size === 2) {
      const before = [...this.pointers.values()];
      this.pointers.set(e.pointerId, at);
      const after = [...this.pointers.values()];
      const span = (p: Point[]): number => Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) || 1;
      const mid = (p: Point[]): Point => [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2];
      const [m0, m1] = [mid(before), mid(after)];
      const next = zoomed(this.view, span(after) / span(before), m1, this.fitted);
      this.view = { ...next, ox: next.ox + (m1[0] - m0[0]), oy: next.oy + (m1[1] - m0[1]) };
      return;
    }
    this.pointers.set(e.pointerId, at);
    const start = this.start;
    if (!start) return;
    if (!start.moved && Math.hypot(at[0] - start.at[0], at[1] - start.at[1]) < CLICK_PX) return;
    if (!start.moved) this.capture(e);
    start.moved = true;
    if (this.drawing && this.draw(at, start)) return;
    if (this.mode === "place" && start.ieee) {
      const device = this.devices.find((d) => d.ieee === start.ieee);
      if (!device?.position) return;
      const [sx, sy] = start.spot;
      const to = this.metres([sx + at[0] - start.at[0], sy + at[1] - start.at[1]]);
      const [x, y] = this.free ? to : this.toWall(to, device);
      this.drag = { ieee: start.ieee, x, y };
    } else if (this.mode === "line") {
      const pixel = (p: Point): Point => toImage(this.floor, this.metres(p));
      if (start.end && this.line) {
        const fixed = start.end === "from" ? this.line.to : this.line.from;
        const free = straightened(fixed, pixel(at));
        this.line = start.end === "from" ? { from: free, to: fixed } : { from: fixed, to: free };
      } else {
        const from = pixel(start.at);
        this.line = { from, to: straightened(from, pixel(at)) };
      }
    } else {
      this.view = { ...start.view, ox: start.view.ox + at[0] - start.at[0], oy: start.view.oy + at[1] - start.at[1] };
    }
  };

  private up = (e: PointerEvent): void => {
    if (!this.pointers.delete(e.pointerId)) return;
    const start = this.start;
    this.start = null;
    if (!start || e.type === "pointercancel") {
      this.drag = null;
      if (start && this.drawing) this.draft = start.draft;
      return;
    }
    if (this.drawing) return this.drawn(start);
    if (start.moved) {
      const { drag } = this;
      // Taken off the plan in another window meanwhile: it stays off.
      if (drag && !this.devices.some((d) => d.ieee === drag.ieee && d.position)) this.drag = null;
      else if (drag) fire(this, "move", drag);
      else if (this.mode === "line" && this.line) fire(this, "line", this.line);
      return;
    }
    if (this.mode === "line") return;
    const plan = this.metres(start.at);
    if (this.mode === "tap") fire(this, "tap", { plan, pixel: toImage(this.floor, plan) });
    else if (start.ieee) fire(this, "pick", { ieee: start.ieee });
    else if (this.mode === "place") fire(this, "tap", { plan: this.free ? plan : this.toWall(plan) });
    else if (start.ghost) fire(this, "pick-ghost", { id: start.ghost });
    else if (start.link) fire(this, "pick-link", { key: start.link });
    else if (start.room) fire(this, "pick-room", { id: start.room });
    else fire(this, "pick", { ieee: null });
  };

  private key(e: KeyboardEvent, device: Device): void {
    const step = e.shiftKey ? 0.5 : 0.1;
    const way = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fire(this, "pick", { ieee: device.ieee });
    } else if (way && this.mode === "place" && device.position) {
      e.preventDefault();
      // Away from a wall the step begins where the mark is drawn, or it would not be seen to move.
      const drawn = this.metres(this.spot(device));
      const [x, y] = [device.position.x, device.position.y].map((old, k) => (way[k] ? (way[k] > 0 ? Math.max(old, drawn[k]) : Math.min(old, drawn[k])) : old) + way[k]);
      fire(this, "move", { ieee: device.ieee, x, y });
    }
  }

  private zoom(factor: number): void {
    if (this.view) this.view = zoomed(this.view, factor, [this.size[0] / 2, this.size[1] / 2], this.fitted);
  }

  // ----------------------------------------------------------------------- drawing

  private width(text: string): number {
    this.ink ??= document.createElement("canvas").getContext("2d");
    if (!this.ink) return text.length * 6;
    this.ink.font = "500 11px Roboto, system-ui, sans-serif";
    return this.ink.measureText(text).width + 6;
  }

  /** The middle of a name so that it does not run off the side. */
  private inside(x: number, width: number): number {
    return Math.min(Math.max(x, width / 2 + 2), Math.max(this.size[0] - width / 2 - 2, width / 2 + 2));
  }

  /** A place for each number on its line where nothing else is written; without one it stays away. */
  private numbers(lines: { link: Link; near: Point; far: Point }[], taken: Point[]): { x: number; y: number; value: number }[] {
    const result: { x: number; y: number; value: number }[] = [];
    for (const { link, near, far } of lines) {
      if (Math.hypot(near[0] - far[0], near[1] - far[1]) < 56) continue;
      for (const f of this.selected ? [0.62, 0.5, 0.74, 0.4, 0.84] : [0.5]) {
        const [x, y] = [near[0] + (far[0] - near[0]) * f, near[1] + (far[1] - near[1]) * f + 4];
        if (this.selected && taken.some((t) => Math.abs(t[0] - x) < 30 && Math.abs(t[1] - y) < 15)) continue;
        taken.push([x, y]);
        result.push({ x, y, value: linkValue(link, this.direction) });
        break;
      }
    }
    return result;
  }

  /** The nearest free spot for a mark that is only about here. */
  private beside([x, y]: Point, taken: Point[]): Point {
    for (const away of [0, 16, 30, 44, 58])
      for (let k = 0; k < (away ? 8 : 1); k++) {
        const at: Point = [x + away * Math.cos((k * Math.PI) / 4), y - away * Math.sin((k * Math.PI) / 4)];
        if (taken.every((t) => Math.hypot(t[0] - at[0], t[1] - at[1]) > 32)) return at;
      }
    return [x, y];
  }

  private drawDevice(device: Device, [x, y]: Point, label: boolean) {
    const q = quality(device.best, this.settings);
    const on = device.ieee === this.selected;
    const hub = device.type === "Coordinator";
    const router = device.type === "Router";
    const picture = hub ? null : iconOf(device);
    const radius = radiusOf(device);
    const cross = this.otherFloor.get(device.ieee);
    return svg`<g class="dev ${on ? "on" : ""} ${hub ? "hub" : ""} ${device.online === false ? "off" : ""} ${this.faded.has(device.ieee) ? "faded" : ""} ${device.position?.auto ? "auto" : ""}"
        transform="translate(${x.toFixed(1)} ${y.toFixed(1)})" data-ieee=${device.ieee} role="button" tabindex="0"
        aria-label=${`${device.name}, ${device.online === false ? "offline, " : ""}${device.best === null ? "no data" : `best link ${device.best}`}`}
        aria-pressed=${on}
        @keydown=${(e: KeyboardEvent) => this.key(e, device)}
        @pointerenter=${(e: PointerEvent) => e.pointerType === "mouse" && (this.hover = device.ieee)}
        @pointerleave=${() => (this.hover = null)}>
      <circle class="halo" r="20"></circle>
      ${
        hub
          ? svg`<path class="shape" d="M0 -15 L13 -7.5 V7.5 L0 15 L-13 7.5 V-7.5 Z" style="fill:var(--primary-color)"></path>
              <circle r="3.4" fill="var(--text-primary-color, #fff)"></circle>
              <circle r="7.2" fill="none" stroke="var(--text-primary-color, #fff)" stroke-width="1.8"></circle>`
          : picture
            ? svg`${router ? svg`<circle class="shape with q-${q}" r="11.5"></circle>` : svg`<rect class="shape with q-${q}" x="-10" y="-10" width="20" height="20" rx="5.5"></rect>`}<path class="icon" transform="translate(-7 -7) scale(0.5833)" d=${picture[1]}></path>`
          : router
            ? svg`<circle class="shape q-${q}" r="9"></circle><circle class="core" r="3"></circle>`
            : svg`<rect class="shape q-${q}" x="-7" y="-7" width="14" height="14" rx="3.5"></rect>`
      }
      ${device.online === false ? svg`<g transform="translate(${radius} ${-radius})"><circle class="badge" r="6.5"></circle><path class="cross" d="M-2.3 -2.3 L2.3 2.3 M2.3 -2.3 L-2.3 2.3"></path></g>` : nothing}
      ${device.answered === false && device.online !== false ? svg`<g class="alert" transform="translate(${radius} ${-radius})"><circle r="7"></circle><path transform="translate(-7.5 -7.5) scale(0.625)" d=${mdiAlertCircle}></path></g>` : nothing}
      ${cross ? svg`<path class="stairs stroke-${cross}" d="M${-radius - 11} ${-radius + 3} h4 v-4 h4 v-4 h4"></path>` : nothing}
      ${label ? svg`<text x=${(this.inside(x, this.width(device.name)) - x).toFixed(1)} y=${radius + 14}>${device.name}</text>` : nothing}
    </g>`;
  }

  private drawRoom({ id, name, path }: RoomOnPlan) {
    const outline = pathData(path, true, (p) => this.screen(p));
    const xs = path.map((n) => this.screen(n.p));
    const [x, y] = [0, 1].map((k) => xs.reduce((sum, p) => sum + p[k], 0) / xs.length);
    return svg`<path class="room ${this.mode === "look" ? "go" : ""}" data-room=${id} d=${outline}><title>${name}</title></path>
      <text class="roomn" x=${x} y=${y + 4}>${name}</text>`;
  }

  /** The room that is drawn or changed, with its corners and handles. */
  private drawDraft() {
    const { draft } = this;
    if (!this.drawing || !draft.length) return nothing;
    const screen = (p: Point): Point => this.screen(p);
    const closed = this.mode !== "pen";
    const knot = (p: Point, kind: string, r: number) => {
      const [x, y] = screen(p);
      return svg`<circle class="knot ${kind}" r=${r} cx=${x} cy=${y}></circle>${this.mode === "shape" || kind === "first" ? svg`<circle class="take" r="16" cx=${x} cy=${y}></circle>` : nothing}`;
    };
    const chosen = this.node === null ? null : draft[this.node];
    const last = draft[draft.length - 1];
    return svg`<path class="room draft ${closed ? "" : "open"}" data-draft="1" d=${pathData(draft, closed, screen)}></path>
      ${this.mode === "pen" && this.cursor && !this.start ? svg`<path class="rubber" d=${pathData([last, corner(this.cursor)], false, screen)}></path>` : nothing}
      ${this.mode === "shape" ? draft.map((_, k) => knot(middleOf(draft, k), "mid", 4)) : nothing}
      ${(this.mode === "pen" ? [last] : chosen ? [chosen] : []).flatMap((n) => [n.i, n.o].filter((h) => h !== null).map((h) => {
        const [[x1, y1], [x2, y2]] = [screen(n.p), screen(h)];
        return svg`<line class="arm" x1=${x1} y1=${y1} x2=${x2} y2=${y2}></line>${knot(h, "hand", 5)}`;
      }))}
      ${this.mode === "rect" ? nothing : draft.map((n, k) => knot(n.p, k === this.node ? "on" : this.mode === "pen" && k === 0 ? "first" : "", this.mode === "pen" && k === 0 && canClose(draft) ? 8 : 6))}`;
  }

  protected override render() {
    if (!this.view || !this.floor) return html`<svg class="map"></svg>`;
    const view = this.view;
    const floor = this.floor;
    const places = new Map<string, Point>();
    for (const d of this.devices) if (d.position) places.set(d.ieee, this.spot(d));

    const drawn = this.links.filter((link) => places.has(link.a) && places.has(link.b));
    const linked = new Set(this.selected ? drawn.flatMap((l) => [l.a, l.b]) : []);
    const labels = this.names || this.hover || this.selected
      ? placeLabels(
          this.devices
            .filter((d) => places.has(d.ieee) && ((this.names && !this.faded.has(d.ieee)) || d.ieee === this.hover || d.ieee === this.selected))
            .map((d) => ({
              id: d.ieee,
              x: this.inside(places.get(d.ieee)![0], this.width(d.name)),
              y: places.get(d.ieee)![1],
              width: this.width(d.name),
              rank: d.ieee === this.selected || d.ieee === this.hover ? -1 : linked.has(d.ieee) ? 0 : d.type === "EndDevice" ? 3 : 2,
            })),
        )
      : new Set<string>();

    const values = this.numbers(
      drawn
        .filter((link) => this.selected || linkKey(link) === this.selectedLink)
        .map((link) => {
          const flip = this.selected === link.b;
          return { link, near: places.get(flip ? link.b : link.a)!, far: places.get(flip ? link.a : link.b)! };
        }),
      // Names are wide: a few spots along each keep the numbers off them.
      this.devices.filter((d) => labels.has(d.ieee)).flatMap((d) => {
        const [x, y] = places.get(d.ieee)!;
        const w = this.width(d.name);
        const mid = this.inside(x, w);
        return [mid - w / 3, mid, mid + w / 3].map((at): Point => [at, y + 25]);
      }),
    );

    const c = view.k * floor.scale * Math.cos(floor.angle);
    const s = view.k * floor.scale * Math.sin(floor.angle);
    const bar = scaleBar(view.k);
    const lineEnds = this.line && { from: this.screen(toPlan(floor, this.line.from)), to: this.screen(toPlan(floor, this.line.to)) };

    return html`
      ${this.image && floor.width
        ? html`<img class=${this.dark ? "dark" : ""} src=${this.image} alt="" width=${floor.width} height=${floor.height ?? 0} draggable="false"
            style="transform:matrix(${c},${s},${-s},${c},${view.k * floor.tx + view.ox},${view.k * floor.ty + view.oy})" />`
        : nothing}
      ${this.layer
        ? html`<img class="layer" src=${this.layer.url} alt="" draggable="false"
            style="width:${view.k * this.layer.width}px;height:${view.k * this.layer.height}px;transform:translate(${view.k * this.layer.left + view.ox}px,${view.k * this.layer.top + view.oy}px)" />`
        : nothing}
      <svg class="map ${this.mode}" role="group" aria-label=${`Floor plan of ${floor.name}`}
        @pointerdown=${this.down} @pointermove=${this.move} @pointerup=${this.up} @pointercancel=${this.up} @pointerleave=${() => (this.cursor = null)}>
        <rect width="100%" height="100%" fill="transparent"></rect>
        ${this.rooms.map((room) => this.drawRoom(room))}
        ${drawn.map((link) => {
          const [x1, y1] = places.get(link.a)!;
          const [x2, y2] = places.get(link.b)!;
          const key = linkKey(link);
          const value = linkValue(link, this.direction);
          const strong = key === this.selectedLink;
          const faded = !this.selected && (this.faded.has(link.a) || this.faded.has(link.b));
          return svg`<g class=${faded ? "faded" : ""}>
            <line class="link stroke-${quality(value, this.settings)} ${strong ? "strong" : this.doubtful.has(key) ? "doubt" : ""}" x1=${x1} y1=${y1} x2=${x2} y2=${y2}></line>
            ${this.mode === "look" ? svg`<line class="hit" data-link=${key} x1=${x1} y1=${y1} x2=${x2} y2=${y2}></line>` : nothing}
          </g>`;
        })}
        ${this.ghosts.map((ghost) => {
          const [x, y] = this.beside(this.screen(ghost.at), [...places.values()]);
          return svg`<g class="ghost ${ghost.id === this.selected ? "on" : ""}" data-ghost=${ghost.id} role="button" tabindex="0" aria-label=${`${ghost.name}, probably about here`}
              transform="translate(${x.toFixed(1)} ${y.toFixed(1)})" @keydown=${(e: KeyboardEvent) => e.key === "Enter" && fire(this, "pick-ghost", { id: ghost.id })}>
            <circle class="wide" r=${Math.max(18, view.k * 1.5).toFixed(1)}></circle><circle r="10"></circle><text y="5">?</text></g>`;
        })}
        ${this.devices.map((d) => (places.has(d.ieee) ? this.drawDevice(d, places.get(d.ieee)!, labels.has(d.ieee)) : nothing))}
        ${values.map((v) => svg`<text class="val" x=${v.x} y=${v.y}>${v.value}</text>`)}
        ${this.drawDraft()}
        ${lineEnds
          ? svg`<line class="measure back" x1=${lineEnds.from[0]} y1=${lineEnds.from[1]} x2=${lineEnds.to[0]} y2=${lineEnds.to[1]}></line>
              <line class="measure" x1=${lineEnds.from[0]} y1=${lineEnds.from[1]} x2=${lineEnds.to[0]} y2=${lineEnds.to[1]}></line>
              ${(["from", "to"] as const).map((end) => svg`<circle class="grip" r="6" cx=${lineEnds[end][0]} cy=${lineEnds[end][1]}></circle>
                <circle class="grab" data-end=${end} r="22" cx=${lineEnds[end][0]} cy=${lineEnds[end][1]}></circle>`)}`
          : nothing}
        ${this.marks.map((mark, i) => {
          const [x, y] = this.screen(toPlan(floor, mark));
          return svg`<circle class="spot" r="11" cx=${x} cy=${y}></circle><text class="spotn" x=${x} y=${y + 4}>${i + 1}</text>`;
        })}
      </svg>
      ${floor.scaled ? html`<div class="bar num">${bar.metres < 1 ? `${Math.round(bar.metres * 100)} cm` : `${bar.metres} m`}<i style="width:${bar.pixels}px"></i></div>` : nothing}
      <div class="tools">
        <button class="ico z" aria-label="Zoom in" @click=${() => this.zoom(1.5)}>${icon(mdiPlus, 20)}</button>
        <button class="ico z" aria-label="Zoom out" @click=${() => this.zoom(1 / 1.5)}>${icon(mdiMinus, 20)}</button>
        <button class="ico" aria-label="Show the whole plan" @click=${() => (this.view = this.fitted)}>${icon(mdiFitToPageOutline, 20)}</button>
      </div>
      ${this.hint ? html`<div class="hint" role="status">${this.hint}</div>` : nothing}
    `;
  }
}
