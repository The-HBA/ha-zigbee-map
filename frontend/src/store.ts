/** What every area of the page shares: the data, the ways to change it, and small things kept per browser. */
import type { Wall } from "./logic";
import { Field, learn, newPlaces, raster, whereabouts, type Model, type NewPlace, type Raster } from "./signal";
import type { Floor, Hass, HealthData, Link, OldScan, Overview, Point } from "./types";
import { errorText, toast } from "./ui";
import { wallsFor } from "./walls";

const DOMAIN = "zigbee_map";
const KEPT = "zigbee-map";

export interface Prefs {
  floor: string;
  links: "best" | "weak" | "all" | "none";
  direction: "weaker" | "stronger";
  names: boolean;
  dark: boolean;
  /** What lies on the plan: the links, or the estimated signal. */
  layer: "links" | "signal";
  unknown: boolean;
}
const PREFS: Prefs = { floor: "", links: "best", direction: "weaker", names: true, dark: true, layer: "links", unknown: true };

export class Store {
  hass!: Hass;
  data: Overview | null = null;
  links: Link[] = [];
  /** An older scan the user looks at instead of the last one. */
  old: OldScan | null = null;
  prefs: Prefs = PREFS;
  /** Per floor: which picture, and its address in this page. */
  private pictures = new Map<string, { image: string; url: Promise<string> }>();

  constructor(
    private host: EventTarget,
    readonly changed: () => void,
  ) {
    try {
      this.prefs = { ...PREFS, ...(JSON.parse(localStorage.getItem(KEPT) ?? "{}") as Partial<Prefs>) };
    } catch {
      // not allowed or not valid: the defaults do
    }
  }

  get admin(): boolean {
    return this.hass.user?.is_admin ?? false;
  }

  get darkTheme(): boolean {
    return this.hass.themes?.darkMode ?? false;
  }

  keep(prefs: Partial<Prefs>): void {
    this.prefs = { ...this.prefs, ...prefs };
    try {
      localStorage.setItem(KEPT, JSON.stringify(this.prefs));
    } catch {
      // private browsing: it holds until the page closes
    }
    this.changed();
  }

  ask<T>(name: string, fields: Record<string, unknown> = {}): Promise<T> {
    return this.hass.callWS<T>({ type: `${DOMAIN}/${name}`, ...fields });
  }

  /** Change something; a failure is told to the user. Returns null when it failed. */
  async change<T = unknown>(name: string, fields: Record<string, unknown> = {}): Promise<{ result: T } | null> {
    try {
      return { result: await this.ask<T>(name, fields) };
    } catch (err) {
      toast(this.host, errorText(err));
      return null;
    }
  }

  /** The address of a floor's picture inside this page: it needs the login, so it cannot be a plain link. */
  picture(floor: { id: string; image: string | null }): Promise<string> {
    if (!floor.image) return Promise.resolve("");
    const { id, image } = floor;
    const old = this.pictures.get(id);
    if (old?.image === image) return old.url;
    const url = this.hass.fetchWithAuth(`/api/${DOMAIN}/image/${id}`).then(async (response) => {
      if (!response.ok) throw new Error("The floor plan could not be loaded");
      return URL.createObjectURL(await response.blob());
    });
    this.pictures.set(id, { image, url });
    url.then(() => this.release(old)).catch(() => this.pictures.get(id)?.url === url && this.pictures.delete(id));
    return url;
  }

  private release(picture?: { url: Promise<string> }): void {
    picture?.url.then((url) => URL.revokeObjectURL(url)).catch(() => undefined);
  }

  // ------------------------------------------------------------------------- estimates of the signal

  private walls = new Map<string, { image: string; walls: Wall[] | null }>();
  private estimate: { key: string; fields: Map<string, Field>; model: Model } | null = null;
  private rasters = new WeakMap<Field, Raster | null>();
  private places = new WeakMap<Field, NewPlace[]>();
  /** The last numbers of the Health tab, so that it does not open empty. */
  health: HealthData | null = null;

  private wallsOn(floor: Floor): Wall[] | null {
    if (!floor.image) return [];
    const { id, image } = floor;
    const old = this.walls.get(id);
    if (old?.image === image) return old.walls;
    this.walls.set(id, { image, walls: null });
    const mine = this.walls.get(id);
    this.picture(floor)
      .then(wallsFor)
      .then((walls) => {
        if (this.walls.get(id) !== mine) return;
        this.walls.set(id, { image, walls });
        this.changed();
      })
      .catch(() => {
        // Without the picture there is nothing to say about walls: ask again a little later.
        window.setTimeout(() => {
          if (this.walls.get(id) !== mine) return;
          this.walls.delete(id);
          this.changed();
        }, 5000);
      });
    return null;
  }

