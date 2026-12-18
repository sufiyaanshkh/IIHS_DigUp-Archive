from __future__ import annotations

from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator


DigUpKind = Literal["screenshot", "image", "pdf", "doc", "audio", "video"]
SearchHitKind = Literal["screenshot", "image", "pdf", "doc", "audio", "video", "code"]


class SearchRequest(BaseModel):
    query: str = Field(default="", max_length=500)
    mode: Literal["keyword", "hybrid"] = "hybrid"
    scope: Literal["archive", "code"] = "archive"
    kinds: list[DigUpKind] | None = None
    limit: int = Field(default=20, ge=1, le=100)
    prefix_last: StrictBool = Field(default=False, description="Match the last query word as a prefix.")
    natural_people: StrictBool = Field(default=False, description="Extract enrolled employee names from natural-language query for Hybrid + People search.")
    people: list[str] = Field(default_factory=list, max_length=10)
    people_mode: Literal["all", "any"] = "all"
    exclude_people: list[str] = Field(default_factory=list, max_length=10)
    offset: int = Field(default=0, ge=0, le=10_000_000)
    modified_from: date | None = None
    modified_to: date | None = None
    project_slug: str | None = Field(default=None, max_length=120)

    @model_validator(mode="after")
    def search_query_or_people_filter_required(self) -> SearchRequest:
        self.query = self.query.strip()
        if self.project_slug is not None:
            self.project_slug = self.project_slug.strip() or None
        if not self.query and not (self.people or self.exclude_people or self.project_slug):
            raise ValueError("Search query cannot be blank")
        if len(set(self.people)) != len(self.people):
            raise ValueError("people cannot contain duplicate ids")
        if len(set(self.exclude_people)) != len(self.exclude_people):
            raise ValueError("exclude_people cannot contain duplicate ids")
        if set(self.people) & set(self.exclude_people):
            raise ValueError("A person cannot be both included and excluded")
        if self.modified_from and self.modified_to and self.modified_from > self.modified_to:
            raise ValueError("modified_from must not be after modified_to")
        return self


class PersonSearchLabel(BaseModel):
    id: str
    name: str


class PersonSearchFacet(BaseModel):
    id: str
    name: str
    count: int


class SearchHit(BaseModel):
    id: str
    name: str
    folder: str
    kind: str
    engine_kind: SearchHitKind
    segment: str
    location: str | None
    loc: float | None
    loc_end: float | None
    score: float
    excerpt: str | None
    metadata: dict[str, str]
    modified: float
    size: int
    mime_type: str
    preview_url: str | None
    download_url: str
    reason: str
    people: list[PersonSearchLabel] | None = None
    match_band: Literal["auto", "confirmed"] | None = None
    frame_ms: int | None = None


class SearchResponse(BaseModel):
    query: str
    mode: Literal["keyword", "hybrid"]
    meaning: bool
    strong: int = Field(description="Number of returned hits in DigUp's original strong-match prefix.")
    timings_ms: dict[str, int]
    warning: str | None = None
    total: int
    hits: list[SearchHit]
    people_facets: list[PersonSearchFacet] | None = None
    widened_to: int | None = None
    limited_to_top: bool | None = None


class SimilarSearchResponse(SearchResponse):
    source_handle: str
    source_name: str
    derived_terms: list[str]


class ArchiveSource(BaseModel):
    id: str
    name: str
    location: str
    relative_path: str
    available: bool


class ArchiveFolder(BaseModel):
    name: str
    relative_path: str
    file_count: int | None = None


class ArchiveItem(SearchHit):
    relative_path: str
    source_id: str
    source_name: str
    processing_state: Literal["done", "partial", "pending", "failed", "skipped", "unindexed", "unknown"]


class ArchiveListing(BaseModel):
    sources: list[ArchiveSource]
    source_id: str | None
    folder: str | None
    breadcrumbs: list[ArchiveFolder]
    folders: list[ArchiveFolder]
    items: list[ArchiveItem]
    total: int
    limit: int
    offset: int
    schema_version: int | None


class BackfillRequest(BaseModel):
    enabled: StrictBool


class IndexingStatus(BaseModel):
    model_config = ConfigDict(extra="allow")

    state: str
    job_id: str | None
    sync_available: bool
    sync_unavailable_reason: str


class EnginePrewarmResponse(BaseModel):
    encoder: Literal["stopped", "starting", "ready", "unavailable"]
    vectors: int


class EngineReloadResponse(BaseModel):
    vectors: int
    code_vectors: int


class PhotographyMetadata(BaseModel):
    camera: str | None
    lens: str | None
    aperture: str | None
    iso: str | None
    shutter_speed: str | None
    white_balance: str | None
    exposure_compensation: str | None
    location: str | None
    capture_time: str | None
    dimensions: str | None


class CurrentChecksum(BaseModel):
    sha256: str
