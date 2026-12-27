/** Edit plan: put devices on it; floors with their pictures and scale; rooms, drawn on it and confirmed per device. */
import { css, html, nothing } from "lit";
import {
  mdiArrowLeft, mdiArrowRight, mdiCheck, mdiDeleteOutline, mdiMapMarkerOff, mdiPencilOutline, mdiPlus, mdiRuler, mdiUndo,
  mdiUpload, mdiVectorCombine, mdiVectorCurve, mdiVectorRectangle, mdiVectorSquare,
} from "@mdi/js";
import { Area, place } from "./area";
import { bent, canClose, metres as metresText, metresBetween, movedPath, plural, roomOf, toImage, toPlan } from "./logic";
import type { PlanMode, PlanView } from "./plan";
import { shared } from "./styles";
import type { Device, Floor, Point, RoomNode, Shape } from "./types";
import { fire, group, help, icon, note, row, select, subTabs, toast, toggle } from "./ui";

type Tab = "devices" | "floors" | "rooms";
type Tool = "" | "scale" | "lineup" | "room";

/** The room being drawn: with the rectangle or the pen until it is closed, then corner by corner. */
interface Drawing {
  floor: Floor;
  how: "rect" | "pen" | "shape";
  id: string | null;
  area: string;
  path: RoomNode[];
  node: number | null;
}

export class EditArea extends Area {
  static override properties = {
    ...Area.properties,
    tab: { state: true },
    chosen: { state: true },
    text: { state: true },
    tool: { state: true },
    line: { state: true },
    length: { state: true },
    pairs: { state: true },
    busy: { state: true },
    ghost: { state: true },
    drawing: { state: true },
  };
  tab: Tab = (place.tab as Tab) || "devices";
  chosen: string | null = null;
  text = "";
  tool: Tool = "";
  line: { from: Point; to: Point } | null = null;
  length = "";
  pairs: { ieee: string; pixel: Point | null }[] = [];
  busy = false;
  ghost: { name: string; x: number; y: number } | null = null;
  drawing: Drawing | null = null;

  static override styles = [
    shared,
    css`
      :host { display: block; padding: 16px 28px 28px; max-width: 1500px; margin: 0 auto; }
      :host([narrow]) { padding: 10px 12px 24px; }
      .work { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 16px; align-items: start; }
      :host([narrow]) .work { display: flex; flex-direction: column; align-items: stretch; }
      zmap-plan { height: calc(100dvh - 300px); min-height: 380px; border: 1px solid var(--line); border-radius: var(--r); }
      :host([narrow]) zmap-plan { min-height: 240px; }
      .stage { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
      .floors { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
      .side { max-height: calc(100dvh - 250px); overflow-y: auto; scrollbar-width: thin; min-width: 0; }
      :host([narrow]) .side { max-height: none; overflow: visible; }
      .list h4 { font-size: 12px; font-weight: 500; color: var(--t2); margin: 10px 0 2px; }
      .item { touch-action: pan-y; }
      .ghost { position: fixed; z-index: 90; pointer-events: none; transform: translate(-50%, -50%); padding: 6px 12px; border-radius: 16px; background: var(--primary-color); color: var(--text-primary-color, #fff); font-size: 12px; font-weight: 500; white-space: nowrap; }
      .drop { border: 2px dashed var(--line); border-radius: var(--r); padding: 28px 16px; text-align: center; color: var(--t2); }
      .drop.over { border-color: var(--primary-color); background: var(--sel); }
      .drop .btns { justify-content: center; }
      .tool { border: 2px solid var(--primary-color); }
      .steps { margin: 4px 0 8px; padding-left: 20px; display: grid; gap: 6px; }
      .big { font-size: 18px; width: 110px; }
      .conflict { color: var(--primary-text-color); }
      input[type="file"] { display: none; }
    `,
  ];

  private get plan(): PlanView | null {
    return this.renderRoot.querySelector("zmap-plan");
  }

  /** Devices that can be put on the plan: those in the network, and those already on it. */
  private get devices(): Device[] {
    return this.data.devices.filter((d) => d.joined !== false || d.position);
  }

