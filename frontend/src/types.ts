/** What the integration sends (websocket_api.py and hub.py) and what we use of Home Assistant. */

export interface Hass {
  callWS<T>(msg: Record<string, unknown>): Promise<T>;
  fetchWithAuth(path: string, init?: RequestInit): Promise<Response>;
  connection: {
    subscribeMessage<T>(cb: (event: T) => void, msg: Record<string, unknown>, options?: { resubscribe?: boolean }): Promise<() => void>;
  };
  themes?: { darkMode?: boolean };
  user?: { is_admin: boolean };
  locale?: { language: string; time_format?: string };
  config?: { time_zone?: string };
  dockedSidebar?: string;
}

export type Point = [number, number];
export type DeviceType = "Coordinator" | "Router" | "EndDevice";

export interface Settings {
  schedule_mode: "off" | "hours" | "daily" | "weekly";
  schedule_hours: number;
  schedule_time: string;
  schedule_weekday: number;
  keep_scans: number;
  keep_summary_days: number;
  lqi_weak: number;
  lqi_good: number;
  scan_timeout_min: number;
  everyone_can_view: boolean;
  quiet_min: number;
  auto_place: boolean;
  z2m_url: string;
}

export interface Floor {
  id: string;
  name: string;
  image: string | null;
  width: number | null;
  height: number | null;
  scaled: boolean;
  scale: number;
  angle: number;
  tx: number;
  ty: number;
  line: { from: Point; to: Point; metres: number } | null;
}

export interface Position {
  floor: string;
  x: number;
  y: number;
  /** Put there by its room; the user has not looked at the spot yet. */
  auto?: boolean;
}

/** A corner of a room, with the handles before and after it when it is part of a curve. */
export interface RoomNode {
  p: Point;
  i: Point | null;
  o: Point | null;
}

/** A room drawn on a floor, in metres. */
export interface Shape {
  id: string;
  floor: string;
  area: string;
  path: RoomNode[];
}

/** Where a battery device would probably go without its router. */
export interface NextRouters {
  now: string[];
  next: { ieee: string; why: "listed" | "earlier" | "near"; lqi: number | null; at: string | null; metres: number | null }[];
}

export interface Suggestion {
  area_id: string;
  source: "name" | "plan";
}

export interface Device {
  ieee: string;
  name: string;
  type: DeviceType;
  model: string | null;
  vendor: string | null;
  room: string | null;
  /** What it is, from what Zigbee2MQTT says it can do; null when nothing fits. */
  kind: string | null;
  /** The icon chosen on this page instead. */
  icon: string | null;
  /** Its area in Home Assistant, or chosen on this page for a device without one. */
  room_from: "home_assistant" | "page" | null;
  /** A guess for a device without a room. */
  suggested: Suggestion | null;
  position: Position | null;
  online: boolean | null;
  last_seen: number | null;
  battery: number | null;
  ha_device: string | null;
  joined: boolean | null;
  scanned: boolean;
  answered: boolean | null;
  best: number | null;
  links: number;
  /** The user says that people switch it off at the wall. */
  wall_off?: boolean;
}

/** A device that routers hear and Zigbee2MQTT does not know. */
export interface Unknown {
  ieee: string;
  /** null: a scan of an older version does not say. */
  router: boolean | null;
  maker: string | null;
  /** Best first. */
  heard: { ieee: string; lqi: number }[];
}

/** ab: how well a hears b. ba: how well b hears a. null: that side gave no reading. */
export interface Link {
  a: string;
  b: string;
  ab: number | null;
  ba: number | null;
  ra: number;
  rb: number;
  child: string | null;
  weak: number;
}

export interface Summary {
  devices: number;
  routers: number;
  silent_routers: number;
  links: number;
  weak_links: number;
  weak_devices: number;
  no_data: number;
}

export interface ScanHead {
  id: number;
  at: string;
  day?: string;
  duration: number | null;
  trigger: "manual" | "schedule" | "external";
  routes: boolean;
  summary: Summary;
}

export interface OldScan extends ScanHead {
  links: Link[];
  devices: { ieee: string; name: string; type: DeviceType; links: number; best: number | null; answered: boolean | null }[];
}

export interface Failure {
  at: string;
  trigger: string;
  error: string;
}

export interface Status {
  running: {
    trigger: string;
    routes: boolean | null;
    started: string;
    late: boolean;
    silent: string[];
    expected: number | null;
  } | null;
  blocked: string | null;
  bridge_online: boolean | null;
  failure: Failure | null;
  next_run: string | null;
  offline: number;
  network: Network;
}

export interface Network {
  /** null while there is nothing to judge. */
  problem: boolean | null;
  cause: "quiet" | "zigbee2mqtt" | "broker" | null;
  since: number | null;
  /** So many seconds without any message count as down. */
  limit: number;
}

/** Times here are seconds since 1970. */
export interface Slot {
  start: number;
  end: number;
  down: number;
  watched: number;
}

export interface HealthData {
  now: number;
  watched: number;
  network: Network;
  strips: Record<"day" | "week" | "month" | "quarter", Slot[]>;
  outages: { start: number; end: number | null; cause: string }[];
  /** Zigbee2MQTT's own count, or what came over MQTT. */
  source: "messages" | "heard";
  talk: { ieee: string; messages: number }[];
  commands: { ieee: string; commands: number; failed: number; answered: number; slow: number; answer_ms: number | null }[];
  hours: { at: number; messages: number | null; commands: number; failed: number; answered: number; answer_ms: number }[];
  drops: { ieee: string; last: number; days: number[] }[];
}

export interface MarkSide {
  watched: number;
  down: number;
  per_hour: number | null;
  failed: number | null;
  answer_ms: number | null;
  slow: number | null;
  drops: number | null;
  scans: number;
  weak_devices: number | null;
  silent_routers: number | null;
}

export interface Mark {
  id: number;
  at: number;
  text: string;
  from: number;
  until: number;
  enough: number;
  before: MarkSide;
  after: MarkSide;
}

export interface Overview {
  settings: Settings;
  base_topic: string;
  floors: Floor[];
  shapes: Shape[];
  devices: Device[];
  areas: { id: string; name: string }[];
  scan: ScanHead | null;
  links?: Link[];
  unknown: Unknown[];
  status: Status;
}

export interface History {
  scans: ScanHead[];
  failures: Failure[];
  days: string[];
  storage: {
    scans: number;
    scan_bytes: number;
    days: number;
    database_bytes: number;
    image_bytes: number;
    can_undo_import: boolean;
  };
}

export interface TrendDay {
  day: string;
  value: number | null;
  low: number | null;
}

interface Row {
  ieee: string;
  name: string;
  type: DeviceType;
}
export interface Comparison {
  added: Row[];
  removed: Row[];
  went_silent: Row[];
  answers_again: Row[];
  worse: (Row & { before: number; after: number })[];
  better: (Row & { before: number; after: number })[];
  links_worse: { a: string; b: string; before: number; after: number }[];
  links_better: { a: string; b: string; before: number; after: number }[];
  links_lost: { a: string; b: string; lqi: number }[];
  links_gained: { a: string; b: string; lqi: number }[];
  totals: { before: { devices: number; links: number }; after: { devices: number; links: number } };
  min_change: number;
  names: Record<string, string>;
}
