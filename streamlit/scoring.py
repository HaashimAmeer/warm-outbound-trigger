"""Anthropic-backed scoring + opener pipeline.

Uses prompt caching so the system prompt is paid for once per 5-minute
window. The `usage` object on each response is logged so cache hits are
observable.
"""

from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor
from typing import Iterable

from anthropic import Anthropic
from dotenv import load_dotenv

from models import Engager, Opener, RankedEngager, ScoreResult
from prompts import (
    MODEL,
    OPENER_SYSTEM,
    SCORING_SYSTEM,
    SUBMIT_OPENER_TOOL,
    SUBMIT_SCORE_TOOL,
    build_opener_user_message,
    build_scoring_user_message,
)


load_dotenv()


_client: Anthropic | None = None


def get_client() -> Anthropic:
    global _client
    if _client is None:
        api_key = os.environ.get("ANTHROPIC_API_KEY")
        if not api_key:
            raise RuntimeError(
                "ANTHROPIC_API_KEY missing — set it in .env at the repo root"
            )
        _client = Anthropic(api_key=api_key)
    return _client


def _extract_tool_input(response, tool_name: str) -> dict:
    """Pull the structured tool_use input out of an Anthropic response.

    The model may emit text alongside the tool call; we ignore the text
    block and surface only the tool's structured input. Raises if the tool
    wasn't called — caller should retry or surface to UI.
    """

    for block in response.content:
        if getattr(block, "type", None) == "tool_use" and block.name == tool_name:
            return block.input
    raise RuntimeError(
        f"Model did not call {tool_name}; got: "
        f"{[getattr(b, 'type', '?') for b in response.content]}"
    )


def _log_cache(stage: str, response) -> None:
    """Log cache_creation/cache_read so the cache_control wiring is observable."""

    u = response.usage
    creation = getattr(u, "cache_creation_input_tokens", 0) or 0
    read = getattr(u, "cache_read_input_tokens", 0) or 0
    print(
        f"[{stage}] usage: input={u.input_tokens} output={u.output_tokens} "
        f"cache_creation={creation} cache_read={read}"
    )


def score_engager(
    engager: Engager,
    post_author: str = "Jeremy Ro, Virio team",
    post_topic: str = "Q1 update: $592k closed-won ARR via content-led outbound",
) -> ScoreResult:
    client = get_client()

    response = client.messages.create(
        model=MODEL,
        max_tokens=400,
        system=[
            {
                "type": "text",
                "text": SCORING_SYSTEM,
                "cache_control": {"type": "ephemeral"},
            }
        ],
        tools=[SUBMIT_SCORE_TOOL],
        tool_choice={"type": "tool", "name": "submit_score"},
        messages=[
            {
                "role": "user",
                "content": build_scoring_user_message(
                    engager, post_author, post_topic
                ),
            }
        ],
    )
    _log_cache(f"score:{engager.author_name or engager.profile_url}", response)
    return ScoreResult(**_extract_tool_input(response, "submit_score"))


def draft_opener(
    engager: Engager,
    score: ScoreResult,
    post_author: str = "Jeremy Ro, Virio team",
) -> Opener:
    client = get_client()

    response = client.messages.create(
        model=MODEL,
        max_tokens=300,
        system=[
            {
                "type": "text",
                "text": OPENER_SYSTEM,
                "cache_control": {"type": "ephemeral"},
            }
        ],
        tools=[SUBMIT_OPENER_TOOL],
        tool_choice={"type": "tool", "name": "submit_opener"},
        messages=[
            {
                "role": "user",
                "content": build_opener_user_message(engager, score, post_author),
            }
        ],
    )
    _log_cache(f"opener:{engager.author_name or engager.profile_url}", response)
    return Opener(**_extract_tool_input(response, "submit_opener"))


def score_batch(
    engagers: Iterable[Engager],
    post_author: str = "Jeremy Ro, Virio team",
    post_topic: str = "Q1 update: $592k closed-won ARR via content-led outbound",
    progress_cb=None,
) -> list[tuple[Engager, ScoreResult]]:
    """Score serially so the cache-creation -> cache-read sequence stays clean.

    Parallel scoring would race the cache write — first-call cost would land
    on whichever request happened to finish first, with no observable
    cache_read on the others. Serial keeps the demo logs clean.
    """

    out: list[tuple[Engager, ScoreResult]] = []
    engagers = list(engagers)
    for i, eng in enumerate(engagers):
        score = score_engager(eng, post_author, post_topic)
        out.append((eng, score))
        if progress_cb:
            progress_cb(i + 1, len(engagers), eng, score)
    return out


VIRIO_TEAM_ALLOWLIST = {
    "https://www.linkedin.com/in/ericlay-virio",
    "https://www.linkedin.com/in/jongillon",
    "https://www.linkedin.com/in/jeremyro",
    "https://www.linkedin.com/in/balikarishma",
    "https://www.linkedin.com/in/gracelee5332",
}


def is_virio_team_member(engager: Engager) -> bool:
    if engager.profile_url in VIRIO_TEAM_ALLOWLIST:
        return True
    headline = (engager.headline or "").lower()
    # Catches "Founding Growth @ Virio", "Graphic Designer & SMM @ Virio", etc.
    return "virio" in headline


def rank_top_n(
    scored: list[tuple[Engager, ScoreResult]],
    n: int = 3,
) -> list[tuple[Engager, ScoreResult]]:
    """Filter Virio team members (visible elsewhere as internal-engagement
    signal), then sort by composite desc, engagement_quality desc as
    tiebreaker."""

    external = [pair for pair in scored if not is_virio_team_member(pair[0])]
    return sorted(
        external,
        key=lambda pair: (pair[1].composite_score, pair[1].engagement_quality_score),
        reverse=True,
    )[:n]


def draft_openers_for_top(
    top: list[tuple[Engager, ScoreResult]],
    post_author: str = "Jeremy Ro, Virio team",
    max_workers: int = 3,
) -> list[RankedEngager]:
    """Draft openers in parallel — independent calls, no cache-race concern
    because the opener system prompt is its own cache breakpoint and is
    cold on first call regardless."""

    def task(pair):
        eng, score = pair
        opener = draft_opener(eng, score, post_author)
        return RankedEngager(engager=eng, score=score, opener=opener)

    with ThreadPoolExecutor(max_workers=max_workers) as ex:
        return list(ex.map(task, top))
