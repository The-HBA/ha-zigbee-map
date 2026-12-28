"""The integration's own database: scans, daily summaries, floors and positions.

One SQLite file outside Home Assistant's recorder. Every method blocks, so callers use the
executor; the lock lets an export wait for a quiet moment.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
import json
from math import isfinite
from pathlib import Path
import sqlite3
import threading
from typing import Any
import uuid
import zlib

from . import geometry, protocol, shapes
from .const import MAX_FLOORS, UNSCALED_WIDTH_M
from .kinds import KINDS

SCHEMA_VERSION = 2
MAX_FAILURES = 100
MAX_SHAPES = 500
MAX_MARKS = 200
MAX_EVENTS = 50_000
#: The numbers of every device and hour, and the times the network was up or down.
KEEP_HOURS_DAYS, KEEP_HEALTH_DAYS = 60, 730
#: A scan of 300 devices takes well under 2 MB unpacked.
MAX_SCAN_BYTES = 32 * 1024 * 1024

SCHEMA = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE scans (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, day TEXT NOT NULL, duration REAL,
  trigger TEXT NOT NULL, routes INTEGER NOT NULL, summary TEXT NOT NULL, payload BLOB NOT NULL
);
CREATE INDEX scans_at ON scans (at);
CREATE TABLE failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, trigger TEXT NOT NULL, error TEXT NOT NULL
);
CREATE TABLE day_devices (
  day TEXT NOT NULL, ieee INTEGER NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, n INTEGER NOT NULL,
  links INTEGER NOT NULL, best_n INTEGER NOT NULL, best_sum INTEGER NOT NULL, best_low INTEGER,
  answered INTEGER, PRIMARY KEY (day, ieee)
) WITHOUT ROWID;
CREATE TABLE day_links (
  day TEXT NOT NULL, a INTEGER NOT NULL, b INTEGER NOT NULL, n INTEGER NOT NULL, lqi_sum INTEGER NOT NULL,
  low INTEGER NOT NULL, PRIMARY KEY (day, a, b)
) WITHOUT ROWID;
CREATE TABLE floors (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL, image TEXT, width INTEGER, height INTEGER,
  scaled INTEGER NOT NULL DEFAULT 0, scale REAL NOT NULL DEFAULT 1, angle REAL NOT NULL DEFAULT 0,
  tx REAL NOT NULL DEFAULT 0, ty REAL NOT NULL DEFAULT 0, line TEXT
);
CREATE TABLE positions (
  ieee TEXT PRIMARY KEY, floor TEXT NOT NULL REFERENCES floors (id) ON DELETE CASCADE, x REAL NOT NULL, y REAL NOT NULL,
  auto INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE TABLE off_plan (ieee TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE shapes (
  id TEXT PRIMARY KEY, floor TEXT NOT NULL REFERENCES floors (id) ON DELETE CASCADE, area TEXT NOT NULL, path TEXT NOT NULL
);
CREATE TABLE rooms (ieee TEXT PRIMARY KEY, area TEXT NOT NULL) WITHOUT ROWID;
"""
#: Version 2: the health of the network. Times are seconds since 1970, hours are hours since 1970.
SCHEMA_2 = """
CREATE TABLE device_hours (
  hour INTEGER NOT NULL, ieee INTEGER NOT NULL, messages INTEGER NOT NULL, heard INTEGER NOT NULL, commands INTEGER NOT NULL,
  failed INTEGER NOT NULL, answered INTEGER NOT NULL, answer_ms INTEGER NOT NULL, slow INTEGER NOT NULL, PRIMARY KEY (hour, ieee)
) WITHOUT ROWID;
CREATE TABLE network_hours (hour INTEGER PRIMARY KEY, watched INTEGER NOT NULL, heard INTEGER NOT NULL);
CREATE TABLE outages (start INTEGER PRIMARY KEY, end INTEGER, cause TEXT NOT NULL);
CREATE TABLE events (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, ieee INTEGER NOT NULL, kind TEXT NOT NULL);
CREATE TABLE marks (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, text TEXT NOT NULL);
"""
TABLES_1 = {"meta", "scans", "failures", "day_devices", "day_links", "floors", "positions", "off_plan", "shapes", "rooms"}
TABLES_2 = {"device_hours", "network_hours", "outages", "events", "marks"}
TABLES = TABLES_1 | TABLES_2


class NotFound(LookupError):
    """The floor, scan or day does not exist (any more)."""


def _number(ieee: str) -> int:
    """An IEEE address as SQLite's signed 64-bit number: a third of the space of the text."""
    value = int(ieee, 16)
    return value - 2**64 if value >= 2**63 else value


