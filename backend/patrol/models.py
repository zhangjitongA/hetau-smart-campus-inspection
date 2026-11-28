from datetime import datetime, timezone
from typing import Annotated, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, AfterValidator, model_validator


def aware(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("时间必须包含时区，例如 2026-11-28T23:00:00+08:00")
    return value.astimezone(timezone.utc)


Timestamp = Annotated[datetime, AfterValidator(aware)]
Identifier = Annotated[str, Field(pattern=r"^[A-Za-z0-9_.:-]{1,100}$")]
UnitFloat = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]
FiniteFloat = Annotated[float, Field(allow_inf_nan=False)]
Mode = Literal["live", "replay", "simulated"]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Target(StrictModel):
    label: Literal["person", "other"]
    score: UnitFloat
    bbox: tuple[UnitFloat, UnitFloat, UnitFloat, UnitFloat]

    @model_validator(mode="after")
    def valid_box(self):
        x1, y1, x2, y2 = self.bbox
        if x1 >= x2 or y1 >= y2:
            raise ValueError("bbox 必须为归一化 xyxy，且面积大于零")
        return self


class Observation(StrictModel):
    kind: Literal["observation"]
    camera_id: Identifier
    zone_id: Identifier
    pair_id: Identifier
    rgb_asset_id: Identifier | None = None
    ir_asset_id: Identifier | None = None
    depth_asset_id: Identifier | None = None
    # 这里接收已完成推理的结果，不把回放结果冒充在线模型调用。
    inference_mode: Literal["online", "precomputed", "simulated"]
    model_id: Identifier
    coordinate_space: Literal["rgb_normalized_xyxy"] = "rgb_normalized_xyxy"
    targets: list[Target] = Field(default_factory=list, max_length=1000)


class Telemetry(StrictModel):
    kind: Literal["telemetry"]
    resource_id: Identifier
    resource_type: Literal["camera", "robot"]
    online: bool
    battery_percent: Annotated[float, Field(ge=0, le=100, allow_inf_nan=False)] | None = None
    position: tuple[FiniteFloat, FiniteFloat, FiniteFloat] | None = None
    coordinate_frame: Identifier | None = None

    @model_validator(mode="after")
    def position_frame(self):
        if self.position is not None and self.coordinate_frame is None:
            raise ValueError("位置必须声明坐标系，不从图像像素推算楼内坐标")
        return self


class Sensor(StrictModel):
    kind: Literal["sensor"]
    metric: Literal["temperature", "humidity", "door_open"]
    value: FiniteFloat
    unit: Literal["C", "F", "%", "bool"]

    @model_validator(mode="after")
    def valid_measurement(self):
        if self.metric == "temperature" and self.unit not in {"C", "F"}:
            raise ValueError("温度单位仅接受 C 或 F")
        if self.metric == "humidity" and (self.unit != "%" or not 0 <= self.value <= 100):
            raise ValueError("湿度必须为 0~100 %")
        if self.metric == "door_open" and (self.unit != "bool" or self.value not in {0, 1}):
            raise ValueError("门磁必须为 0/1 bool")
        return self


class Note(StrictModel):
    kind: Literal["note"]
    category: Literal["guard_report", "maintenance", "other"]
    text: str = Field(min_length=1, max_length=5000)
    # 仅保存人工上报原文。此记录不是授权身份或结案凭证。
    reported_by: Identifier
    event_id: Identifier | None = None


Payload = Annotated[Union[Observation, Telemetry, Sensor, Note], Field(discriminator="kind")]


class Envelope(StrictModel):
    schema_version: Literal["1.0"] = "1.0"
    source_id: Identifier
    source_record_id: Identifier
    trace_id: Identifier
    mode: Mode
    run_id: Identifier
    captured_at: Timestamp
    scenario_at: Timestamp | None = None
    payload: Payload

    @model_validator(mode="after")
    def live_constraints(self):
        if self.mode == "live":
            if self.run_id != "live" or self.scenario_at is not None:
                raise ValueError("live 必须使用 run_id=live 且不能覆盖业务时间")
            if isinstance(self.payload, Observation) and self.payload.inference_mode != "online":
                raise ValueError("live 观测必须标明在线推理结果")
        return self


class AssetMeta(StrictModel):
    source_id: Identifier
    mode: Mode
    run_id: Identifier
    captured_at: Timestamp
    modality: Literal["rgb", "ir", "depth", "video", "audio", "document"]

    @model_validator(mode="after")
    def live_run(self):
        if self.mode == "live" and self.run_id != "live":
            raise ValueError("live 必须使用 run_id=live")
        return self
