// Side panel UI rendered into a Shadow DOM root from content.js.
// Vanilla DOM, no React. State lives in a single object; setState rerenders.

(function () {
  "use strict";

  const STAGE_LABELS = {
    extracting: "Extracting commenters",
    starting: "Starting",
    enriching: "Enriching profiles",
    scoring: "Scoring engagers",
    drafting: "Drafting openers",
    done: "Top 3",
    error: "Error",
  };

  let root = null;
  let state = {
    stage: "idle",
    message: "",
    i: 0,
    total: 0,
    partials: [], // [{engager, score}]
    top: [],      // [{engager, score, opener}]
  };


  function attach(rootEl) {
    root = rootEl;
    render();
  }


  function setState(patch) {
    state = { ...state, ...patch };
    render();
  }


  function addPartialScore(engager, score) {
    state.partials = [...state.partials, { engager, score }].sort(
      (a, b) =>
        b.score.composite_score - a.score.composite_score ||
        b.score.engagement_quality_score - a.score.engagement_quality_score
    );
    render();
  }


  function replaceOpener(profileUrl, opener) {
    state.top = state.top.map((item) =>
      item.engager.profileUrl === profileUrl ? { ...item, opener } : item
    );
    render();
  }


  function render() {
    if (!root) return;
    root.innerHTML = "";
    const wrap = el("div", "panel");

    wrap.appendChild(headerEl());

    if (state.stage === "error") {
      wrap.appendChild(errorEl(state.message));
    } else if (state.stage === "done") {
      wrap.appendChild(topEl(state.top));
      if (state.partials.length > 0) {
        wrap.appendChild(allScoresEl(state.partials));
      }
    } else {
      wrap.appendChild(progressEl(state));
      if (state.partials.length > 0) {
        wrap.appendChild(allScoresEl(state.partials));
      }
    }

    root.appendChild(wrap);
  }


  function headerEl() {
    const h = el("div", "panel-header");
    h.appendChild(elText("h1", "panel-title", "Warm Outbound Trigger"));
    const close = el("button", "panel-close");
    close.textContent = "×";
    close.title = "Close";
    close.addEventListener("click", () => {
      const host = document.getElementById("virio-warm-panel-host");
      if (host) {
        host.style.width = "0";
        host.style.pointerEvents = "none";
      }
    });
    h.appendChild(close);
    return h;
  }


  function progressEl(s) {
    const p = el("div", "progress-block");
    const stage = STAGE_LABELS[s.stage] || s.stage;
    p.appendChild(elText("div", "progress-stage", stage));
    p.appendChild(elText("div", "progress-msg", s.message || ""));

    if (s.total) {
      const bar = el("div", "progress-bar");
      const fill = el("div", "progress-bar-fill");
      const pct = Math.max(0, Math.min(100, (s.i / s.total) * 100));
      fill.style.width = `${pct}%`;
      bar.appendChild(fill);
      p.appendChild(bar);
      p.appendChild(elText("div", "progress-counts", `${s.i} / ${s.total}`));
    } else {
      const sp = el("div", "spinner");
      p.appendChild(sp);
    }

    return p;
  }


  function errorEl(msg) {
    const e = el("div", "error-block");
    e.appendChild(elText("div", "error-title", "Something went wrong"));
    e.appendChild(elText("div", "error-msg", msg || "Unknown error"));
    return e;
  }


  function topEl(top) {
    const wrap = el("div", "top-block");
    wrap.appendChild(elText("div", "section-label", "Top 3"));
    if (top.length === 0) {
      wrap.appendChild(elText("div", "empty", "No results."));
      return wrap;
    }
    top.forEach((item, idx) => wrap.appendChild(cardEl(item, idx + 1)));
    return wrap;
  }


  function cardEl(item, rank) {
    const { engager, score, opener } = item;
    const c = el("div", "card");

    const head = el("div", "card-head");
    head.appendChild(elText("div", "card-rank", `#${rank}`));
    const id = el("div", "card-id");
    const nameLink = el("a", "card-name");
    nameLink.href = engager.profileUrl;
    nameLink.target = "_blank";
    nameLink.rel = "noopener";
    nameLink.textContent = engager.authorName || "(unknown)";
    id.appendChild(nameLink);
    if (engager.headline) {
      id.appendChild(elText("div", "card-headline", engager.headline));
    }
    head.appendChild(id);

    const scoreBlock = el("div", "card-score");
    scoreBlock.appendChild(elText("div", "score-composite", String(score.composite_score)));
    scoreBlock.appendChild(
      elText(
        "div",
        "score-sub",
        `Fit ${score.icp_fit_score} · Engagement ${score.engagement_quality_score}`
      )
    );
    head.appendChild(scoreBlock);

    c.appendChild(head);
    c.appendChild(elText("div", "card-reason", score.reasoning));

    const openerBlock = el("div", "opener-block");
    openerBlock.appendChild(
      elText("div", "opener-text", opener?.opener || "(no opener drafted)")
    );

    const actions = el("div", "card-actions");
    const regen = el("button", "btn btn-secondary");
    regen.textContent = "Regenerate";
    regen.addEventListener("click", () => {
      regen.disabled = true;
      regen.textContent = "Regenerating...";
      chrome.runtime.sendMessage({
        type: "REGENERATE_OPENER",
        profileUrl: engager.profileUrl,
      });
    });
    actions.appendChild(regen);

    const copy = el("button", "btn btn-primary");
    copy.textContent = "Copy";
    copy.addEventListener("click", () => {
      const text = opener?.opener || "";
      navigator.clipboard.writeText(text).then(() => {
        copy.textContent = "Copied";
        setTimeout(() => (copy.textContent = "Copy"), 1500);
      });
    });
    actions.appendChild(copy);

    openerBlock.appendChild(actions);
    c.appendChild(openerBlock);
    return c;
  }


  function allScoresEl(partials) {
    const wrap = el("details", "all-scores");
    const summary = el("summary", "all-scores-summary");
    summary.textContent = `All ${partials.length} scored`;
    wrap.appendChild(summary);

    const list = el("div", "all-scores-list");
    partials.forEach((p) => {
      const row = el("div", "all-row");
      row.appendChild(elText("div", "all-name", p.engager.authorName || "(unknown)"));
      row.appendChild(
        elText(
          "div",
          "all-score",
          `${p.score.composite_score} (Fit ${p.score.icp_fit_score} / Engagement ${p.score.engagement_quality_score})`
        )
      );
      list.appendChild(row);
    });
    wrap.appendChild(list);
    return wrap;
  }


  // DOM helpers
  function el(tag, className) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    return e;
  }
  function elText(tag, className, text) {
    const e = el(tag, className);
    e.textContent = text;
    return e;
  }


  self.WarmPanel = { attach, setState, addPartialScore, replaceOpener };
})();