def _ieee(number: int) -> str:
    return f"0x{number % 2**64:016x}"


def pack(scan: Mapping[str, Any]) -> bytes:
    return zlib.compress(json.dumps(scan, separators=(",", ":")).encode(), 9)


def unpack(blob: bytes) -> dict[str, Any]:
    reader = zlib.decompressobj()
    data = reader.decompress(blob, MAX_SCAN_BYTES)
    if reader.unconsumed_tail:
        raise ValueError("a scan is too large")
    return json.loads(data)


def _columns(con: sqlite3.Connection, tables: set[str]) -> dict[str, list[tuple[Any, ...]]]:
    return {table: [tuple(row) for row in con.execute(f"PRAGMA table_info({table})")] for table in sorted(tables)}


def _check_scans(con: sqlite3.Connection) -> None:
    for (blob,) in con.execute("SELECT payload FROM scans"):
        scan = unpack(blob)
        if not isinstance(scan.get("nodes"), dict) or not isinstance(scan.get("readings"), list):
            raise ValueError("a scan in the file is damaged")
        protocol.device_rows(scan, protocol.links_of(scan))


def _check_shapes(con: sqlite3.Connection) -> None:
    for (path,) in con.execute("SELECT path FROM shapes"):
        nodes = json.loads(path)
        if not isinstance(nodes, list) or not 2 <= len(nodes) <= shapes.MAX_NODES:
            raise ValueError("a room in the file is damaged")
        for node in nodes:
            for point in (node["p"], node["i"], node["o"]):
                if point is None and node["p"] is not None:
                    continue
                x, y = point
                if not (type(x) in (int, float) and type(y) in (int, float) and isfinite(x) and isfinite(y)):
                    raise ValueError("a room in the file is damaged")


def _check_health(con: sqlite3.Connection) -> None:
    """SQLite takes a text in a column for numbers; the sums over it would fail later."""
    for table in sorted(TABLES_2):
        for _cid, name, kind, *_rest in con.execute(f"PRAGMA table_info({table})").fetchall():
            allowed = "('integer')" if kind == "INTEGER" and (table, name) != ("outages", "end") else "('integer', 'null')" if kind == "INTEGER" else "('text')"
            if con.execute(f'SELECT 1 FROM {table} WHERE typeof("{name}") NOT IN {allowed} LIMIT 1').fetchone():
                raise ValueError("the health history in the file is damaged")


def _expected_columns(tables: set[str]) -> dict[str, list[tuple[Any, ...]]]:
    con = sqlite3.connect(":memory:")
    try:
        con.executescript(SCHEMA + SCHEMA_2)
        return _columns(con, tables)
    finally:
        con.close()


def check_file(path: Path) -> None:
    """Refuse a file that is not this integration's database (an import)."""
    try:
        con = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
        try:
            version = con.execute("PRAGMA user_version").fetchone()[0]
            objects = con.execute(
                "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"
            ).fetchall()
            sound = con.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
            wanted = TABLES if version >= 2 else TABLES_1
            if _columns(con, wanted) == _expected_columns(wanted):
                _check_scans(con)
                _check_shapes(con)
                if version >= 2:
                    _check_health(con)
            else:
                sound = False
        finally:
            con.close()
    except (sqlite3.Error, zlib.error, KeyError, TypeError, AttributeError) as err:
        raise ValueError("the file holds no readable map data") from err
    if version > SCHEMA_VERSION:
        raise ValueError("the file was made by a newer version of Zigbee Map")
    tables = {name for kind, name in objects if kind == "table"}
    others = {(kind, name) for kind, name in objects if kind != "table"} - {("index", "scans_at")}
    if version < 1 or tables != wanted or others or not sound:
        raise ValueError("the file holds no valid map data")


