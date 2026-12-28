/** A small line chart: one series, gaps where there is no data, a crosshair, and the numbers as a table. */
import { css, html, LitElement, nothing, svg } from "lit";
import { shared } from "./styles";

export interface ChartPoint {
  /** Milliseconds. */
  t: number;
  value: number | null;
  label: string;
}

export class LineChart extends LitElement {
  static override properties = {
    points: { attribute: false },
    limits: { attribute: false },
    name: {},
    unit: {},
    top: { type: Number },
    height: { type: Number },
    width: { state: true },
    at: { state: true },
    table: { type: Boolean },
  };
  points: ChartPoint[] = [];
  /** Horizontal lines with a name, such as "Weak". */
  limits: { value: number; name: string }[] = [];
  name = "";
  /** Behind the number, such as " ms". */
  unit = "";
  /** The top of the scale; worked out from the data when 0. */
  top = 0;
  height = 150;
  width = 300;
  at: number | null = null;
  table = false;
  private watcher = new ResizeObserver(() => (this.width = this.clientWidth || this.width));

  static override styles = [
    shared,
    css`
      :host { display: block; position: relative; min-width: 0; }
      svg { width: 100%; touch-action: pan-y; }
      .grid { stroke: var(--line); stroke-width: 1; }
      .limit { stroke: var(--t2); stroke-width: 1; stroke-dasharray: 4 4; opacity: 0.7; }
      .series { stroke: var(--primary-color); stroke-width: 2; fill: none; stroke-linejoin: round; stroke-linecap: round; }
      .dot { fill: var(--primary-color); stroke: var(--bg); stroke-width: 2; }
      .cursor { stroke: var(--t2); stroke-width: 1; }
      text { font-size: 11px; fill: var(--t2); font-variant-numeric: tabular-nums; }
      .tip { position: absolute; top: 0; padding: 6px 10px; border-radius: 8px; background: var(--card-background-color); border: 1px solid var(--line); box-shadow: 0 4px 14px rgb(0 0 0 / 25%); font-size: 12px; pointer-events: none; white-space: nowrap; }
      .tip b { display: block; font-size: 14px; }
      .tablewrap { max-height: 240px; overflow-y: auto; }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    this.watcher.observe(this);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.watcher.disconnect();
  }

  protected override render() {
    if (this.table)
      return html`<div class="tablewrap"><table>
        <tr><th>When</th><th class="r">${this.name}</th></tr>
        ${[...this.points].reverse().map((p) => html`<tr><td>${p.label}</td><td class="r">${p.value ?? "no data"}</td></tr>`)}
      </table></div>`;
    const known = this.points.filter((p) => p.value !== null);
    if (!known.length) return html`<div class="empty">No data yet</div>`;
    const [w, h] = [this.width, this.height];
    const highest = Math.max(...known.map((p) => p.value!), 1);
    // 1, 2 or 5 with zeros behind: at most four lines
    const step = this.top ? 50 : ([...Array(24).keys()].map((i) => [1, 2, 5][i % 3] * 10 ** Math.floor(i / 3)).find((s) => highest / s <= 4) ?? highest);
    const [left, right, top, bottom] = [highest >= 10_000 ? 44 : 34, 8, 10, 20];
    const max = this.top || Math.ceil(highest / step) * step;
    const [t0, t1] = [this.points[0].t, this.points[this.points.length - 1].t];
    const x = (t: number): number => (t1 === t0 ? (left + w - right) / 2 : left + ((t - t0) / (t1 - t0)) * (w - left - right));
    const y = (v: number): number => top + (1 - v / max) * (h - top - bottom);
    let path = "";
    let open = false;
    this.points.forEach((p, i) => {
      if (p.value === null) {
        open = false;
        return;
      }
      const alone = !open && (this.points[i + 1]?.value ?? null) === null;
      path += `${open ? "L" : "M"}${x(p.t).toFixed(1)} ${y(p.value).toFixed(1)}`;
      if (alone) path += "h0.01";
      open = true;
    });
    const point = this.at === null ? null : this.points[this.at];
    const nearest = (e: PointerEvent): void => {
      const px = e.clientX - this.getBoundingClientRect().left;
      let best = 0;
      this.points.forEach((p, i) => {
        if (Math.abs(x(p.t) - px) < Math.abs(x(this.points[best].t) - px)) best = i;
      });
      this.at = best;
    };
    const move = (e: KeyboardEvent): void => {
      const way = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!way) return;
      e.preventDefault();
      this.at = Math.min(this.points.length - 1, Math.max(0, (this.at ?? this.points.length) + way));
    };
    const lines = [];
    for (let v = 0; v <= max + 1e-9; v += step) lines.push(v);
    return html`<svg height=${h} viewBox="0 0 ${w} ${h}" role="img" tabindex="0"
        aria-label=${`${this.name}: ${known.length} values, last ${known[known.length - 1].value}`}
        @pointermove=${nearest} @pointerdown=${nearest} @pointerleave=${() => (this.at = null)} @keydown=${move} @blur=${() => (this.at = null)}>
        ${lines.map((v) => svg`<line class="grid" x1=${left} x2=${w - right} y1=${y(v)} y2=${y(v)}></line><text x=${left - 6} y=${y(v) + 4} text-anchor="end">${v.toLocaleString("en")}</text>`)}
        ${this.limits.map((l) => svg`<line class="limit" x1=${left} x2=${w - right} y1=${y(l.value)} y2=${y(l.value)}></line><text x=${w - right} y=${y(l.value) - 3} text-anchor="end">${l.name}</text>`)}
        <text x=${left} y=${h - 4}>${this.points[0].label}</text>
        ${this.points.length > 1 ? svg`<text x=${w - right} y=${h - 4} text-anchor="end">${this.points[this.points.length - 1].label}</text>` : nothing}
        <path class="series" d=${path}></path>
        ${point
          ? svg`<line class="cursor" x1=${x(point.t)} x2=${x(point.t)} y1=${top} y2=${h - bottom}></line>
              ${point.value === null ? nothing : svg`<circle class="dot" r="5" cx=${x(point.t)} cy=${y(point.value)}></circle>`}`
          : nothing}
      </svg>
      ${point
        ? html`<div class="tip" style=${x(point.t) > w / 2 ? `right:${w - x(point.t) + 10}px` : `left:${x(point.t) + 10}px`}><b>${point.value === null ? "No data" : `${point.value.toLocaleString("en")}${this.unit}`}</b>${point.label}</div>`
        : nothing}`;
  }
}
