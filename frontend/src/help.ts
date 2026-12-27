/** The texts behind every "?". Plain words, one idea each. */
export const HELP = {
  links: {
    title: "Neighbour links",
    text: "A scan asks the coordinator and every router which devices they hear, and how well. A line is a pair that can hear each other. It is not the path your messages take: a device may use another one. Main shows the best link of every router and all links of battery devices. All shows everything.",
  },
  lqi: {
    title: "Signal (LQI)",
    text: "Link quality from 0 to 255, higher is better. It jumps by 10 to 20 on its own. Makers measure it differently, so compare a device with its own past rather than with another maker's device.",
  },
  direction: {
    title: "Which direction counts",
    text: "Two devices rarely hear each other equally well. A link is as good as its worse side, so the map shows the weaker direction. Choose Stronger to see the better side.",
  },
  hears: {
    title: "Hears and heard",
    text: "Hears: how well this device receives the other one. Heard: how well the other one receives this device. A battery device is never asked, so only one side is known. A dash means that side gave no number.",
  },
  weakDevices: {
    title: "Devices with a weak link",
    text: "Devices whose best link is weak. A weak link beside a good one does no harm, so those are not counted.",
  },
  silent: {
    title: "Routers that did not answer",
    text: "These did not answer the scan: switched off, out of reach, or busy. Their own list of neighbours is missing, so links between them and battery devices can be missing too.",
  },
  nodata: {
    title: "No data",
    text: "No router listed this device. That is not a bad signal: a sleeping battery device can drop out of a router's list and still work. Look at when it was last seen.",
  },
  scale: {
    title: "Scale",
    text: "Draw a line on the plan along something you know the length of, such as a wall, and type the length. The longer the line, the better the scale. Devices stay on their spot of the plan.",
  },
  lineup: {
    title: "Line up a new picture",
    text: "Devices are stored in metres, so a new picture never moves them. If the new picture has another cut or size, choose two placed devices that are far apart and tap where each belongs on the new picture. The picture then moves under the devices.",
  },
  drawRooms: {
    title: "Rooms on the plan",
    text: "Draw where each Home Assistant area lies. Rectangle: drag from one corner to the opposite one. Pen: tap corner after corner, or hold and drag for a curve, then tap the first corner again. Corners snap to the walls of the picture; hold Alt to place one freely.",
  },
  autoPlace: {
    title: "Devices into their room",
    text: "A device that is not on the plan and has a room is put into that drawn room by itself. The room is its area in Home Assistant, or the one chosen on this page. Its exact spot is a guess, so move it to where it really is. A device you placed or took off the plan is left alone.",
  },
  claims: {
    title: "More than one router",
    text: "A battery device uses one router at a time. When it moves to another one, the old router can keep it in its list for a while. So one of these is real and the others are old entries; a scan cannot tell which. The thinner lines are the weaker ones.",
  },
  next: {
    title: "Likely next router",
    text: "An estimate. The device chooses by itself at that moment and nobody can ask it before. Best first: routers that list it already, routers that had it in an earlier scan, then routers that are near enough on the plan, judged by how the signal falls with distance in your home. Routers that are offline are left out.",
  },
  rooms: {
    title: "Rooms",
    text: "A device's room is its area in Home Assistant; change it there. For a device without an area you can choose a room here, under Devices. That only groups devices on this page and changes nothing in Home Assistant or Zigbee2MQTT.",
  },
  icons: {
    title: "Icons",
    text: "The icon comes from what Zigbee2MQTT says the device can do, the same list its entities in Home Assistant come from. Choose another one if it does not fit, for example what is behind a smart plug. That changes only this page.",
  },
  schedule: {
    title: "Automatic scans",
    text: "A scan takes some minutes and keeps the Zigbee network busy: devices can react slowly while it runs. Once a day at night is plenty for most homes. Off is the default.",
  },
  keep: {
    title: "Scans to keep",
    text: "A full scan can be shown on the map again and compared with any other. When there are more than this number, the oldest are deleted.",
  },
  summary: {
    title: "Daily summaries",
    text: "One small line per device and link per day. They draw the long-term charts and stay after the full scans are deleted.",
  },
  routes: {
    title: "Include routes",
    text: "Also asks every router which way it sends messages now. Routes change often, so this is only a snapshot, and the scan takes about twice as long.",
  },
  timeout: {
    title: "Longest wait",
    text: "Without an answer after this time the scan counts as failed and the last good scan stays. A large home with silent routers needs more time.",
  },
  limits: {
    title: "Weak and good",
    text: "Below the first number a link is weak. From the second number it is good. Between them it is fair. This only changes colours and counts, past scans included on the map.",
  },
  access: {
    title: "Who can look",
    text: "Off: only administrators see this page. On: every user of this Home Assistant can look, but only administrators can scan, edit and change settings.",
  },
  z2m: {
    title: "Zigbee2MQTT address",
    text: "The address of Zigbee2MQTT's own page, for the link in a device's card. For the Home Assistant app, open Zigbee2MQTT in the sidebar and copy the part of the address that starts with a slash.",
  },
  export: {
    title: "Export",
    text: "One file with everything: floor plans, positions, rooms, scans, summaries and settings. It shows your home's floor plan, so keep it private.",
  },
  import: {
    title: "Import",
    text: "Replaces everything here with an export. What is here now is kept, so the import can be undone once. The schedule and who can look stay as they are.",
  },
  dark: {
    title: "Dark plan",
    text: "Turns a white plan dark while Home Assistant is dark. Switch it off if your plan is a photo or already dark. Kept for this device only.",
  },
} as const;
export type HelpId = keyof typeof HELP;
