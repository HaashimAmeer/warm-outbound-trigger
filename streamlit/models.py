"""Pydantic models for the Warm Outbound Trigger.

Mirrors the JSON shape the bookmarklet (`bookmarklet.js`) writes to the
clipboard from the LinkedIn post page, plus the structured outputs the
Anthropic tools return.
"""

from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, Field


class Engager(BaseModel):
    """One commenter on a LinkedIn post.

    Required fields come from the post-page extractor (`extractCommenters`).
    Profile fields are filled in later by the profile-page extractor
    (`extractProfile`) — they're optional because enrichment can fail or
    be skipped.
    """

    profile_url: str = Field(..., description="Canonical /in/<slug> URL")
    author_name: Optional[str] = None
    comment_text: Optional[str] = None

    # Filled in during enrichment
    headline: Optional[str] = None
    about: Optional[str] = None
    activity_posts: list[str] = Field(default_factory=list)


class ScoreResult(BaseModel):
    icp_fit_score: int = Field(..., ge=1, le=10)
    engagement_quality_score: int = Field(..., ge=1, le=10)
    composite_score: int = Field(..., ge=1, le=10)
    reasoning: str


class Opener(BaseModel):
    opener: str


class RankedEngager(BaseModel):
    engager: Engager
    score: ScoreResult
    opener: Optional[Opener] = None