  /** The estimate for every floor with a scale; null while the walls are looked for or before a scan. */
  fields(): { fields: Map<string, Field>; model: Model } | null {
    const { data } = this;
    if (!data?.scan) return null;
    const floors = data.floors.filter((f) => f.image && f.scaled);
    const walls = new Map(floors.map((f) => [f.id, this.wallsOn(f)]));
    if ([...walls.values()].includes(null)) return null;
    const key = JSON.stringify([
      data.scan.id, floors.map((f) => [f.id, f.image, f.scale, f.angle, f.tx, f.ty]),
      data.devices.map((d) => [d.ieee, d.position, d.best, d.online, d.wall_off, d.joined]),
    ]);
    if (this.estimate?.key !== key) {
      const model = learn(data.devices, this.links, floors, walls as Map<string, Wall[]>);
      this.estimate = { key, model, fields: new Map(floors.map((f) => [f.id, new Field(f, model, walls.get(f.id)!, data.devices)])) };
    }
    return this.estimate;
  }

  areas(field: Field): Raster | null {
    if (!this.rasters.has(field)) this.rasters.set(field, raster(field));
    return this.rasters.get(field)!;
  }

  newPlaces(field: Field): NewPlace[] {
    if (!this.places.has(field)) this.places.set(field, newPlaces(field, this.data!.devices, this.data!.settings));
    return this.places.get(field)!;
  }

  private spots: { of: unknown; unknown: unknown; found: Map<string, { floor: string; at: Point; heard: number }> } | null = null;

  /** Where the unknown devices probably are, by their address. */
  whereabouts(): Map<string, { floor: string; at: Point; heard: number }> {
    const estimate = this.fields();
    const unknown = this.data?.unknown ?? [];
    if (!estimate) return new Map();
    const seen = JSON.stringify(unknown);
    if (this.spots?.of !== estimate || this.spots.unknown !== seen) {
      const found = new Map<string, { floor: string; at: Point; heard: number }>();
      for (const one of unknown.slice(0, 20)) {
        const at = whereabouts(one, this.data!.devices, estimate.fields);
        if (at) found.set(one.ieee, at);
      }
      this.spots = { of: estimate, unknown: seen, found };
    }
    return this.spots.found;
  }

  forgetPictures(): void {
    for (const picture of this.pictures.values()) this.release(picture);
    this.pictures.clear();
    this.walls.clear();
  }

  async send(path: string, file: Blob): Promise<Record<string, unknown> | null> {
    try {
      const response = await this.hass.fetchWithAuth(`/api/${DOMAIN}/${path}`, { method: "POST", body: file });
      const text = await response.text();
      let answer: Record<string, unknown> = {};
      try {
        answer = JSON.parse(text) as Record<string, unknown>;
      } catch {
        answer = { message: response.status === 413 ? "The file is too large" : text || `Error ${response.status}` };
      }
      if (!response.ok) throw new Error(String(answer.message ?? response.status));
      return answer;
    } catch (err) {
      toast(this.host, errorText(err));
      return null;
    }
  }

  /** Save a file through a short-lived signed address: works in a browser and in the Home Assistant app. */
  async download(path: string): Promise<void> {
    try {
      const { path: signed } = await this.hass.callWS<{ path: string }>({ type: "auth/sign_path", path: `/api/${DOMAIN}/${path}` });
      const link = document.createElement("a");
      link.href = signed;
      link.download = "";
      document.body.append(link);
      link.click();
      link.remove();
    } catch (err) {
      toast(this.host, errorText(err));
    }
  }

  // ------------------------------------------------------------------------- words with names

  area(id: string | null | undefined): string {
    return this.data?.areas.find((a) => a.id === id)?.name ?? "";
  }

  name(ieee: string): string {
    return this.data?.devices.find((d) => d.ieee === ieee)?.name ?? this.old?.devices.find((d) => d.ieee === ieee)?.name ?? ieee;
  }

  /** A calendar day ("2030-05-15") in words, the same in every time zone. */
  day(day: string): string {
    const year: Intl.DateTimeFormatOptions = day.startsWith(`${new Date().getFullYear()}`) ? {} : { year: "numeric" };
    return new Date(day).toLocaleDateString(this.hass.locale?.language || undefined, { day: "numeric", month: "short", ...year, timeZone: "UTC" });
  }

  when(value: string | number | Date, style: "full" | "day" | "time" = "full"): string {
    const date = new Date(value);
    const language = this.hass.locale?.language || undefined;
    const zone = this.hass.config?.time_zone;
    const day: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) };
    const time: Intl.DateTimeFormatOptions = {
      hour: "numeric",
      minute: "2-digit",
      ...(this.hass.locale?.time_format === "24" ? { hour12: false } : this.hass.locale?.time_format === "12" ? { hour12: true } : {}),
    };
    try {
      return new Intl.DateTimeFormat(language, { ...(style === "time" ? {} : day), ...(style === "day" ? {} : time), timeZone: zone }).format(date);
    } catch {
      return date.toLocaleString();
    }
  }
}
