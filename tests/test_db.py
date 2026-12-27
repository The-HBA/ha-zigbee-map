"""Storage: retention, history, floors and the import check."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
import sqlite3
import zlib

import pytest

from custom_components.zigbee_map.db import MAX_SCAN_BYTES, Database, NotFound, check_file
from custom_components.zigbee_map.protocol import parse_networkmap

from .answers import FAR, HUB, LAMP, LINKS, NODES, PLUG, SENSOR, answer, link

START = datetime(2030, 1, 1, 1, tzinfo=UTC)


@pytest.fixture
def db(tmp_path: Path) -> Iterator[Database]:
    db = Database(tmp_path / "data" / "map.db")
    db.open()
    yield db
    db.close()


def add(db: Database, day: int, lqi: int = 100, hour: int = 0) -> int:
    at = START + timedelta(days=day, hours=hour)
    scan = parse_networkmap(answer({}, NODES, [link(HUB, PLUG, lqi), *LINKS[2:]])["data"]["value"])
    return db.add_scan(
        scan, at=at, day=at.date().isoformat(), duration=60, trigger="manual", routes=False, weak=50
    )


def test_only_the_wanted_scans_stay_and_the_days_stay_longer(db: Database) -> None:
    for day in range(10):
        add(db, day)
    db.trim(3, 5, "2030-01-10")
    assert [scan["day"] for scan in db.scan_list()] == ["2030-01-10", "2030-01-09", "2030-01-08"]
    assert db.days() == [f"2030-01-{day:02}" for day in range(10, 4, -1)]
    db.trim(0, 0, "2031-01-01")  # keep all
    assert len(db.scan_list()) == 3
    assert len(db.days()) == 6


def test_a_day_with_two_scans_is_averaged(db: Database) -> None:
    add(db, 0, 100)
    add(db, 0, 60, hour=5)
    add(db, 1, 200)
    assert [(row["value"], row["low"]) for row in db.link_trend(PLUG, HUB)] == [(80, 60), (200, 200)]
    assert [row["value"] for row in db.device_trend(LAMP)] == [200, 200]
    assert db.device_trend(FAR)[0]["value"] is None  # no data, not zero
    before = db.side("day:2030-01-01")
    assert before["links"][HUB, PLUG] == 80
    assert before["devices"][SENSOR]["best"] == 200
    assert db.side(f"scan:{db.scan_list()[0]['id']}")["links"][HUB, PLUG] == 200
    for missing in ("day:2020-01-01", "scan:999", "scan:x", "nonsense"):
        with pytest.raises(NotFound):
            db.side(missing)


def test_the_scan_comes_back_as_it_was(db: Database) -> None:
    scan_id = add(db, 0)
    stored = db.scan(scan_id)
    assert stored["scan"]["nodes"][LAMP]["name"] == "lamp_hall"
    assert stored == db.latest_scan()
    assert db.last_duration(False) == 60
    assert db.last_duration(True) is None


def test_floor_scale_and_new_picture(db: Database) -> None:
    floor = db.add_floor("Ground")
    with pytest.raises(ValueError):
        db.scale_floor(floor, ((0, 0), (100, 0)), 5)
    assert db.set_image(floor, "one.png", 1200, 600) == (None, True)
    db.set_position(PLUG, floor, (600, 300))  # the middle, at 1 cm per pixel
    db.scale_floor(floor, ((0, 0), (600, 0)), 12)
    assert db.positions()[PLUG] == {"floor": floor, "x": 12.0, "y": 6.0, "auto": False}  # still the middle
    # A new picture never moves a device.
    assert db.set_image(floor, "two.png", 2400, 1200) == ("one.png", True)
    assert db.set_image(floor, "three.png", 1000, 1000) == ("two.png", False)
    db.align_floor(floor, ((0, 0), (1000, 0)), ((0, 0), (24, 0)))
    assert db.positions()[PLUG]["x"] == 12.0
    assert db.floor(floor)["scaled"] is True
    assert db.delete_floor(floor) == "three.png"
    assert db.positions() == {}
    with pytest.raises(NotFound):
        db.set_position(PLUG, floor, (1, 1))


def test_reopening_and_copying(db: Database, tmp_path: Path) -> None:
    add(db, 0)
    db.set_meta("last_attempt", "x")
    db.close()
    db.open()
    assert db.get_meta("last_attempt") == "x"
    db.copy_to(tmp_path / "copy.db")
    check_file(tmp_path / "copy.db")
    assert not list(db.path.parent.glob("*-wal"))


def test_a_foreign_file_is_refused(tmp_path: Path) -> None:
    text = tmp_path / "text.db"
    text.write_text("hello " * 100)
    other = tmp_path / "other.db"
    with sqlite3.connect(other) as con:
        con.execute("CREATE TABLE x (y)")
    con.close()
    for path in (text, other, tmp_path / "missing.db"):
        with pytest.raises(ValueError):
            check_file(path)


def test_a_file_with_a_trigger_is_refused(db: Database, tmp_path: Path) -> None:
    copy = tmp_path / "copy.db"
    db.copy_to(copy)
    con = sqlite3.connect(copy)
    con.execute("CREATE TRIGGER t AFTER INSERT ON scans BEGIN DELETE FROM floors; END")
    con.commit()
    con.close()
    with pytest.raises(ValueError):
        check_file(copy)


@pytest.mark.parametrize(
    "change",
    [
        "ALTER TABLE floors ADD COLUMN extra TEXT",
        "ALTER TABLE day_devices RENAME COLUMN links TO other",
        "UPDATE scans SET payload = x'00'",
        "UPDATE scans SET payload = (SELECT p FROM bomb.b)",
    ],
)
def test_a_file_with_other_contents_is_refused(db: Database, tmp_path: Path, change: str) -> None:
    add(db, 1)
    copy = tmp_path / "copy.db"
    db.copy_to(copy)
    check_file(copy)
    con = sqlite3.connect(copy)
    con.execute("ATTACH ':memory:' AS bomb")
    con.execute("CREATE TABLE bomb.b (p BLOB)")
    con.execute("INSERT INTO bomb.b VALUES (?)", (zlib.compress(b" " * (MAX_SCAN_BYTES + 10)),))
    con.execute(change)
    con.commit()
    con.close()
    with pytest.raises(ValueError):
        check_file(copy)
