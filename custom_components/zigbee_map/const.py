"""Constants of Zigbee Map."""

from __future__ import annotations

from typing import Final

DOMAIN: Final = "zigbee_map"
NAME: Final = "Zigbee Map"

CONF_BASE_TOPIC: Final = "base_topic"
DEFAULT_BASE_TOPIC: Final = "zigbee2mqtt"

#: Everything the integration stores is in this folder of the config folder: never in www.
DATA_DIR: Final = "zigbee_map"
DB_FILE: Final = "map.db"
IMAGES_DIR: Final = "images"
BEFORE_IMPORT_FILE: Final = "before-import.zip"

MAX_IMAGE_BYTES: Final = 25 * 1024 * 1024
MAX_IMAGE_PIXELS: Final = 80_000_000
#: Larger pictures are made smaller: phones cannot show them.
MAX_IMAGE_SIDE: Final = 5000
MAX_IMPORT_BYTES: Final = 1024 * 1024 * 1024
MAX_FLOORS: Final = 20

#: A plan without a scale is shown this wide, until the user marks a known distance.
UNSCALED_WIDTH_M: Final = 12.0

#: After a scan that gave no answer in time, Zigbee2MQTT may still be busy with it.
#: Sent after every change, so that an open page also follows a reload of the integration.
SIGNAL_CHANGED: Final = f"{DOMAIN}_changed"
LATE_ANSWER_S: Final = 30 * 60

TRIGGER_MANUAL: Final = "manual"
TRIGGER_SCHEDULE: Final = "schedule"
TRIGGER_EXTERNAL: Final = "external"
