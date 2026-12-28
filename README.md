# Zigbee Map for Home Assistant

Your Zigbee2MQTT network on your own floor plan. Upload a picture of each floor, draw one line of a known length to set the scale, and drag your devices to where they are. Every link is drawn with its signal strength. Scans run by hand or on a schedule, the history shows what became weaker, went silent or disappeared, and the Health page tells you what to fix first.

No cloud, no account, nothing leaves your network.

<p align="center">
  <img src="docs/images/map-dark.png" alt="The map: a floor plan with devices, coloured links between them, and a list of devices worth a look" width="100%">
</p>

This is an independent community project, not affiliated with Zigbee2MQTT.

**Status:** v0.1.0, the first release. The map and the scans run in a real home. The Health page, the signal areas and restoring a backup were tested with a made-up home only. Please [report](https://github.com/The-HBA/ha-zigbee-map/issues) anything that looks wrong.

## What it does

| Area | What you get |
|---|---|
| **Map** | Devices on the plan, each with an icon of what it is, links coloured and dashed by signal, filters by room, type and quality, both directions of a link, distance in metres, the likely next router of a battery device. Switch from **Links** to **Signal** to see good and weak areas and where a new router would help |
| **Health** | Is the network up, and was it up in the last 90 days. What to do, the most important first. Commands that failed or were slow, the most talkative devices, devices that drop out, what happens if a router goes away, unknown routers, and a comparison before and after a change |
| **History** | Charts over time, comparison of any two scans, the signal of one device per day, every kept scan on the map |
| **Edit plan** | Upload, scale by a line, drag or tap to place, replace a plan without losing positions, draw your Home Assistant areas with a rectangle or a pen. All devices by area, with an icon you can change. A new device goes into its room by itself, unless you switch that off |
| **Settings** | Scan every few hours, daily or weekly; how many scans to keep; limits for good and weak; when the network counts as down; who may look; export and import |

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

## Health

<p align="center">
  <img src="docs/images/health-dark.png" alt="Health: the network is up, a bar for each part of the last days, and a list of what to do" width="100%">
</p>

| Part | What it answers |
|---|---|
| **Overview** | Is the network up? When was it down, for how long and why? What should I do first? How many commands failed, and how long did devices take to answer? |
| **Devices** | Which devices send the most messages? Which ones drop out, and on which days? |
| **Routers** | Which devices would lose their only good link if this router goes away? Mark a lamp that people switch off at the wall, and it is no longer counted on. |
| **Before and after** | Set a mark when you change something, such as a new router or another channel. The page compares up to 7 days on both sides. |

Counting starts when this version is installed. The first useful numbers come after a day or two.

### Signal areas

<p align="center">
  <img src="docs/images/signal-dark.png" alt="Signal areas: good areas in green, a weak corner in orange and red, and a numbered place for a new router" width="100%">
</p>

The colours are an estimate, not a measurement. The page learns from your own links how much signal is lost per metre and per wall, and fills the space between the devices with it. It needs a scale and placed devices. Walls are found in the picture of the floor, so a clean drawing with solid walls works best. The page says how sure it is.

### Unknown devices

Routers sometimes hear a device that Zigbee2MQTT does not know. Often it is an old switch or plug that was removed but still has power. The map marks with a "?" where it probably is, with the maker of its radio and the devices that hear it.

### An alarm when the network goes quiet

`binary_sensor.zigbee_map_network_down` turns on when no device was heard for too long, when Zigbee2MQTT is offline, or when the MQTT broker is gone. How long is too long comes from your own network: three times its longest normal silence, at least 10 minutes. It is 60 minutes until two days are known. You can set your own time under **Settings > Network alarm**.

This automation sends one message when the network goes down and one when it is back. Change the name of the phone.

```yaml
alias: Zigbee network down
triggers:
  - trigger: state
    entity_id: binary_sensor.zigbee_map_network_down
    from: "off"
    to: "on"
    id: down
  - trigger: state
    entity_id: binary_sensor.zigbee_map_network_down
    from: "on"
    to: "off"
    id: up
actions:
  - action: notify.mobile_app_your_phone
    data:
      title: "{{ 'Zigbee is down' if trigger.id == 'down' else 'Zigbee is back' }}"
      message: >-
        {% set why = {'quiet': 'No device was heard.', 'zigbee2mqtt': 'Zigbee2MQTT is offline.', 'broker': 'The MQTT broker is gone.'} %}
        {{ why.get(trigger.to_state.attributes.cause, '') if trigger.id == 'down' else 'Devices are heard again.' }}
```

## What it does not do

- It never changes your Zigbee network. The only message it sends to Zigbee2MQTT is the request for the network map. It does not rename, remove, configure or pair anything, and it does not change your areas in Home Assistant.
- The links are what each router hears from its neighbours. They are not the path your messages take. Zigbee2MQTT can report routes too: switch on **Include routes** for one scan.
- Battery devices are not asked, because they sleep. Only the routers that hear them report them. When two routers list the same battery device, it uses one of them and the other is an old entry. The map shows both, because a scan cannot tell which.
- The likely next router is an estimate from the last scans and the distances on your plan. The device decides by itself.
- Health reads the messages Zigbee2MQTT sends anyway. It counts them and does not keep what they say.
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
- A scan of about 50 devices takes about 4 kB. 30 scans and two years of daily summaries stay under 20 MB. The numbers for Health are kept per hour: 60 days for each device, two years for the whole network.
- Scans are not written to the recorder. Six small entities are: last scan, scan result, devices with a weak link, silent routers, offline devices, network down.
- **Settings > Backup** saves everything as one file and reads it back. The last import can be undone.

## Update

HACS shows new versions. Download, then restart Home Assistant. Your plans, positions and history stay. An older version cannot read the data of a newer one, so make a backup first if you may want to go back.

## Remove

1. **Settings > Devices & services > Zigbee Map > Delete**. The page and the entities go. Your data stays, in case you come back.
2. Remove it in HACS (or delete `custom_components/zigbee_map`) and restart.
3. To delete the data as well, delete the folder `/config/zigbee_map`.

## License

[MIT](LICENSE)
