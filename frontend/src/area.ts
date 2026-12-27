/** The base of the four areas: they get the store and draw again whenever the page does. */
import { LitElement, type PropertyValues } from "lit";
import type { Store } from "./store";
import type { Floor, Overview } from "./types";
import { toast } from "./ui";

/** Where the user is. Home Assistant builds the page anew when its access changes: then it opens at the same place. */
export const place = { area: "map", tab: "", left: 0 };

export abstract class Area extends LitElement {
  static override properties = {
    store: { attribute: false },
    tick: { attribute: false },
    narrow: { type: Boolean, reflect: true },
    images: { state: true },
  };
  store!: Store;
  /** Counts up with every change of the store. */
  tick = 0;
  narrow = false;
  private images: Record<string, string> = {};

  protected override updated(_changed: PropertyValues): void {
    place.tab = (this as { tab?: string }).tab ?? "";
  }

  get data(): Overview {
    return this.store.data!;
  }

  /** The floor the user looks at; the first one until they choose. */
  get floor(): Floor | undefined {
    const floors = this.data.floors;
    return floors.find((f) => f.id === this.store.prefs.floor) ?? floors[0];
  }

  /** On a phone the plan is as high as its picture needs, within half of the screen. */
  protected planStyle(floor: Floor, free = 40): string {
    if (!this.narrow || !floor.width || !floor.height) return "";
    const flat = Math.abs(Math.cos(floor.angle)) > 0.7;
    const [w, h] = flat ? [floor.width, floor.height] : [floor.height, floor.width];
    return `height:clamp(240px, calc((100vw - 24px) * ${(h / w).toFixed(4)} + ${free - 16}px), 64dvh)`;
  }

  /** The loaded picture of a floor, or "" while it loads. */
  protected imageOf(floor: Floor): string {
    if (!floor.image) return "";
    const ready = this.images[floor.image];
    if (ready === undefined) {
      this.images = { ...this.images, [floor.image]: "" };
      this.store
        .picture(floor)
        .then((url) => (this.images = { ...this.images, [floor.image!]: url }))
        .catch(() => {
          toast(this, "The floor plan could not be loaded. Trying again.");
          // Without the entry the next drawing asks again.
          window.setTimeout(() => {
            this.images = Object.fromEntries(Object.entries(this.images).filter(([name]) => name !== floor.image));
          }, 5000);
        });
    }
    return ready ?? "";
  }
}
