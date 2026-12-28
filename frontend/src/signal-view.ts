/** The estimates of signal.ts as pictures and lists, for the Map and the Health tab. */
import { html, nothing, type TemplateResult } from "lit";
import { mdiMapMarkerQuestionOutline, mdiMapOutline } from "@mdi/js";
import { boxOf, middleOf, plural, quality, type Limits } from "./logic";
import type { Layer } from "./plan";
import { colourOf, confidence, type Colour, type Model, type NewPlace, type Raster } from "./signal";
import type { Store } from "./store";
import type { Floor, Unknown } from "./types";
import { fire, icon, swatch } from "./ui";


const drawn = new WeakMap<Raster, { key: string; layer: Layer }>();

/** The colours of the theme, as numbers. */
export function coloursOf(element: Element): [Colour, Colour, Colour] {
  const style = getComputedStyle(element);
  return ["--q-good", "--q-fair", "--q-weak"].map((name) => {
    const hex = style.getPropertyValue(name).trim().replace("#", "");
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) || 0) as Colour;
  }) as [Colour, Colour, Colour];
}

export function layerOf(area: Raster, limits: Limits, colours: [Colour, Colour, Colour]): Layer | null {
  const key = JSON.stringify([limits.lqi_weak, limits.lqi_good, colours]);
  const old = drawn.get(area);
  if (old?.key === key) return old.layer;
  const canvas = document.createElement("canvas");
  canvas.width = area.columns;
  canvas.height = area.rows;
  const ink = canvas.getContext("2d");
  if (!ink) return null;
  const picture = ink.createImageData(area.columns, area.rows);
  area.values.forEach((lqi, i) => {
    if (lqi < 0) return;
    const [r, g, b] = colourOf(lqi, limits, colours);
    picture.data.set([r, g, b, 255], 4 * i);
  });
  ink.putImageData(picture, 0, 0);
  const layer = { url: canvas.toDataURL(), left: area.left, top: area.top, width: area.columns * area.step, height: area.rows * area.step };
  drawn.set(area, { key, layer });
  return layer;
}

/** The room a place is in, as drawn on the plan. */
export function roomAt(store: Store, floor: string, at: [number, number]): string {
  const found = store.data!.shapes.find((shape) => {
    if (shape.floor !== floor) return false;
    const corners = shape.path.flatMap((_, k) => [shape.path[k].p, middleOf(shape.path, k)]);
    const box = boxOf(corners);
    if (at[0] < box.left || at[0] > box.right || at[1] < box.top || at[1] > box.bottom) return false;
    let inside = false;
    corners.forEach(([x1, y1], k) => {
      const [x2, y2] = corners[(k + 1) % corners.length];
      if (y1 > at[1] !== y2 > at[1] && at[0] < x1 + ((at[1] - y1) / (y2 - y1)) * (x2 - x1)) inside = !inside;
    });
    return inside;
  });
  return found ? store.area(found.area) : "";
}

export const basis = (model: Model): string =>
  model.links ? `Learned from ${plural(model.links, "link")} in your home, confidence ${confidence(model)}` : "From typical values, not from your home yet, confidence low";

/** The numbered places for a new router on one floor. */
export function placesList(store: Store, floor: Floor, places: NewPlace[], show?: () => void): TemplateResult {
  const { settings } = store.data!;
  return html`<div class="list">${places.map((place, i) => {
    const room = roomAt(store, floor.id, place.at);
    const [first] = place.helps;
    return html`<div class="item" style="cursor:default;align-items:flex-start"><span class="chip num">${i + 1}</span>
      <span class="im"><span class="in">${room || `On ${floor.name}`}, near ${store.name(place.via)}</span>
        <span class="is">${[
          first ? html`Helps ${plural(place.helps.length, "device")}: ${place.helps.slice(0, 3).map((h, k) => html`${k ? ", " : ""}${store.name(h.ieee)} from ${h.before} to about ${h.after}`)}` : nothing,
          place.area ? html`${first ? ". " : ""}Covers about ${place.area} m² that ${place.area === 1 ? "is" : "are"} weak now` : nothing,
        ]}</span></span>
      ${swatch(quality(place.lqi, settings), html`<span class="num" title="Its own link, estimated">${place.lqi}</span>`)}</div>`;
  })}</div>
  ${show ? html`<div class="btns"><button class="btn" @click=${show}>${icon(mdiMapOutline, 18)}Show on the map</button></div>` : nothing}`;
}

const KIND = (one: Unknown): string => (one.router === true ? "Router" : one.router === false ? "Battery device" : "Unknown kind");

export const unknownTitle = (one: Unknown): string => `${KIND(one)}${one.maker ? `, ${one.maker}` : ""}`;

export function unknownList(store: Store, from: EventTarget): TemplateResult {
  const spots = store.whereabouts();
  return html`<div class="list">${store.data!.unknown.map((one) => html`<button class="item" ?disabled=${!spots.has(one.ieee)} @click=${() => fire(from, "zmap-go", { area: "map", ghost: one.ieee })}>
      <span class="im"><span class="in">${unknownTitle(one)}</span>
        <span class="is">${one.ieee}. ${one.heard.length ? html`Heard by ${plural(one.heard.length, "router")}, best by ${store.name(one.heard[0].ieee)} (${one.heard[0].lqi})` : "The next scan shows who hears it"}</span></span>
      ${spots.has(one.ieee) ? icon(mdiMapMarkerQuestionOutline, 20) : nothing}</button>`)}</div>`;
}