class Database:
    """See the module's description."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.RLock()
        self._con: sqlite3.Connection | None = None

    # ------------------------------------------------------------------ the file

    def open(self) -> None:
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            con = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None)
            con.row_factory = sqlite3.Row
            # No write-ahead file: the one file is always complete for a backup.
            con.execute("PRAGMA journal_mode = DELETE")
            con.execute("PRAGMA foreign_keys = ON")
            version = con.execute("PRAGMA user_version").fetchone()[0]
            if version > SCHEMA_VERSION:
                con.close()
                raise RuntimeError("map.db was made by a newer version of Zigbee Map")
            if version == 0:
                con.executescript(f"BEGIN; {SCHEMA} {SCHEMA_2} PRAGMA user_version = {SCHEMA_VERSION}; COMMIT;")
            elif version == 1:  # only new tables: nothing of the old ones changes
                con.executescript(f"BEGIN; {SCHEMA_2} PRAGMA user_version = {SCHEMA_VERSION}; COMMIT;")
            self._con = con

    def close(self) -> None:
        with self._lock:
            if self._con is not None:
                self._con.close()
                self._con = None

    @property
    def is_open(self) -> bool:
        return self._con is not None

    @property
    def con(self) -> sqlite3.Connection:
        if self._con is None:
            raise RuntimeError("the database is closed")
        return self._con

    @contextmanager
    def _write(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            con = self.con
            con.execute("BEGIN IMMEDIATE")
            try:
                yield con
            except BaseException:
                con.execute("ROLLBACK")
                raise
            con.execute("COMMIT")

    def _all(self, sql: str, *args: Any) -> list[sqlite3.Row]:
        with self._lock:
            return self.con.execute(sql, args).fetchall()

    def _one(self, sql: str, *args: Any) -> sqlite3.Row | None:
        with self._lock:
            return self.con.execute(sql, args).fetchone()

    def copy_to(self, target: Path) -> None:
        """A complete copy, for an export."""
        with self._lock:
            self.con.execute("VACUUM INTO ?", (str(target),))

    def replace_with(self, source: Path, move_images: Callable[[], None]) -> None:
        """Swap in an imported database (already checked with ``check_file``)."""
        with self._lock:
            move_images()  # their names are unique, so the old database still finds its own
            self.close()
            try:
                source.replace(self.path)
            finally:
                self.open()

    # ------------------------------------------------------------------ meta

    def get_meta(self, key: str) -> Any:
        row = self._one("SELECT value FROM meta WHERE key = ?", key)
        return json.loads(row["value"]) if row else None

    def set_meta(self, key: str, value: Any) -> None:
        with self._write() as con:
            con.execute("INSERT OR REPLACE INTO meta VALUES (?, ?)", (key, json.dumps(value)))

    # ------------------------------------------------------------------ scans

    def add_scan(
        self,
        scan: Mapping[str, Any],
        *,
        at: datetime,
        day: str,
        duration: float | None,
        trigger: str,
        routes: bool,
        weak: int,
    ) -> int:
        """Store a good scan and add it to its day's summary. ``day`` is the local date."""
        links = protocol.links_of(scan)
        rows = protocol.device_rows(scan, links)
        with self._write() as con:
            scan_id = con.execute(
                "INSERT INTO scans (at, day, duration, trigger, routes, summary, payload) VALUES (?,?,?,?,?,?,?)",
                (
                    at.isoformat(timespec="seconds"),
                    day,
                    duration,
                    trigger,
                    int(routes),
                    json.dumps(protocol.summary_of(scan, weak)),
                    pack(scan),
                ),
            ).lastrowid
            con.executemany(
                """INSERT INTO day_devices VALUES (?1,?2,?3,?4,1,?5,?6,?7,?8,?9)
                ON CONFLICT (day, ieee) DO UPDATE SET name = ?3, type = ?4, n = n + 1, links = ?5,
                  best_n = best_n + ?6, best_sum = best_sum + ?7,
                  best_low = min(coalesce(best_low, 256), coalesce(?8, best_low, 256)),
                  answered = CASE WHEN ?9 IS NULL THEN NULL ELSE max(coalesce(answered, 0), ?9) END""",
                [
                    (
                        day,
                        _number(ieee),
                        row["name"],
                        row["type"],
                        row["links"],
                        int(row["best"] is not None),
                        row["best"] or 0,
                        row["best"],
                        None if row["answered"] is None else int(row["answered"]),
                    )
                    for ieee, row in rows.items()
                ],
            )
            con.executemany(
                """INSERT INTO day_links VALUES (?1,?2,?3,1,?4,?4)
                ON CONFLICT (day, a, b) DO UPDATE SET n = n + 1, lqi_sum = lqi_sum + ?4, low = min(low, ?4)""",
                [(day, _number(link["a"]), _number(link["b"]), link["weak"]) for link in links],
            )
        assert scan_id is not None
        return scan_id

    def trim(self, keep_scans: int, keep_days: int, today: str) -> None:
        """Forget what the settings no longer keep. The newest scan always stays."""
        with self._write() as con:
            if keep_scans:
                con.execute(
                    "DELETE FROM scans WHERE id NOT IN (SELECT id FROM scans ORDER BY at DESC, id DESC LIMIT ?)",
                    (max(1, keep_scans),),
                )
            if keep_days:
                first = (datetime.fromisoformat(today) - timedelta(days=keep_days)).date().isoformat()
                con.execute("DELETE FROM day_devices WHERE day < ?", (first,))
                con.execute("DELETE FROM day_links WHERE day < ?", (first,))
            con.execute(
                "DELETE FROM failures WHERE id NOT IN (SELECT id FROM failures ORDER BY id DESC LIMIT ?)",
                (MAX_FAILURES,),
            )
            now = int(datetime.fromisoformat(today).replace(tzinfo=UTC).timestamp())
            con.execute("DELETE FROM device_hours WHERE hour < ?", (now // 3600 - KEEP_HOURS_DAYS * 24,))
            old = now - KEEP_HEALTH_DAYS * 86400
            con.execute("DELETE FROM network_hours WHERE hour < ?", (old // 3600,))
            con.execute("DELETE FROM outages WHERE end IS NOT NULL AND end < ?", (old,))
            con.execute("DELETE FROM events WHERE at < ? OR id <= (SELECT max(id) FROM events) - ?", (old, MAX_EVENTS))

    @staticmethod
    def _head(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "at": row["at"],
            "day": row["day"],
            "duration": row["duration"],
            "trigger": row["trigger"],
            "routes": bool(row["routes"]),
            "summary": json.loads(row["summary"]),
        }

    def scan_list(self) -> list[dict[str, Any]]:
        """Every kept scan without its content, newest first."""
        return [
            self._head(row)
            for row in self._all(
                "SELECT id, at, day, duration, trigger, routes, summary FROM scans ORDER BY at DESC, id DESC"
            )
        ]

    def latest_scan(self) -> dict[str, Any] | None:
        row = self._one("SELECT * FROM scans ORDER BY at DESC, id DESC LIMIT 1")
        return self._head(row) | {"scan": unpack(row["payload"])} if row else None

    def scan(self, scan_id: int) -> dict[str, Any]:
        row = self._one("SELECT * FROM scans WHERE id = ?", scan_id)
        if row is None:
            raise NotFound("this scan is no longer kept")
        return self._head(row) | {"scan": unpack(row["payload"])}

    def earlier_routers(self, ieee: str) -> dict[str, tuple[str, int]]:
        """The routers that had a device in the kept scans: when last, and how well."""
        found: dict[str, tuple[str, int]] = {}
        for row in self._all("SELECT at, payload FROM scans ORDER BY at DESC, id DESC LIMIT 60"):
            for reading in unpack(row["payload"])["readings"]:
                if reading["of"] == ieee:
                    found.setdefault(reading["by"], (row["at"], reading["lqi"]))
        return found

    def last_duration(self, routes: bool) -> float | None:
        row = self._one(
            """SELECT duration FROM scans WHERE duration IS NOT NULL AND routes = ?
            ORDER BY at DESC, id DESC LIMIT 1""",
            int(routes),
        )
        return row["duration"] if row else None

    def add_failure(self, at: datetime, trigger: str, error: str) -> None:
        with self._write() as con:
            con.execute(
                "INSERT INTO failures (at, trigger, error) VALUES (?,?,?)",
                (at.isoformat(timespec="seconds"), trigger, error[:500]),
            )

    def failures(self, limit: int = 20) -> list[dict[str, Any]]:
        rows = self._all("SELECT at, trigger, error FROM failures ORDER BY id DESC LIMIT ?", limit)
        return [dict(row) for row in rows]

    # ------------------------------------------------------------------ history

    def days(self) -> list[str]:
        return [row["day"] for row in self._all("SELECT DISTINCT day FROM day_devices ORDER BY day DESC")]

    def side(self, ref: str) -> dict[str, Any]:
        """One side of a comparison: ``scan:<id>`` or ``day:<date>`` (see compare.py)."""
        kind, _, key = ref.partition(":")
        if kind == "scan" and key.isdigit():
            scan = self.scan(int(key))["scan"]
            links = protocol.links_of(scan)
            return {
                "devices": protocol.device_rows(scan, links),
                "links": {(link["a"], link["b"]): link["weak"] for link in links},
            }
        rows = self._all("SELECT * FROM day_devices WHERE day = ?", key) if kind == "day" else []
        if not rows:
            raise NotFound("there is nothing stored for this day")
        return {
            "devices": {
                _ieee(row["ieee"]): {
                    "name": row["name"],
                    "type": row["type"],
                    "links": row["links"],
                    "best": round(row["best_sum"] / row["best_n"]) if row["best_n"] else None,
                    "answered": None if row["answered"] is None else bool(row["answered"]),
                }
                for row in rows
            },
            "links": {
                (_ieee(row["a"]), _ieee(row["b"])): round(row["lqi_sum"] / row["n"])
                for row in self._all("SELECT * FROM day_links WHERE day = ?", key)
            },
        }

    def device_trend(self, ieee: str) -> list[dict[str, Any]]:
        """A device's best link per day: the day's average and its lowest scan."""
        return [
            {
                "day": row["day"],
                "value": round(row["best_sum"] / row["best_n"]) if row["best_n"] else None,
                "low": row["best_low"] if row["best_n"] else None,
                "links": row["links"],
                "answered": None if row["answered"] is None else bool(row["answered"]),
            }
            for row in self._all("SELECT * FROM day_devices WHERE ieee = ? ORDER BY day", _number(ieee))
        ]

    def link_trend(self, a: str, b: str) -> list[dict[str, Any]]:
        """A link's weaker reading per day. Days on which the network was scanned without it are gaps."""
        a, b = sorted((a, b))
        rows = {
            row["day"]: row
            for row in self._all("SELECT * FROM day_links WHERE a = ? AND b = ?", _number(a), _number(b))
        }
        first = min(rows, default=None)
        return [
            {
                "day": day,
                "value": round(rows[day]["lqi_sum"] / rows[day]["n"]) if day in rows else None,
                "low": rows[day]["low"] if day in rows else None,
            }
            for day in reversed(self.days())
            if first is not None and day >= first
        ]

    def storage(self) -> dict[str, Any]:
        """How much room the history takes."""
        with self._lock:
            scans = self._one("SELECT count(*) AS n, coalesce(sum(length(payload)), 0) AS size FROM scans")
            days = self._one("SELECT count(DISTINCT day) AS n FROM day_devices")
            assert scans is not None and days is not None
            size = self.path.stat().st_size
            return {
                "scans": scans["n"],
                "scan_bytes": scans["size"],
                "days": days["n"],
                "database_bytes": size,
            }

    # ------------------------------------------------------------------ health

    def add_health(
        self,
        devices: Iterable[tuple[int, str, list[int]]],
        hours: Iterable[tuple[int, int, int]],
        events: Iterable[tuple[int, str, str]],
        outages: Iterable[tuple[int, int | None, str]],
    ) -> None:
        """Add what was counted since the last time (see health.py)."""
        with self._write() as con:
            con.executemany(
                """INSERT INTO device_hours VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT (hour, ieee) DO UPDATE SET
                messages = messages + excluded.messages, heard = heard + excluded.heard, commands = commands + excluded.commands,
                failed = failed + excluded.failed, answered = answered + excluded.answered,
                answer_ms = answer_ms + excluded.answer_ms, slow = slow + excluded.slow""",
                [(hour, _number(ieee), *counts) for hour, ieee, counts in devices],
            )
            con.executemany(
                """INSERT INTO network_hours VALUES (?,?,?) ON CONFLICT (hour) DO UPDATE SET
                watched = min(3600, watched + excluded.watched), heard = heard + excluded.heard""",
                list(hours),
            )
            con.executemany("INSERT INTO events (at, ieee, kind) VALUES (?,?,?)", [(at, _number(ieee), kind) for at, ieee, kind in events])
            con.executemany("INSERT OR REPLACE INTO outages VALUES (?,?,?)", list(outages))

    def open_outage(self) -> dict[str, Any] | None:
        row = self._one("SELECT start, cause FROM outages WHERE end IS NULL ORDER BY start DESC LIMIT 1")
        return dict(row) if row else None

    def close_outages(self) -> None:
        """End those that nobody saw the end of: they came with an import."""
        with self._write() as con:
            con.execute("UPDATE outages SET end = start WHERE end IS NULL")

    def outages(self, since: int) -> list[dict[str, Any]]:
        """Newest first, the one that is still going on included."""
        return [dict(row) for row in self._all("SELECT * FROM outages WHERE end IS NULL OR end >= ? ORDER BY start DESC", since)]

    def network_hours(self, since_hour: int) -> list[dict[str, Any]]:
        return [dict(row) for row in self._all("SELECT * FROM network_hours WHERE hour >= ? ORDER BY hour", since_hour)]

    def device_hours(self, since_hour: int, until_hour: int | None = None) -> list[dict[str, Any]]:
        """The sums of each device, from an hour up to and without another."""
        sums = ", ".join(f"sum({key}) AS {key}" for key in ("messages", "heard", "commands", "failed", "answered", "answer_ms", "slow"))
        rows = self._all(
            f"SELECT ieee, {sums} FROM device_hours WHERE hour >= ? AND hour < ? GROUP BY ieee", since_hour, until_hour or 2**40
        )
        return [dict(row) | {"ieee": _ieee(row["ieee"])} for row in rows]

    def summaries(self, since: int, until: int) -> list[dict[str, Any]]:
        """The numbers of the scans made in a span of time."""
        first, last = (datetime.fromtimestamp(at, UTC).isoformat(timespec="seconds") for at in (since, until))
        return [json.loads(row["summary"]) for row in self._all("SELECT summary FROM scans WHERE at >= ? AND at < ?", first, last)]

    def hour_totals(self, since_hour: int) -> list[dict[str, Any]]:
        """The sums of all devices, hour by hour."""
        sums = ", ".join(f"sum({key}) AS {key}" for key in ("messages", "heard", "commands", "failed", "answered", "answer_ms", "slow"))
        return [dict(row) for row in self._all(f"SELECT hour, {sums} FROM device_hours WHERE hour >= ? GROUP BY hour ORDER BY hour", since_hour)]

    def events(self, since: int) -> list[dict[str, Any]]:
        return [
            {"at": row["at"], "ieee": _ieee(row["ieee"]), "kind": row["kind"]}
            for row in self._all("SELECT at, ieee, kind FROM events WHERE at >= ? ORDER BY at, id", since)
        ]

    def marks(self) -> list[dict[str, Any]]:
        return [dict(row) for row in self._all("SELECT * FROM marks ORDER BY at DESC, id DESC")]

    def add_mark(self, at: int, text: str) -> int:
        with self._write() as con:
            if con.execute("SELECT count(*) FROM marks").fetchone()[0] >= MAX_MARKS:
                raise ValueError(f"there can be at most {MAX_MARKS} marks")
            mark = con.execute("INSERT INTO marks (at, text) VALUES (?,?)", (at, text)).lastrowid
        assert mark is not None
        return mark

    def delete_mark(self, mark: int) -> None:
        with self._write() as con:
            con.execute("DELETE FROM marks WHERE id = ?", (mark,))

    def wall_off(self) -> list[str]:
        """Routers the user marked: people switch them off at the wall."""
        stored = self.get_meta("wall_off")
        return [ieee for ieee in stored if protocol.ieee_of(ieee)] if isinstance(stored, list) else []

    def set_wall_off(self, ieee: str, off: bool) -> None:
        with self._lock:
            rest = [other for other in self.wall_off() if other != ieee]
            self.set_meta("wall_off", [*rest, ieee] if off else rest)

    # ------------------------------------------------------------------ floors

    @staticmethod
    def _floor(row: sqlite3.Row) -> dict[str, Any]:
        floor = dict(row)
        floor["scaled"] = bool(floor["scaled"])
        floor["line"] = json.loads(floor["line"]) if floor["line"] else None
        return floor

    @staticmethod
    def _placement(floor: Mapping[str, Any]) -> geometry.Placement:
        return geometry.Placement(floor["scale"], floor["angle"], floor["tx"], floor["ty"])

    @staticmethod
    def _place(con: sqlite3.Connection, floor_id: str, placement: geometry.Placement) -> None:
        con.execute(
            "UPDATE floors SET scale = ?, angle = ?, tx = ?, ty = ? WHERE id = ?",
            (placement.scale, placement.angle, placement.tx, placement.ty, floor_id),
        )

    def floors(self) -> list[dict[str, Any]]:
        return [self._floor(row) for row in self._all("SELECT * FROM floors ORDER BY position, name")]

    def floor(self, floor_id: str) -> dict[str, Any]:
        row = self._one("SELECT * FROM floors WHERE id = ?", floor_id)
        if row is None:
            raise NotFound("this floor does not exist")
        return self._floor(row)

    def add_floor(self, name: str) -> str:
        floor_id = uuid.uuid4().hex
        with self._write() as con:
            count = con.execute("SELECT count(*) FROM floors").fetchone()[0]
            if count >= MAX_FLOORS:
                raise ValueError(f"there can be at most {MAX_FLOORS} floors")
            con.execute(
                "INSERT INTO floors (id, name, position) VALUES (?,?,(SELECT coalesce(max(position), -1) + 1 FROM floors))",
                (floor_id, name),
            )
        return floor_id

    def rename_floor(self, floor_id: str, name: str) -> None:
        self.floor(floor_id)
        with self._write() as con:
            con.execute("UPDATE floors SET name = ? WHERE id = ?", (name, floor_id))

    def order_floors(self, floor_ids: Iterable[str]) -> None:
        with self._write() as con:
            con.executemany(
                "UPDATE floors SET position = ? WHERE id = ?", [(i, fid) for i, fid in enumerate(floor_ids)]
            )

    def delete_floor(self, floor_id: str) -> str | None:
        """Remove a floor and its positions; returns its image file, for the caller to delete."""
        floor = self.floor(floor_id)
        with self._write() as con:
            con.execute("DELETE FROM floors WHERE id = ?", (floor_id,))
        return floor["image"]

    def set_image(self, floor_id: str, image: str, width: int, height: int) -> tuple[str | None, bool]:
        """Give a floor its (new) image; returns the old file and whether it lines up by itself.

        Positions are in metres and do not change. A new image of the same shape takes the old
        one's place; any other is laid over it until ``align_floor``.
        """
        with self._write() as con:
            floor = self.floor(floor_id)
            if floor["image"] is None:
                placement, same = geometry.Placement(UNSCALED_WIDTH_M / width), True
            else:
                placement, same = geometry.fitted(
                    self._placement(floor), (floor["width"], floor["height"]), (width, height)
                )
            con.execute(
                "UPDATE floors SET image = ?, width = ?, height = ?, line = NULL WHERE id = ?",
                (image, width, height, floor_id),
            )
            self._place(con, floor_id, placement)
        return floor["image"], same

    def scale_floor(self, floor_id: str, line: tuple[geometry.Point, geometry.Point], metres: float) -> None:
        """Set the scale from a line on the image; devices stay on their spot of the image."""
        with self._write() as con:
            floor = self.floor(floor_id)
            if floor["image"] is None:
                raise ValueError("this floor has no image yet")
            old = self._placement(floor)
            new = geometry.rescaled(old, line, metres)
            self._place(con, floor_id, new)
            con.execute(
                "UPDATE floors SET scaled = 1, line = ? WHERE id = ?",
                (json.dumps({"from": line[0], "to": line[1], "metres": metres}), floor_id),
            )
            self._move_positions(con, floor_id, lambda point: geometry.moved_with_image(old, new, point))

    def align_floor(
        self,
        floor_id: str,
        pixels: tuple[geometry.Point, geometry.Point],
        plan: tuple[geometry.Point, geometry.Point],
    ) -> None:
        """Lay a new image so that two of its pixels are on two known points; devices do not move."""
        floor = self.floor(floor_id)
        if floor["image"] is None:
            raise ValueError("this floor has no image yet")
        with self._write() as con:
            self._place(con, floor_id, geometry.aligned(pixels, plan))

    @staticmethod
    def _move_positions(
        con: sqlite3.Connection, floor_id: str, move: Callable[[geometry.Point], geometry.Point]
    ) -> None:
        rows = con.execute("SELECT ieee, x, y FROM positions WHERE floor = ?", (floor_id,)).fetchall()
        con.executemany(
            "UPDATE positions SET x = ?, y = ? WHERE ieee = ?",
            [(*move((row["x"], row["y"])), row["ieee"]) for row in rows],
        )
        drawn = con.execute("SELECT id, path FROM shapes WHERE floor = ?", (floor_id,)).fetchall()
        con.executemany(
            "UPDATE shapes SET path = ? WHERE id = ?",
            [(json.dumps(shapes.mapped(json.loads(row["path"]), move)), row["id"]) for row in drawn],
        )

    # ------------------------------------------------------------------ devices

    def positions(self) -> dict[str, dict[str, Any]]:
        return {
            row["ieee"]: {"floor": row["floor"], "x": row["x"], "y": row["y"], "auto": bool(row["auto"])}
            for row in self._all("SELECT * FROM positions")
        }

    def set_position(self, ieee: str, floor_id: str, pixel: geometry.Point) -> None:
        """Put a device on a spot of the image. The page may not know the newest scale yet, so it never sends metres."""
        with self._write() as con:
            x, y = self._placement(self.floor(floor_id)).to_plan(pixel)
            con.execute("INSERT OR REPLACE INTO positions VALUES (?,?,?,?,0)", (ieee, floor_id, x, y))
            con.execute("DELETE FROM off_plan WHERE ieee = ?", (ieee,))

    def auto_place(self, wanted: Mapping[str, str]) -> int:
        """Put devices into their drawn room. ``wanted`` maps devices to areas; returns how many moved.

        Only devices that are on no plan, or that were put there by this. Never one the user placed or
        took off the plan. A device already in its room stays where it is.
        """
        with self._write() as con:
            placed = self.positions()
            off = {row["ieee"] for row in con.execute("SELECT ieee FROM off_plan")}
            order = {floor["id"]: i for i, floor in enumerate(self.floors())}
            drawn: dict[str, list[tuple[str, list[geometry.Point]]]] = {}
            for shape in sorted(self.shapes(), key=lambda shape: order[shape["floor"]]):
                drawn.setdefault(shape["area"], []).append((shape["floor"], shapes.outline(shape["path"])))
            count = 0
            for ieee, area in sorted(wanted.items()):
                now = placed.get(ieee)
                if ieee in off or area not in drawn or (now and not now["auto"]):
                    continue
                if now and any(now["floor"] == floor and shapes.inside(room, (now["x"], now["y"])) for floor, room in drawn[area]):
                    continue
                # The largest shape of the room on the first floor that has one.
                first = drawn[area][0][0]
                room = max((room for floor, room in drawn[area] if floor == first), key=shapes.surface)
                taken = [(at["x"], at["y"]) for key, at in placed.items() if at["floor"] == first and key != ieee]
                if (spot := shapes.free_spot(room, taken)) is None:
                    continue
                con.execute("INSERT OR REPLACE INTO positions VALUES (?,?,?,?,1)", (ieee, first, *spot))
                placed[ieee] = {"floor": first, "x": spot[0], "y": spot[1], "auto": True}
                count += 1
        return count

    def confirm_positions(self, ieees: Iterable[str]) -> None:
        """The user says that devices placed by ``auto_place`` are right."""
        with self._write() as con:
            con.executemany("UPDATE positions SET auto = 0 WHERE ieee = ?", [(ieee,) for ieee in ieees])

    def remove_position(self, ieee: str) -> None:
        with self._write() as con:
            con.execute("DELETE FROM positions WHERE ieee = ?", (ieee,))
            con.execute("INSERT OR IGNORE INTO off_plan VALUES (?)", (ieee,))

    # ------------------------------------------------------------------ rooms

    def shapes(self) -> list[dict[str, Any]]:
        """The drawn rooms, in metres."""
        return [
            {"id": row["id"], "floor": row["floor"], "area": row["area"], "path": json.loads(row["path"])}
            for row in self._all("SELECT * FROM shapes ORDER BY rowid")
        ]

    def set_shape(self, shape_id: str | None, floor_id: str, area: str, pixels: list[shapes.Node]) -> str:
        """Draw a room or change one; the path comes in pixels of the image."""
        with self._write() as con:
            floor = self.floor(floor_id)
            if floor["image"] is None:
                raise ValueError("this floor has no image yet")
            path = shapes.mapped(pixels, self._placement(floor).to_plan)
            if shapes.surface(shapes.outline(path)) < 0.01:
                raise ValueError("the room is too small")
            if shape_id is None:
                if con.execute("SELECT count(*) FROM shapes").fetchone()[0] >= MAX_SHAPES:
                    raise ValueError(f"there can be at most {MAX_SHAPES} rooms")
                shape_id = uuid.uuid4().hex
                con.execute("INSERT INTO shapes VALUES (?,?,?,?)", (shape_id, floor_id, area, json.dumps(path)))
            elif not con.execute(
                "UPDATE shapes SET area = ?, path = ? WHERE id = ? AND floor = ?", (area, json.dumps(path), shape_id, floor_id)
            ).rowcount:
                raise NotFound("this room is not on the plan any more")
        return shape_id

    def delete_shape(self, shape_id: str) -> None:
        with self._write() as con:
            con.execute("DELETE FROM shapes WHERE id = ?", (shape_id,))

    def rooms(self) -> dict[str, str]:
        return {row["ieee"]: row["area"] for row in self._all("SELECT * FROM rooms")}

    def icons(self) -> dict[str, str]:
        """The icons chosen on the page, by device."""
        icons = self.get_meta("icons")
        return {k: v for k, v in icons.items() if isinstance(v, str) and v in KINDS} if isinstance(icons, dict) else {}

    def set_icons(self, icons: Mapping[str, str | None]) -> None:
        with self._lock:
            stored = self.get_meta("icons")  # with icons that only a newer version knows
            merged = {**(stored if isinstance(stored, dict) else {}), **icons}
            self.set_meta("icons", {k: v for k, v in merged.items() if v is not None})

    def set_rooms(self, rooms: Mapping[str, str | None]) -> None:
        with self._write() as con:
            for ieee, area in rooms.items():
                if area is None:
                    con.execute("DELETE FROM rooms WHERE ieee = ?", (ieee,))
                else:
                    con.execute("INSERT OR REPLACE INTO rooms VALUES (?,?)", (ieee, area))
