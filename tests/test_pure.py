"""The parts that need no Home Assistant."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from math import pi
from zoneinfo import ZoneInfo

import pytest
import voluptuous as vol

from custom_components.zigbee_map import geometry, protocol, rooms, settings
from custom_components.zigbee_map.compare import compare
from custom_components.zigbee_map.schedule import CATCH_UP, next_run

from .answers import FAR, HUB, LAMP, LINKS, NODES, PLUG, SENSOR, STRANGER, answer, link, node

TZ = ZoneInfo("Europe/Istanbul")


def parsed(nodes=NODES, links=LINKS):
    return protocol.parse_networkmap(answer({}, nodes, links)["data"]["value"])


# ---------------------------------------------------------------------- the answer


def test_both_directions_and_the_weaker_one() -> None:
    links = {(row["a"], row["b"]): row for row in protocol.links_of(parsed())}
    row = links[HUB, PLUG]
    assert (row["ab"], row["ba"], row["weak"]) == (180, 90, 90)
    # The lamp was not heard back by the plug: one side stays unknown, it is not zero.
    row = links[PLUG, LAMP]
    assert (row["ab"], row["ba"], row["weak"]) == (None, 120, 120)
    assert links[SENSOR, LAMP]["child"] == SENSOR


def test_unknown_devices_are_counted_not_drawn() -> None:
    scan = parsed()
    assert scan["strangers"] == [STRANGER]
    assert STRANGER not in scan["nodes"]


def test_summary_tells_weak_from_no_data() -> None:
    nodes = [*NODES[:2], node(LAMP, "lamp_hall", "Router", ["lqi"]), *NODES[3:]]
    links = [link(HUB, PLUG, 180), link(HUB, LAMP, 40)]
    summary = protocol.summary_of(parsed(nodes, links), weak=50)
    assert summary["silent_routers"] == 1
    assert summary["weak_links"] == 1
    assert summary["weak_devices"] == 1  # the lamp
    assert summary["no_data"] == 2  # the two battery devices: nobody reported them


@pytest.mark.parametrize("value", [None, [], {}, {"nodes": []}, {"nodes": [{"ieeeAddr": "x"}]}])
def test_an_answer_without_devices_is_refused(value: object) -> None:
    with pytest.raises(protocol.BadAnswer):
        protocol.parse_networkmap(value)


def test_an_answer_where_nobody_answered_is_refused() -> None:
    nodes = [node(HUB, "Coordinator", "Coordinator", ["lqi"]), node(PLUG, "p", "Router", ["lqi"])]
    with pytest.raises(protocol.BadAnswer):
        parsed(nodes, [])


def test_a_map_without_any_router_is_refused() -> None:
    silent = ["lqi", "routingTable"]
    quiet = [NODES[0], node(PLUG, "plug", "Router", silent), node(LAMP, "lamp", "Router", silent), *NODES[3:]]
    with pytest.raises(protocol.BadAnswer):
        protocol.parse_networkmap(answer({}, quiet, [])["data"]["value"])
    # Two routers may be unplugged while the coordinator still hears the rest; three are not.
    heard = [link(HUB, SENSOR, 90)]
    assert protocol.parse_networkmap(answer({}, quiet, heard)["data"]["value"])["readings"]
    with pytest.raises(protocol.BadAnswer):
        third = node("0x0000000000000077", "third", "Router", silent)
        protocol.parse_networkmap(answer({}, [*quiet, third], heard)["data"]["value"])


def test_odd_values_do_no_harm() -> None:
    odd = [None, {}, {"source": None, "target": None}, link(HUB, HUB, 5), link(HUB, PLUG, 999), {**link(PLUG, HUB, 1), "lqi": "x"}]
    scan = parsed(NODES, odd)
    assert [row["lqi"] for row in scan["readings"]] == [255]


def test_the_careful_reading_wins_when_a_table_lists_a_neighbour_twice() -> None:
    scan = parsed(NODES, [link(HUB, PLUG, 100), link(HUB, PLUG, 60), link(HUB, PLUG, 80)])
    assert [row["lqi"] for row in scan["readings"]] == [60]


# ---------------------------------------------------------------------- metres


def test_a_line_of_known_length_sets_the_scale() -> None:
    old = geometry.Placement(12 / 1000)
    new = geometry.rescaled(old, ((100, 100), (100, 350)), 5)
    assert geometry.distance(new.to_plan((100, 100)), new.to_plan((100, 350))) == pytest.approx(5)
    # A device stays on the same spot of the picture.
    point = old.to_plan((500, 400))
    assert new.to_image(geometry.moved_with_image(old, new, point)) == pytest.approx((500, 400))


@pytest.mark.parametrize(("line", "metres"), [(((1, 1), (2, 1)), 5), (((0, 0), (99, 0)), 0), (((0, 0), (99, 0)), float("nan"))])
def test_a_senseless_scale_is_refused(line: object, metres: float) -> None:
    with pytest.raises(ValueError):
        geometry.rescaled(geometry.Placement(1), line, metres)  # type: ignore[arg-type]


def test_a_turned_new_picture_lines_up_on_two_points() -> None:
    placed = geometry.aligned(((0, 0), (0, 200)), ((3, 4), (8, 4)))
    assert placed.scale == pytest.approx(5 / 200)
    assert placed.angle == pytest.approx(-pi / 2)
    assert placed.to_plan((0, 0)) == pytest.approx((3, 4))
    assert placed.to_plan((0, 200)) == pytest.approx((8, 4))


def test_the_same_drawing_in_another_size_fits_by_itself() -> None:
    old = geometry.Placement(0.01, 0, 1, 2)
    new, same = geometry.fitted(old, (1000, 500), (2000, 1000))
    assert same
    assert new.to_plan((2000, 1000)) == pytest.approx(old.to_plan((1000, 500)))
    assert geometry.fitted(old, (1000, 500), (1000, 900))[1] is False


# ---------------------------------------------------------------------- schedule


def at(text: str) -> datetime:
    return datetime.fromisoformat(text).replace(tzinfo=TZ)


def plan(now: str, last: str | None = None, **changes: object) -> datetime | None:
    return next_run(settings.DEFAULTS | changes, at(now), at(last) if last else None)


def test_schedules() -> None:
    noon = "2030-05-15 12:00"  # a Wednesday
    assert plan(noon) is None
    assert plan(noon, schedule_mode="daily", schedule_time="04:00") == at("2030-05-16 04:00")
    assert plan(noon, schedule_mode="daily", schedule_time="13:30") == at("2030-05-15 13:30")
    assert plan(noon, schedule_mode="weekly", schedule_weekday=2, schedule_time="11:00") == at("2030-05-22 11:00")
    assert plan(noon, schedule_mode="weekly", schedule_weekday=0, schedule_time="04:00") == at("2030-05-20 04:00")
    assert plan(noon, "2030-05-15 10:00", schedule_mode="hours", schedule_hours=6) == at("2030-05-15 16:00")
    # Home Assistant was off when it was due.
    assert plan(noon, "2030-05-14 10:00", schedule_mode="hours", schedule_hours=6) == at(noon) + CATCH_UP


def test_a_missed_night_is_made_up_soon_or_the_next_night() -> None:
    daily = {"schedule_mode": "daily", "schedule_time": "04:00"}
    assert plan("2030-05-15 04:20", "2030-05-14 04:00", **daily) == at("2030-05-15 04:25")
    assert plan("2030-05-15 18:00", "2030-05-14 04:00", **daily) == at("2030-05-16 04:00")
    assert plan("2030-05-15 04:20", "2030-05-15 04:00", **daily) == at("2030-05-16 04:00")
    weekly = daily | {"schedule_mode": "weekly", "schedule_weekday": 0}  # Monday the 13th was missed
    assert plan("2030-05-13 05:00", "2030-05-06 04:00", **weekly) == at("2030-05-13 05:05")
    assert plan("2030-05-15 18:00", "2030-05-06 04:00", **weekly) == at("2030-05-16 04:00")
    assert plan("2030-05-15 18:00", "2030-05-13 04:00", **weekly) == at("2030-05-20 04:00")
    # The schedule was set after this week's time: nothing was missed.
    assert plan("2030-05-15 18:00", "2030-05-15 17:59", **weekly) == at("2030-05-20 04:00")


def test_the_daily_scan_keeps_its_clock_time_when_the_clocks_change() -> None:
    berlin = ZoneInfo("Europe/Berlin")
    now = datetime(2030, 3, 30, 12, tzinfo=berlin)
    due = next_run(settings.DEFAULTS | {"schedule_mode": "daily"}, now, None)
    assert due is not None
    assert (due.hour, due.day) == (4, 31)
    assert due.astimezone(UTC) - now.astimezone(UTC) == timedelta(hours=15)


# ---------------------------------------------------------------------- settings


def test_settings() -> None:
    new = settings.changed({"keep_scans": 7}, {"schedule_mode": "hours", "schedule_hours": 12})
    assert (new["keep_scans"], new["schedule_hours"], new["schedule_mode"]) == (7, 12, "hours")
    for wrong in (
        {"schedule_mode": "often"},
        {"schedule_time": "25:00"},
        {"keep_scans": -1},
        {"keep_scans": True},
        {"lqi_weak": 120},
        {"z2m_url": "javascript:alert(1)"},
        {"z2m_url": "//elsewhere"},
        {"nonsense": 1},
    ):
        with pytest.raises(vol.Invalid):
            settings.changed({}, wrong)
    assert settings.changed({}, {"z2m_url": "/hassio/ingress/z2m"})["z2m_url"] == "/hassio/ingress/z2m"


# ---------------------------------------------------------------------- rooms


def test_the_room_in_a_name() -> None:
    areas = {"a1": "Bathroom", "a2": "Guest Bathroom", "a3": "Hall", "a4": "صالة"}
    assert rooms.room_from_name("lamp_guest-bathroom", areas) == "a2"
    assert rooms.room_from_name("Bathroom fan", areas) == "a1"
    assert rooms.room_from_name("lamp_hallway", areas) is None
    assert rooms.room_from_name("لمبة صالة", areas) == "a4"
    # Home Assistant's area comes first, and a different room in the name is mentioned.
    assert rooms.suggestion("lamp_hall", "a1", areas) == {"area_id": "a1", "source": "home_assistant", "other": "a3"}
    assert rooms.suggestion("lamp_hall", None, areas) == {"area_id": "a3", "source": "name", "other": None}
    assert rooms.suggestion("lamp", None, areas) is None


# ---------------------------------------------------------------------- comparing


def side(nodes, links):
    scan = parsed(nodes, links)
    rows = protocol.links_of(scan)
    return {
        "devices": protocol.device_rows(scan, rows),
        "links": {(row["a"], row["b"]): row["weak"] for row in rows},
    }


def test_two_days_side_by_side() -> None:
    before = side(NODES[:4], [link(HUB, PLUG, 180), link(LAMP, SENSOR, 200), link(HUB, LAMP, 100), link(PLUG, LAMP, 70)])
    after = side(
        [NODES[0], NODES[1], node(LAMP, "lamp_hall", "Router", ["lqi"]), NODES[4]],
        [link(HUB, PLUG, 100), link(HUB, LAMP, 105)],
    )
    result = compare(before, after)
    assert [row["ieee"] for row in result["added"]] == [FAR]
    assert [row["ieee"] for row in result["removed"]] == [SENSOR]
    assert [row["ieee"] for row in result["went_silent"]] == [LAMP]
    assert [(row["ieee"], row["before"], row["after"]) for row in result["worse"]] == [
        (LAMP, 200, 105),
        (PLUG, 180, 100),
        (HUB, 180, 105),
    ]
    assert [(row["before"], row["after"]) for row in result["links_worse"]] == [(180, 100)]
    # The lamp did not answer after, so its missing link to the plug is no news.
    assert result["links_lost"] == []
