# Zigbee Map for Home Assistant

Your Zigbee2MQTT network on your own floor plan. Upload a picture of each floor, draw one line of a known length to set the scale, and drag your devices to where they are. Every link is drawn with its signal strength. Scans run by hand or on a schedule, and the history shows what became weaker, went silent or disappeared.

No cloud, no account, nothing leaves your network.

<p align="center">
  <img src="docs/images/map-dark.png" alt="The map: a floor plan with devices, coloured links between them, and a list of devices worth a look" width="100%">
</p>

This is an independent community project, not affiliated with Zigbee2MQTT.

**Status:** v0.1.0, a first version. It was tested with a made-up home and with one scan of a real network, where every reading was the same as in Zigbee2MQTT's own answer. The schedule and restoring a backup were not tried in a real home yet. Please [report](https://github.com/The-HBA/ha-zigbee-map/issues) anything that looks wrong.

## What it does

| Area | What you get |
|---|---|
| **Map** | Devices on the plan, each with an icon of what it is, links coloured and dashed by signal, filters by room, type and quality, both directions of a link, distance in metres, the likely next router of a battery device |
| **Edit plan** | Upload, scale by a line, drag or tap to place, replace a plan without losing positions, draw your Home Assistant areas with a rectangle or a pen. All devices by area, with an icon you can change. A new device goes into its room by itself, unless you switch that off |
| **History** | Charts over time, comparison of any two scans, the signal of one device per day, every kept scan on the map |
| **Settings** | Scan every few hours, daily or weekly; how many scans to keep; limits for good and weak; who may look; export and import |

<p align="center">
  <img src="docs/images/scale.png" alt="Setting the scale: a line along the outer wall and a field for its real length" width="100%">
</p>
<p align="center">
  <img src="docs/images/rooms.png" alt="Drawing a room with the pen: corners, a curve, and the rooms drawn before" width="100%">
</p>
<p align="center">
  <img src="docs/images/phone-map.png" alt="The map on a phone with one device chosen" width="30%">
  <img src="docs/images/phone-edit.png" alt="The devices by area on a phone, one of them open with its room and its icon" width="30%">
  <img src="docs/images/phone-settings.png" alt="Scan schedule and storage settings on a phone" width="30%">
</p>
<p align="center">
  <img src="docs/images/history-dark.png" alt="History: devices with a weak link, silent routers, links and devices over time" width="100%">
</p>

## What it does not do

- It never changes your Zigbee network. The only message it sends to Zigbee2MQTT is the request for the network map. It does not rename, remove, configure or pair anything, and it does not change your areas in Home Assistant.
- The links are what each router hears from its neighbours. They are not the path your messages take. Zigbee2MQTT can report routes too: switch on **Include routes** for one scan.
- Battery devices are not asked, because they sleep. Only the routers that hear them report them. When two routers list the same battery device, it uses one of them and the other is an old entry. The map shows both, because a scan cannot tell which.
- The likely next router is an estimate from the last scans and the distances on your plan. The device decides by itself.
- It reads Zigbee2MQTT only. ZHA is not supported.

## Requirements

- Home Assistant 2026.8 or newer
- Zigbee2MQTT 2.x, connected to the MQTT integration of Home Assistant

## Install

1. In HACS (the Home Assistant Marketplace), open **Custom repositories** and add `https://github.com/The-HBA/ha-zigbee-map` with the type **Integration**.
2. Download **Zigbee Map** and restart Home Assistant.
3. Open **Settings > Devices & services > Add integration** and choose **Zigbee Map**. Change the topic only if yours is not `zigbee2mqtt`.
4. Open **Zigbee Map** in the sidebar.

By hand: copy `custom_components/zigbee_map` into the `custom_components` folder of your configuration and restart.

## First steps

1. **Edit plan > Add a floor**, then upload its picture (PNG, JPEG or WebP).
2. Draw a line along a wall you have measured and type its length.
3. Under **Edit plan > Rooms**, draw your rooms. Devices that have an area in Home Assistant then appear in them.
4. Drag each device to its exact place. On a phone: tap the device, then the plan.
5. Press **Scan**. A scan takes a few minutes, and devices can react slowly while it runs. Automatic scans are off until you switch them on.

## Data, backup and privacy

- Everything is kept in `/config/zigbee_map` and is part of every Home Assistant backup. Your floor plan is then in the backup too, so encrypt backups that leave your home.
- Floor plans and scans are served only to users who are logged in. By default only administrators see the page.
- A scan of about 50 devices takes about 4 kB. 30 scans and two years of daily summaries stay under 20 MB.
- Scans are not written to the recorder. Five small sensors are: last scan, scan result, devices with a weak link, silent routers, offline devices.
- **Settings > Backup** saves everything as one file and reads it back. The last import can be undone.

## Update

HACS shows new versions. Download, then restart Home Assistant. Your plans, positions and history stay.

## Remove

1. **Settings > Devices & services > Zigbee Map > Delete**. The page and the sensors go. Your data stays, in case you come back.
2. Remove it in HACS (or delete `custom_components/zigbee_map`) and restart.
3. To delete the data as well, delete the folder `/config/zigbee_map`.

## License

[MIT](LICENSE)
