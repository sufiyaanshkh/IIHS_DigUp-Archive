from __future__ import annotations

import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


PersonStatus = Literal["active", "former", "opted_out"]
ConsentState = Literal["unknown", "pending", "consented", "lawful_basis", "opted_out"]


class StrictFaceModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class EnrollmentPreviewRequest(StrictFaceModel):
    root_id: str = Field(min_length=16, max_length=64)
    relative_path: str = Field(default=".", min_length=1, max_length=2048)


class EnrollmentPersonEdit(StrictFaceModel):
    folder: str = Field(min_length=1, max_length=255)
    skip: bool = False
    rename_to: str | None = Field(default=None, max_length=200)
    merge_into: str | None = Field(default=None, min_length=1, max_length=64)
    exclude_photos: list[str] = Field(default_factory=list, max_length=10)
    status: PersonStatus | None = None
    employee_id: str | None = Field(default=None, max_length=128)
    email: str | None = Field(default=None, max_length=254)
    consent_state: ConsentState = "unknown"
    consent_at: datetime | None = None
    notice_version: str | None = Field(default=None, max_length=64)
    consent_basis_note: str | None = Field(default=None, max_length=500)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str | None) -> str | None:
        if value is None or value == "":
            return None
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
            raise ValueError("email must be a valid email address")
        return value.casefold()

    @field_validator("employee_id")
    @classmethod
    def normalize_employee_id(cls, value: str | None) -> str | None:
        return value.strip() if value else None

    @field_validator("rename_to")
    @classmethod
    def normalize_rename(cls, value: str | None) -> str | None:
        return value.strip() if value else None

    @field_validator("consent_basis_note")
    @classmethod
    def normalize_basis_note(cls, value: str | None) -> str | None:
        return value.strip() if value else None

class EnrollmentApplyRequest(StrictFaceModel):
    job_id: str = Field(min_length=32, max_length=32)
    edits: list[EnrollmentPersonEdit] = Field(default_factory=list, max_length=1000)


class PersonUpdateRequest(StrictFaceModel):
    display_name: str | None = Field(default=None, max_length=200)
    employee_id: str | None = Field(default=None, max_length=128)
    email: str | None = Field(default=None, max_length=254)
    status: PersonStatus | None = None
    consent_state: ConsentState | None = None
    consent_at: datetime | None = None
    notice_version: str | None = Field(default=None, max_length=64)
    consent_basis_note: str | None = Field(default=None, max_length=500)

    @field_validator("display_name")
    @classmethod
    def normalize_display_name(cls, value: str | None) -> str | None:
        return value.strip() if value else value

    @field_validator("employee_id")
    @classmethod
    def normalize_update_employee_id(cls, value: str | None) -> str | None:
        return value.strip() if value else value

    @field_validator("email")
    @classmethod
    def validate_update_email(cls, value: str | None) -> str | None:
        if value is None or value == "":
            return None
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
            raise ValueError("email must be a valid email address")
        return value.casefold()

    @field_validator("consent_basis_note")
    @classmethod
    def normalize_update_basis_note(cls, value: str | None) -> str | None:
        return value.strip() if value else None

    @model_validator(mode="after")
    def require_change(self):
        if not self.model_fields_set:
            raise ValueError("At least one person field must be provided")
        return self


class PersonDeleteRequest(StrictFaceModel):
    confirmation: str = Field(min_length=1, max_length=256)


class NoticeUpdateRequest(StrictFaceModel):
    text: str = Field(max_length=5000)


class MediaScanRequest(StrictFaceModel):
    person_id: str | None = Field(default=None, min_length=1, max_length=64)
    rescan_all: bool = False

    @model_validator(mode="after")
    def require_scan_target(self):
        if self.person_id is not None and self.rescan_all:
            raise ValueError("A person rescan and full rescan cannot be combined")
        return self


class ReviewDecisionRequest(StrictFaceModel):
    action: Literal["confirm", "reject", "someone_else"]
    person_id: str | None = Field(default=None, min_length=1, max_length=64)
    reason: str = Field(min_length=1, max_length=500)

    @field_validator("reason")
    @classmethod
    def normalize_reason(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("A review reason is required")
        return normalized

    @model_validator(mode="after")
    def validate_person_choice(self):
        if self.action == "someone_else" and self.person_id is None:
            raise ValueError("Choose a person for a someone-else decision")
        if self.action != "someone_else" and self.person_id is not None:
            raise ValueError("A person can only be selected for a someone-else decision")
        return self


class CalibrationRequest(StrictFaceModel):
    target_false_match_rate: float = Field(default=0.01, ge=0.0, le=0.1)


class AutoAcceptRequest(StrictFaceModel):
    enabled: bool


class RetentionPolicyRequest(StrictFaceModel):
    former_employee_days: int | None = Field(default=None, ge=1, le=3650)
    review_detection_days: int | None = Field(default=None, ge=1, le=3650)


class KillSwitchRequest(StrictFaceModel):
    confirmation: str = Field(min_length=1, max_length=64)
