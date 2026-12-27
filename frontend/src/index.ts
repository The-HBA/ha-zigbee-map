/** The bundle: one page for the sidebar. Each element is defined only once, so a second load does no harm. */
import { LineChart } from "./chart";
import { EditArea } from "./edit-area";
import { HistoryArea } from "./history-area";
import { MapArea } from "./map-area";
import { ZigbeeMapPanel } from "./panel";
import { PlanView } from "./plan";
import { SettingsArea } from "./settings-area";

const elements: [string, CustomElementConstructor][] = [
  ["zmap-plan", PlanView],
  ["zmap-chart", LineChart],
  ["zmap-map", MapArea],
  ["zmap-edit", EditArea],
  ["zmap-history", HistoryArea],
  ["zmap-settings", SettingsArea],
  ["zigbee-map-panel", ZigbeeMapPanel],
];
for (const [tag, element] of elements) if (!customElements.get(tag)) customElements.define(tag, element);