  protected override render() {
    return html`<div class="ah"><h2>Edit plan</h2><p>Only this page changes: nothing in Home Assistant or Zigbee2MQTT.</p></div>
      ${subTabs<Tab>([["devices", "Devices"], ["floors", "Floor plans"], ["rooms", "Rooms"]], this.tab, (tab) => { this.tab = tab; this.stopTool(); })}
      ${this.data.floors.length ? this.planTab() : html`${this.noFloor()}${this.tab === "rooms" ? this.roomLists() : nothing}`}
      ${this.ghost ? html`<div class="ghost" style="left:${this.ghost.x}px;top:${this.ghost.y}px">${this.ghost.name}</div>` : nothing}`;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.keys);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.keys);
  }

  /** While a room is drawn: Escape stops, Enter closes or saves, Backspace takes the last or the chosen corner away. */
  private keys = (e: KeyboardEvent): void => {
    if (this.tool !== "room" || !this.drawing || e.ctrlKey || e.metaKey) return;
    const target = e.composedPath()[0];
    if (target instanceof Element && target.matches("input, select, textarea, button, dialog *")) {
      if (e.key !== "Escape" || target.matches("dialog *")) return;
    }
    if (e.key === "Escape") this.stopTool();
    else if (e.key === "Backspace" || e.key === "Delete") this.lessCorners();
    else if (e.key !== "Enter") return;
    else if (this.drawing.how === "pen") this.closeRoom();
    else void this.saveRoom();
    e.preventDefault();
  };

  /** The floor was deleted, scaled or got another picture in the meantime: the drawing no longer fits to it. */
  protected override willUpdate(): void {
    const old = this.drawing?.floor;
    if (!old) return;
    const { floor } = this;
    const same = floor && (["id", "image", "scale", "angle", "tx", "ty"] as const).every((key) => floor[key] === old[key]);
    if (same) return;
    this.stopTool();
    toast(this, "The floor plan was changed. Draw the room again.");
  }

  private stopTool(): void {
    if (this.plan) this.plan.draft = [];
    this.drawing = null;
    this.tool = "";
    this.line = null;
    this.length = "";
    this.pairs = [];
  }

  // ----------------------------------------------------------------------- the plan with its floors

  private noFloor() {
    return html`<section class="grp"><div class="empty">
      <h3>Add your first floor</h3><p>Give it a name, then upload a picture of its plan.</p>
      <div class="btns"><button class="btn pri" @click=${() => void this.addFloor()}>${icon(mdiPlus, 18)}Add a floor</button></div></div></section>`;
  }

  private planTab() {
    const floor = this.floor!;
    const floors = this.data.floors;
    const here = this.devices.filter((d) => d.position?.floor === floor.id);
    const device = this.devices.find((d) => d.ieee === this.chosen) ?? null;
    const waiting = this.pairs.findIndex((p) => !p.pixel);
    const hint =
      this.tool === "scale" ? (this.line ? "" : "Draw a line along a length you know")
      : this.tool === "lineup" ? (waiting >= 0 ? `Tap where ${this.store.name(this.pairs[waiting].ieee)} belongs` : "")
      : this.drawing?.how === "rect" ? "Drag from one corner of the room to the opposite one"
      : this.drawing?.how === "pen" ? (this.drawing.path.length ? "" : "Tap the first corner of the room")
      : this.tab === "devices" && device && !device.position ? `Tap the plan to place ${device.name}` : "";
    const mode: PlanMode =
      this.tool === "scale" ? "line" : this.tool === "lineup" ? "tap" : this.drawing ? this.drawing.how : this.tab === "devices" ? "place" : "look";
    return html`<div class="work">
      <div class="stage">
        <div class="floors">
          <span class="seg" role="group" aria-label="Floor">${floors.map((f) => html`<button aria-pressed=${f.id === floor.id} @click=${() => { this.stopTool(); this.store.keep({ floor: f.id }); }}>${f.name}</button>`)}</span>
          <button class="btn" @click=${() => void this.addFloor()}>${icon(mdiPlus, 18)}Add a floor</button>
        </div>
        ${floor.image
          ? html`<zmap-plan style=${this.planStyle(floor, 78)}
              .floor=${floor} .image=${this.imageOf(floor)} .devices=${here} .settings=${this.data.settings} .names=${this.tab !== "rooms"}
              .dark=${this.store.darkTheme && this.store.prefs.dark} .hint=${hint}
              .mode=${mode} .rooms=${this.tab === "rooms" ? this.roomsHere(floor) : []} .roomNames=${this.tab === "rooms"}
              .draft=${this.drawing?.path ?? []} .node=${this.drawing?.node ?? null} .faded=${new Set(this.tab === "rooms" ? here.map((d) => d.ieee) : [])}
              @draft=${(e: CustomEvent<{ path: RoomNode[]; closed: boolean; node: number | null }>) => {
                const { path, closed, node } = e.detail;
                if (this.drawing) this.drawing = { ...this.drawing, path, node, how: closed ? "shape" : this.drawing.how };
              }}
              @pick-room=${(e: CustomEvent<{ id: string }>) => this.openRoom(this.data.shapes.find((s) => s.id === e.detail.id))}
              .selected=${this.tab === "devices" ? this.chosen : null} .line=${this.tool === "scale" ? this.line : null}
              .marks=${this.pairs.filter((p) => p.pixel).map((p) => p.pixel!)}
              @pick=${(e: CustomEvent<{ ieee: string | null }>) => (this.chosen = e.detail.ieee === this.chosen ? null : e.detail.ieee)}
              @move=${(e: CustomEvent<{ ieee: string; x: number; y: number }>) => void this.place(e.detail.ieee, floor, [e.detail.x, e.detail.y])}
              @tap=${(e: CustomEvent<{ plan: Point; pixel: Point }>) => this.tapped(floor, device, e.detail)}
              @line=${(e: CustomEvent<{ from: Point; to: Point }>) => {
                this.line = { from: e.detail.from, to: e.detail.to };
                void this.updateComplete.then(() => !this.narrow && (this.renderRoot.querySelector("#length") as HTMLInputElement | null)?.focus());
              }}
            ></zmap-plan>`
          : this.dropZone(floor)}
      </div>
      <div class="side">${this.tool ? this.toolCard(floor) : this.tab === "devices" ? this.deviceCards(device) : this.tab === "floors" ? this.floorCard(floor, here) : html`${floor.image ? this.roomsCard(floor) : nothing}${this.roomLists()}`}</div>
    </div>`;
  }

  // ----------------------------------------------------------------------- devices

  private deviceCards(device: Device | null) {
    const find = this.text.trim().toLowerCase();
    const left = this.devices.filter((d) => !d.position && `${d.name} ${this.store.area(roomOf(d))}`.toLowerCase().includes(find));
    const total = this.devices.filter((d) => !d.position).length;
    const rooms = new Map<string, Device[]>();
    for (const d of left) {
      const room = this.store.area(roomOf(d)) || "No room";
      rooms.set(room, [...(rooms.get(room) ?? []), d]);
    }
    const names = [...rooms.keys()].sort((a, b) => Number(a === "No room") - Number(b === "No room") || a.localeCompare(b));
    const guessed = this.devices.filter((d) => d.position?.auto && d.position.floor === this.floor!.id);
    return html`
      ${device?.position
        ? group(device.name, html`
            <div class="row"><span class="lb"><span class="t">Room ${help("rooms")}</span></span>${this.roomSelect(device)}</div>
            <p class="sm muted" style="padding:6px 0">Drag it on the plan${this.narrow ? "" : ", or move it 10 cm with the arrow keys"}.</p>
            <div class="btns">${device.position.auto ? html`<button class="btn" @click=${() => void this.store.change("position/confirm", { ieees: [device.ieee] })}>${icon(mdiCheck, 18)}The spot is right</button>` : nothing}
              <button class="btn bad" @click=${() => void this.takeOff(device)}>${icon(mdiMapMarkerOff, 18)}Take off the plan</button></div>`)
        : nothing}
      ${guessed.length
        ? group("Check the spot", html`<div class="list">${guessed.map((d) => html`<button class="item" aria-current=${d.ieee === this.chosen}
              @click=${() => { this.chosen = d.ieee === this.chosen ? null : d.ieee; this.plan?.show(d.ieee); }}>
              <span class="im"><span class="in">${d.name}</span><span class="is">${this.store.area(roomOf(d))}</span></span></button>`)}</div>`, {
            help: "autoPlace",
            sub: "Put into their room by themselves. Drag them to where they really are.",
            actions: html`<button class="btn" @click=${() => void this.store.change("position/confirm", { ieees: guessed.map((d) => d.ieee) })}>${icon(mdiCheck, 18)}All are right</button>`,
          })
        : nothing}
      ${total
        ? group("Not on the plan yet", html`
            ${total > 8 ? html`<input class="txt" style="width:100%" type="search" placeholder="Search" aria-label="Search devices" .value=${this.text} @input=${(e: Event) => (this.text = (e.target as HTMLInputElement).value)} />` : nothing}
            <div class="list">${names.map((room) => html`<h4>${room}</h4>${rooms.get(room)!.map((d) => html`<button class="item" aria-current=${d.ieee === this.chosen}
              @click=${() => (this.chosen = d.ieee === this.chosen ? null : d.ieee)} @pointerdown=${(e: PointerEvent) => this.pull(e, d)}>
              <span class="im"><span class="in">${d.name}</span><span class="is">${[d.type === "EndDevice" ? "Battery device" : d.type, d.model].filter(Boolean).join(", ")}</span></span></button>`)}`)}
              ${left.length ? nothing : html`<div class="empty">Nothing found</div>`}</div>`,
            { sub: this.narrow ? "Tap a device, then its spot on the plan" : "Drag a device onto the plan, or tap it and then its spot", actions: html`<span class="chip">${total}</span>` })
        : group("Not on the plan yet", note(mdiCheck, "Every device is on a plan."))}`;
  }

  private tapped(floor: Floor, device: Device | null, at: { plan: Point; pixel: Point }): void {
    if (this.tool === "lineup") {
      const next = this.pairs.findIndex((p) => !p.pixel);
      if (next >= 0) this.pairs = this.pairs.map((p, i) => (i === next ? { ...p, pixel: at.pixel } : p));
    } else if (device && !device.position) {
      void this.place(device.ieee, floor, at.plan);
    } else {
      this.chosen = null;
    }
  }

  private async place(ieee: string, floor: Floor, [x, y]: Point): Promise<void> {
    const device = this.devices.find((d) => d.ieee === ieee);
    if (!device) return;
    const before = device.position;
    const back = this.spot(ieee, before);
    device.position = { floor: floor.id, x, y }; // shown at once; the answer follows
    const plan = this.plan;
    if (plan) plan.drag = null;
    this.requestUpdate();
    if (!before && this.chosen === ieee) {
      // The next one of the same room, so a whole room goes quickly.
      const left = this.devices.filter((d) => !d.position);
      this.chosen = (left.find((d) => roomOf(d) === roomOf(device)) ?? null)?.ieee ?? null;
    }
    if (!(await this.store.change("position/set", { ieee, floor: floor.id, pixel: toImage(floor, [x, y]) }))) {
      device.position = before;
      this.requestUpdate();
      return;
    }
    if (before && Math.hypot(before.x - x, before.y - y) > 0.15) this.undo(`${device.name} moved`, () => this.store.change("position/set", back));
  }

  /** Where a device is, as the server takes it: a spot of the floor's picture. */
  private spot(ieee: string, at: Device["position"]): Record<string, unknown> {
    const floor = this.data.floors.find((f) => f.id === at?.floor);
    return floor && at ? { ieee, floor: floor.id, pixel: toImage(floor, [at.x, at.y]) } : {};
  }

  private async takeOff(device: Device): Promise<void> {
    const back = this.spot(device.ieee, device.position);
    if (await this.store.change("position/remove", { ieee: device.ieee }))
      this.undo(`${device.name} is off the plan`, () => this.store.change("position/set", back));
  }

  private undo(message: string, back: () => Promise<unknown>): void {
    fire(this, "hass-notification", { message, action: { text: "Undo", action: () => void back() } });
  }

  /** Drag from the list onto the plan (a mouse; on a phone a finger scrolls the list, so there it is tap and tap). */
  private pull(e: PointerEvent, device: Device): void {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    const start: Point = [e.clientX, e.clientY];
    const move = (m: PointerEvent): void => {
      if (!(m.buttons & 1)) return up(null); // let go outside the window
      if (!this.ghost && Math.hypot(m.clientX - start[0], m.clientY - start[1]) < 6) return;
      m.preventDefault();
      this.ghost = { name: device.name, x: m.clientX, y: m.clientY };
    };
    const up = (m: PointerEvent | null): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      const dropped = this.ghost !== null;
      this.ghost = null;
      const at = dropped && m?.type === "pointerup" ? this.plan?.planAt(m.clientX, m.clientY) : null;
      if (at && this.floor) void this.place(device.ieee, this.floor, at);
      if (!dropped || !m) return;
      // The click that belongs to this drop comes at once or not at all.
      const click = (c: Event): void => c.stopPropagation();
      window.addEventListener("click", click, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", click, true));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  // ----------------------------------------------------------------------- floors

  private floorCard(floor: Floor, here: Device[]) {
    const floors = this.data.floors;
    const index = floors.indexOf(floor);
    const swap = (by: number): void => {
      const order = floors.map((f) => f.id);
      [order[index], order[index + by]] = [order[index + by], order[index]];
      void this.store.change("floor/order", { floors: order });
    };
    return html`
      ${floor.image && !floor.scaled ? note(mdiRuler, "Set the scale, so distances are right.", true) : nothing}
      ${group(floor.name, html`<div class="btns">
          <button class="btn" @click=${() => void this.rename(floor)}>${icon(mdiPencilOutline, 18)}Rename</button>
          ${floors.length > 1 ? html`<button class="btn" aria-label="Move this floor to the left" ?disabled=${index === 0} @click=${() => swap(-1)}>${icon(mdiArrowLeft, 18)}</button>
            <button class="btn" aria-label="Move this floor to the right" ?disabled=${index === floors.length - 1} @click=${() => swap(1)}>${icon(mdiArrowRight, 18)}</button>` : nothing}
          <button class="btn bad" @click=${() => void this.removeFloor(floor, here.length)}>${icon(mdiDeleteOutline, 18)}Delete</button></div>`,
        { sub: `${plural(here.length, "device")} on this floor` })}
      ${floor.image
        ? html`${group("Scale", html`
            <p class="sm muted" style="padding:4px 0">${floor.scaled && floor.line ? `Set from a line of ${metresText(floor.line.metres)}.` : floor.scaled ? "Set." : "Not set: the plan counts as 12 m wide."}
              ${floor.width ? ` The picture is ${metresText(floor.width * floor.scale)} by ${metresText(floor.height! * floor.scale)}.` : ""}</p>
            <div class="btns"><button class="btn ${floor.scaled ? "" : "pri"}" @click=${() => { this.stopTool(); this.tool = "scale"; }}>${icon(mdiRuler, 18)}${floor.scaled ? "Set again or measure" : "Set the scale"}</button></div>`, { help: "scale" })}
          ${group("Picture", html`<div class="btns">${this.filePick(floor, "Replace")}
              ${here.length >= 2 ? html`<button class="btn" @click=${() => this.startLineup(here)}>${icon(mdiVectorCombine, 18)}Line up</button>` : nothing}</div>`,
            { help: "lineup", sub: "Devices stay where they are in the home when you replace it" })}`
        : nothing}`;
  }

  // ----------------------------------------------------------------------- rooms on the plan

  private roomsHere(floor: Floor) {
    return this.data.shapes
      .filter((s) => s.floor === floor.id && s.id !== this.drawing?.id)
      .map((s) => ({ id: s.id, name: this.store.area(s.area) || "Deleted area", path: s.path }));
  }

  private roomsCard(floor: Floor) {
    const drawn = this.data.shapes.filter((s) => s.floor === floor.id);
    const name = (s: Shape): string => this.store.area(s.area) || "Deleted area";
    const start = (how: "rect" | "pen"): void => {
      this.stopTool();
      this.tool = "room";
      this.drawing = { floor, how, id: null, area: "", path: [], node: null };
    };
    return group("Rooms on the plan", html`
      ${drawn.length
        ? html`<div class="list">${[...drawn].sort((a, b) => name(a).localeCompare(name(b))).map((s) => html`<button class="item" @click=${() => this.openRoom(s)}>
            <span class="im"><span class="in">${name(s)}</span></span>${icon(mdiPencilOutline, 18)}</button>`)}</div>`
        : html`<p class="sm muted" style="padding:4px 0">Draw where each room lies.</p>`}
      <div class="btns"><button class="btn" @click=${() => start("rect")}>${icon(mdiVectorRectangle, 18)}Rectangle</button>
        <button class="btn" @click=${() => start("pen")}>${icon(mdiVectorCurve, 18)}Pen</button></div>
      ${row("Put devices into their room", toggle("Put devices into their room", this.data.settings.auto_place, (auto_place) => void this.store.change("settings/set", { settings: { auto_place } })), { help: "autoPlace", sub: "For devices that are not on the plan yet" })}`,
      { help: "drawRooms" });
  }

  private openRoom(shape: Shape | undefined): void {
    const { floor } = this;
    if (!shape || shape.floor !== floor?.id) return;
    this.stopTool();
    this.tool = "room";
    this.drawing = { floor, how: "shape", id: shape.id, area: shape.area, path: shape.path, node: null };
  }

  private closeRoom(): void {
    if (this.drawing && canClose(this.drawing.path)) this.drawing = { ...this.drawing, how: "shape", node: null };
  }

  private lessCorners(): void {
    const { drawing } = this;
    if (!drawing) return;
    if (drawing.how === "pen") this.drawing = { ...drawing, path: drawing.path.slice(0, -1) };
    else if (drawing.node !== null) {
      const path = drawing.path.filter((_, k) => k !== drawing.node);
      if (canClose(path)) this.drawing = { ...drawing, path, node: null };
    }
  }

  private roomCard(floor: Floor) {
    const drawing = this.drawing!;
    const { path, node, how, area, id } = drawing;
    const elsewhere = new Set(this.data.shapes.filter((s) => s.floor !== floor.id).map((s) => s.area));
    const here = new Set(this.data.shapes.filter((s) => s.floor === floor.id && s.id !== id).map((s) => s.area));
    const areas = this.data.areas
      .filter((a) => a.id === area || !elsewhere.has(a.id))
      .sort((a, b) => Number(here.has(a.id)) - Number(here.has(b.id)) || a.name.localeCompare(b.name));
    const chosen = node === null ? null : path[node];
    return html`<section class="grp tool">
      <header class="gh"><span class="gt" role="heading" aria-level="3">${id ? this.store.area(area) || "Room" : "Draw a room"} ${help("drawRooms")}</span></header>
      ${how === "rect" ? html`<p class="muted sm">Drag from one corner of the room to the opposite one. You can change it afterwards.</p>`
      : how === "pen" ? html`<ol class="steps"><li>Tap corner after corner. Hold and drag for a curve.</li><li>Tap the first corner again to close the room.</li></ol>
          <div class="btns"><button class="btn" ?disabled=${!path.length} @click=${() => this.lessCorners()}>${icon(mdiUndo, 18)}Last corner</button>
            <button class="btn" ?disabled=${!canClose(path)} @click=${() => this.closeRoom()}>Close the room</button></div>`
      : html`
          <div class="row"><span class="lb"><span class="t">Room</span></span>
            ${select("Room", [["", "Choose"], ...areas.map((a) => [a.id, here.has(a.id) ? `${a.name} (one more shape)` : a.name] as const)], area, (next) => (this.drawing = { ...drawing, area: next }))}</div>
          ${this.data.areas.length ? nothing : html`<p class="muted sm">Home Assistant has no areas yet. Add them in its settings, under Areas.</p>`}
          <p class="muted sm" style="padding:6px 0">Drag a corner, or the small point in the middle of a wall to add one. Tap a corner to change it.</p>
          ${chosen ? html`<div class="btns">
              <button class="btn" @click=${() => (this.drawing = { ...drawing, path: bent(path, node!) })}>${icon(chosen.i || chosen.o ? mdiVectorSquare : mdiVectorCurve, 18)}${chosen.i || chosen.o ? "Make it a corner" : "Make it a curve"}</button>
              <button class="btn" ?disabled=${!canClose(path.filter((_, k) => k !== node))} @click=${() => this.lessCorners()}>${icon(mdiDeleteOutline, 18)}Remove it</button></div>` : nothing}`}
      <div class="btns">${how === "shape" ? html`<button class="btn pri" ?disabled=${!area} @click=${() => void this.saveRoom()}>Save the room</button>` : nothing}
        <button class="btn" @click=${() => this.stopTool()}>Cancel</button>
        ${id ? html`<button class="btn bad" @click=${() => void this.deleteRoom(id)}>${icon(mdiDeleteOutline, 18)}Delete</button>` : nothing}</div></section>`;
  }

  private async saveRoom(): Promise<void> {
    const { drawing, floor } = this;
    if (!drawing || !floor || !drawing.area || drawing.how !== "shape") return;
    const path = movedPath(drawing.path, (p) => toImage(floor, p));
    const saved = await this.store.change("shape/set", { ...(drawing.id ? { shape: drawing.id } : {}), floor: floor.id, area: drawing.area, path });
    // Something else may have been opened while it was saved.
    if (saved && this.drawing?.path === drawing.path) this.stopTool();
  }

  private async deleteRoom(shape: string): Promise<void> {
    const old = this.data.shapes.find((s) => s.id === shape);
    const floor = this.data.floors.find((f) => f.id === old?.floor);
    if (!old || !floor || !(await this.store.change("shape/delete", { shape }))) return;
    this.stopTool();
    const path = movedPath(old.path, (p) => toImage(floor, p));
    this.undo(`${this.store.area(old.area) || "The room"} is off the plan`, () => this.store.change("shape/set", { floor: floor.id, area: old.area, path }));
  }

  private dropZone(floor: Floor) {
    const over = (on: boolean) => (e: DragEvent): void => {
      e.preventDefault();
      (e.currentTarget as Element).classList.toggle("over", on);
    };
    return html`<div class="drop" @dragover=${over(true)} @dragleave=${over(false)} @drop=${(e: DragEvent) => {
      over(false)(e);
      const file = e.dataTransfer?.files[0];
      if (file) void this.upload(floor, file);
    }}>
      <p style="color:var(--primary-text-color);font-size:16px;font-weight:500">Floor plan of ${floor.name}</p>
      <p>PNG, JPEG or WebP, up to 25 MB. It stays in your Home Assistant and is shown only after a login.</p>
      <div class="btns">${this.filePick(floor, "Choose a picture", true)}</div></div>`;
  }

  private filePick(floor: Floor, text: string, main = false) {
    return html`<button class="btn ${main ? "pri" : ""}" ?disabled=${this.busy} @click=${(e: Event) => ((e.currentTarget as Element).nextElementSibling as HTMLInputElement).click()}>${icon(mdiUpload, 18)}${this.busy ? "Uploading" : text}</button>
      <input type="file" accept="image/png,image/jpeg,image/webp" aria-label=${`Floor plan of ${floor.name}`} @change=${(e: Event) => {
        const box = e.target as HTMLInputElement;
        const file = box.files?.[0];
        box.value = "";
        if (file) void this.upload(floor, file);
      }} />`;
  }

  private async upload(floor: Floor, file: File): Promise<void> {
    if (file.size > 25 * 1024 * 1024) return toast(this, "The picture is larger than 25 MB");
    this.busy = true;
    const answer = await this.store.send(`image/${floor.id}`, file);
    this.busy = false;
    if (!answer) return;
    this.tab = "floors";
    this.stopTool();
    if (!floor.image) this.tool = "scale";
    else if (answer.fits) toast(this, "The new picture is in place");
    else toast(this, "The new picture has another shape. Use Line up, or set the scale again.");
  }

  private async addFloor(): Promise<void> {
    const name = await this.ask("Add a floor", "Name", ["Ground floor", "First floor", "Second floor", "Roof"].find((n) => !this.data.floors.some((f) => f.name === n)) ?? "");
    if (!name) return;
    const done = await this.store.change<{ id: string }>("floor/add", { name });
    if (!done) return;
    this.stopTool();
    this.tab = "floors";
    this.store.keep({ floor: done.result.id });
  }

  private async rename(floor: Floor): Promise<void> {
    const name = await this.ask("Rename the floor", "Name", floor.name);
    if (name && name !== floor.name) await this.store.change("floor/rename", { floor: floor.id, name });
  }

  private async removeFloor(floor: Floor, devices: number): Promise<void> {
    const ok = await this.confirm(
      `Delete ${floor.name}?`,
      `Its floor plan and the places of ${plural(devices, "device")} are deleted. Scans and history stay. This cannot be undone.`,
      "Delete",
    );
    if (!ok) return;
    this.stopTool();
    await this.store.change("floor/delete", { floor: floor.id });
  }

  private ask(title: string, label: string, value: string): Promise<string | null> {
    return new Promise((resolve) => fire(this, "zmap-dialog", { title, label, value, ok: "Save", resolve }));
  }

  private confirm(title: string, text: string, ok: string): Promise<boolean> {
    return new Promise((resolve) => fire(this, "zmap-dialog", { title, text, ok, bad: true, resolve: (v: string | null) => resolve(v !== null) }));
  }

  // ----------------------------------------------------------------------- scale and line up

  private toolCard(floor: Floor) {
    if (this.tool === "room" && this.drawing) return this.roomCard(floor);
    return this.tool === "scale" ? this.scaleCard(floor) : this.lineupCard(floor);
  }

  private scaleCard(floor: Floor) {
    const line = this.line;
    const typed = Number(this.length.replace(",", "."));
    const valid = this.length.trim() !== "" && Number.isFinite(typed) && typed >= 0.05 && typed <= 1000;
    let now = "";
    if (line) {
      const [a, b] = [toPlan(floor, line.from), toPlan(floor, line.to)];
      now = metresText(Math.hypot(a[0] - b[0], a[1] - b[1]));
    }
    return html`<section class="grp tool">
      <header class="gh"><span class="gt" role="heading" aria-level="3">Set the scale ${help("scale")}</span></header>
      <ol class="steps"><li>Draw a line along a wall or another length you know. Drag its ends to correct it${this.narrow ? "; zoom with two fingers" : ""}.</li><li>Type how long it is in metres.</li></ol>
      ${line
        ? html`<div class="row"><span class="lb"><span class="t">Real length</span>${floor.scaled ? html`<span class="s">${now} at the present scale</span>` : nothing}</span>
            <span class="ct"><input id="length" class="txt n big num" type="text" inputmode="decimal" placeholder="5.00" aria-label="Real length in metres" .value=${this.length}
              @input=${(e: Event) => (this.length = (e.target as HTMLInputElement).value)}
              @keydown=${(e: KeyboardEvent) => e.key === "Enter" && valid && void this.saveScale(floor, typed)} /> m</span></div>`
        : nothing}
      <div class="btns"><button class="btn pri" ?disabled=${!line || !valid} @click=${() => void this.saveScale(floor, typed)}>Save the scale</button>
        <button class="btn" @click=${() => this.stopTool()}>${floor.scaled ? "Close" : "Later"}</button></div></section>`;
  }

  private async saveScale(floor: Floor, metres: number): Promise<void> {
    const line = this.line!;
    if (!(await this.store.change("floor/scale", { floor: floor.id, line: [line.from, line.to], metres }))) return;
    this.stopTool();
    toast(this, "Scale saved");
    if (this.devices.some((d) => !d.position)) this.tab = "devices";
  }

  private startLineup(here: Device[]): void {
    this.stopTool();
    this.tool = "lineup";
    // The two devices farthest apart: the picture then lies right in between, too.
    let best: [Device, Device] = [here[0], here[1]];
    for (const a of here) for (const b of here) if (metresBetween(a, b)! > metresBetween(...best)!) best = [a, b];
    this.pairs = best.map((d) => ({ ieee: d.ieee, pixel: null }));
  }

  private lineupCard(floor: Floor) {
    const here = this.devices.filter((d) => d.position?.floor === floor.id);
    const ready = this.pairs.length === 2 && this.pairs.every((p) => p.pixel) && this.pairs[0].ieee !== this.pairs[1].ieee;
    return html`<section class="grp tool">
      <header class="gh"><span class="gt" role="heading" aria-level="3">Line up the picture ${help("lineup")}</span></header>
      <p class="muted sm">Tap where these two devices belong on the picture. The picture then moves under all devices.</p>
      ${this.pairs.map((pair, i) => html`<div class="row"><span class="chip">${i + 1}</span><span class="lb">
          ${select(`Device ${i + 1}`, here.map((d) => [d.ieee, d.name] as const), pair.ieee, (ieee) => (this.pairs = this.pairs.map((p, j) => (j === i ? { ieee, pixel: null } : p))))}</span>
        ${pair.pixel ? html`<button class="btn" @click=${() => (this.pairs = this.pairs.map((p, j) => (j === i ? { ...p, pixel: null } : p)))}>Again</button>` : html`<span class="muted sm">tap the plan</span>`}</div>`)}
      <div class="btns"><button class="btn pri" ?disabled=${!ready} @click=${() => void this.saveLineup(floor)}>Line up</button>
        <button class="btn" @click=${() => this.stopTool()}>Cancel</button></div></section>`;
  }

  private async saveLineup(floor: Floor): Promise<void> {
    const plan = this.pairs.map((p) => {
      const at = this.devices.find((d) => d.ieee === p.ieee)!.position!;
      return [at.x, at.y];
    });
    if (await this.store.change("floor/align", { floor: floor.id, pixels: this.pairs.map((p) => p.pixel), plan })) {
      this.stopTool();
      toast(this, "The picture is lined up");
    }
  }

  // ----------------------------------------------------------------------- rooms

  private roomSelect(device: Device) {
    return select(
      `Room of ${device.name}`,
      [["", "No room"], ...this.data.areas.map((a) => [a.id, a.name] as const).sort((a, b) => a[1].localeCompare(b[1]))],
      roomOf(device) ?? "",
      (area) => void this.store.change("rooms/set", { rooms: { [device.ieee]: area || null } }),
    );
  }

  private roomLists() {
    const open = this.devices.filter((d) => !d.room && d.type !== "Coordinator");
    const clear = open.filter((d) => d.suggested && !d.suggested.other);
    const done = this.devices.filter((d) => d.room);
    const byName = (a: Device, b: Device): number => Number(!!b.suggested?.other) - Number(!!a.suggested?.other) || a.name.localeCompare(b.name);
    const line = (d: Device) => html`<div class="row under">
      <span class="lb"><span class="wrap" style="font-weight:500">${d.name}</span><span class="s ${d.suggested?.other && !d.room ? "conflict" : ""}">${
        d.room ? "Confirmed"
        : !d.suggested ? "No suggestion"
        : d.suggested.other ? `Home Assistant says ${this.store.area(d.suggested.area_id)}, the name says ${this.store.area(d.suggested.other)}`
        : d.suggested.source === "name" ? "From its name" : d.suggested.source === "plan" ? "From its place on the plan" : "From Home Assistant"
      }</span></span>
      <span class="ct">${this.roomSelect(d)}${d.room || !d.suggested ? nothing : html`<button class="btn" aria-label=${`Confirm the room of ${d.name}`} @click=${() => void this.store.change("rooms/set", { rooms: { [d.ieee]: d.suggested!.area_id } })}>${icon(mdiCheck, 18)}</button>`}</span></div>`;
    return html`
      ${open.length
        ? group("To confirm", html`${[...open].sort(byName).map(line)}`, {
            help: "rooms",
            sub: "Where the area and the name do not agree, check it yourself",
            actions: clear.length ? html`<button class="btn pri" @click=${() => void this.store.change("rooms/set", { rooms: Object.fromEntries(clear.map((d) => [d.ieee, d.suggested!.area_id])) })}>Confirm ${clear.length} clear ones</button>` : nothing,
          })
        : nothing}
      ${done.length ? group("Confirmed", html`${[...done].sort(byName).map(line)}`, { help: "rooms" }) : nothing}
      ${!open.length && !done.length ? html`<div class="empty">No devices yet</div>` : nothing}`;
  }
}
