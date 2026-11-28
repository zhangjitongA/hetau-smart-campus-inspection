from datetime import datetime, time
from math import hypot
from zoneinfo import ZoneInfo


def stamp(value: datetime) -> str:
    return value.isoformat(timespec="microseconds").replace("+00:00", "Z")


def in_restricted_time(when: datetime, zone: dict, timezone: str) -> bool:
    local = when.astimezone(ZoneInfo(timezone)).time().replace(tzinfo=None)
    start = time.fromisoformat(zone["restricted_start"])
    end = time.fromisoformat(zone["restricted_end"])
    # 半开区间；start == end 明确表示全天。
    if start == end:
        return True
    return start <= local < end if start < end else local >= start or local < end


def point_relation(point, polygon, margin):
    """返回 inside/boundary/outside；坐标是 RGB 归一化图像坐标。"""
    x, y = point
    inside = False
    nearest = float("inf")
    for i, (ax, ay) in enumerate(polygon):
        bx, by = polygon[(i + 1) % len(polygon)]
        dx, dy = bx - ax, by - ay
        denominator = dx * dx + dy * dy
        t = max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / denominator)) if denominator else 0
        nearest = min(nearest, hypot(x - ax - t * dx, y - ay - t * dy))
        if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
            inside = not inside
    if nearest <= margin:
        return "boundary"
    return "inside" if inside else "outside"


def validate_config(config):
    ZoneInfo(config["timezone"])
    for key in ("pair_tolerance_ms", "capture_tolerance_ms", "dedup_seconds", "max_live_age_seconds"):
        if not isinstance(config[key], (int, float)) or not 0 < config[key] < 86400000:
            raise ValueError(f"非法配置: {key}")
    for score in config["model_thresholds"].values():
        if not isinstance(score, (int, float)) or not 0 <= score <= 1:
            raise ValueError("非法模型阈值")
    for zone in config["zones"].values():
        polygon = zone["polygon"]
        if len(polygon) < 3 or any(len(p) != 2 or any(not 0 <= n <= 1 for n in p) for p in polygon):
            raise ValueError("区域需至少三个归一化坐标点")
        if not 0 <= zone["boundary_margin"] <= 0.1:
            raise ValueError("非法区域边界容差")
        time.fromisoformat(zone["restricted_start"])
        time.fromisoformat(zone["restricted_end"])
    return config
