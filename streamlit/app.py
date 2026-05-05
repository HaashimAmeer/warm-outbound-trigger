"""Streamlit fallback for the Warm Outbound Trigger.

Flow:
1. User runs the bookmarklet on a LinkedIn post (logged in), commenter JSON
   gets copied to clipboard.
2. User pastes JSON into the textarea here.
3. User pastes profile JSON for the engagers they care about (or runs the
   profile bookmarklet on each profile).
4. Click "Score & Rank" → top 3 surfaces with drafted openers.

This is the fallback that ships even if the Chrome extension breaks. The
logic is identical to the extension's background worker.
"""

from __future__ import annotations

import json
from pathlib import Path

import streamlit as st

from models import Engager, RankedEngager, ScoreResult
from scoring import draft_openers_for_top, rank_top_n, score_batch


st.set_page_config(page_title="Warm Outbound Trigger", page_icon="🎯", layout="wide")
st.title("Warm Outbound Trigger")
st.caption("Score LinkedIn post engagers on Virio ICP fit, rank the top 3, draft openers.")


with st.sidebar:
    st.header("Demo target")
    post_author = st.text_input("Post author", value="Jeremy Ro, Virio team")
    post_topic = st.text_input(
        "Post topic",
        value="Q1 update: $592k closed-won ARR via content-led outbound",
    )

    st.divider()
    st.header("Bookmarklet")
    st.markdown(
        "Drag this to your bookmarks bar, then click it on a LinkedIn post page "
        "(logged in). Engager JSON copies to your clipboard."
    )
    bookmarklet_path = Path(__file__).with_name("bookmarklet.js")
    if bookmarklet_path.exists():
        st.code(bookmarklet_path.read_text(), language="javascript")
    else:
        st.warning("bookmarklet.js missing — check repo")

    st.divider()
    st.header("Fixtures")
    fixtures_path = Path(__file__).resolve().parent.parent / "docs" / "demo-fixtures.json"
    if fixtures_path.exists():
        if st.button("Load demo fixtures"):
            st.session_state["engagers_raw"] = fixtures_path.read_text()


col_input, col_output = st.columns([1, 1.3])


with col_input:
    st.subheader("1. Paste engager JSON")
    engagers_raw = st.text_area(
        "Output of extractCommenters() + extractProfile() per engager",
        value=st.session_state.get("engagers_raw", ""),
        height=320,
        key="engagers_textarea",
        help=(
            "Expected: JSON array of {profile_url, author_name, comment_text, "
            "headline, about, activity_posts}"
        ),
    )

    score_clicked = st.button("Score & Rank", type="primary", use_container_width=True)


def _parse_engagers(raw: str) -> list[Engager]:
    data = json.loads(raw)
    if not isinstance(data, list):
        raise ValueError("Top-level JSON must be an array of engagers")

    out: list[Engager] = []
    for i, item in enumerate(data):
        # Tolerate both camelCase (from JS extractors) and snake_case (Python)
        normalized = {
            "profile_url": item.get("profile_url") or item.get("profileUrl"),
            "author_name": item.get("author_name") or item.get("authorName"),
            "comment_text": item.get("comment_text") or item.get("commentText"),
            "headline": item.get("headline"),
            "about": item.get("about"),
            "activity_posts": item.get("activity_posts")
            or item.get("activityPosts")
            or [],
        }
        if not normalized["profile_url"]:
            raise ValueError(f"Engager #{i} missing profile_url / profileUrl")
        out.append(Engager(**normalized))
    return out


def _render_ranked(ranked: list[RankedEngager]) -> None:
    for rank, item in enumerate(ranked, start=1):
        eng = item.engager
        score = item.score
        opener_text = item.opener.opener if item.opener else "(no opener)"
        with st.container(border=True):
            cols = st.columns([4, 1])
            with cols[0]:
                st.markdown(
                    f"**#{rank} · {eng.author_name or '(unknown)'}** — "
                    f"[{eng.profile_url}]({eng.profile_url})"
                )
                st.caption(eng.headline or "")
            with cols[1]:
                st.metric("Composite", score.composite_score)
                st.caption(
                    f"ICP {score.icp_fit_score} / Engagement {score.engagement_quality_score}"
                )
            st.markdown(f"**Why:** {score.reasoning}")
            st.markdown(f"> {opener_text}")
            st.code(opener_text, language=None)


def _render_all_scores(scored: list[tuple[Engager, ScoreResult]]) -> None:
    rows = []
    for eng, sc in scored:
        rows.append(
            {
                "Name": eng.author_name or "(unknown)",
                "Headline": (eng.headline or "")[:60],
                "Comment": (eng.comment_text or "")[:60],
                "ICP": sc.icp_fit_score,
                "Eng": sc.engagement_quality_score,
                "Composite": sc.composite_score,
            }
        )
    st.dataframe(rows, use_container_width=True, hide_index=True)


with col_output:
    st.subheader("2. Top 3")

    if score_clicked:
        if not engagers_raw.strip():
            st.error("Paste engager JSON first.")
            st.stop()

        try:
            engagers = _parse_engagers(engagers_raw)
        except (json.JSONDecodeError, ValueError) as e:
            st.error(f"Couldn't parse JSON: {e}")
            st.stop()

        if not engagers:
            st.warning("No engagers in the input.")
            st.stop()

        progress = st.progress(0.0, text=f"Scoring 0 of {len(engagers)}…")

        def cb(done: int, total: int, eng: Engager, sc: ScoreResult) -> None:
            progress.progress(
                done / total,
                text=f"Scoring {done} of {total}: {eng.author_name} → composite {sc.composite_score}",
            )

        with st.status("Scoring engagers…", expanded=False) as status:
            scored = score_batch(engagers, post_author, post_topic, progress_cb=cb)
            status.update(label=f"Scored {len(scored)} engagers", state="complete")

        progress.empty()

        top = rank_top_n(scored, n=3)
        with st.spinner("Drafting openers for top 3…"):
            ranked = draft_openers_for_top(top, post_author=post_author)

        _render_ranked(ranked)

        with st.expander(f"All {len(scored)} scored", expanded=False):
            _render_all_scores(scored)

    else:
        st.info("Paste engager JSON on the left, then click Score & Rank.")
