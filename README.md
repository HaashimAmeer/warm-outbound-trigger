# Warm Outbound Trigger

A Chrome MV3 extension that runs in your logged-in LinkedIn session, scores commenters on a Virio team-member's post against the Virio ICP, ranks the top 3, and drafts personal warm-outbound openers grounded in each engager's actual profile.

A Streamlit fallback ships alongside it with the same scoring + opener pipeline (manual JSON paste flow), in case LinkedIn's DOM drifts between weekend builds.

This is a job-application artifact for the Growth/Product Engineer role at Virio, an AI-native B2B service company that runs executive content and warm-outbound motions for vertical-SaaS founders. The full application is the repo, a [90-second Loom walkthrough](https://www.loom.com/share/9da11cbcfb8f4140a48480e4ae4f3f14), and a tailored resume, sent to [Emmett Chen-Ran](https://www.linkedin.com/in/echenran/) (CTO). No cover letter.

## Why this exists

[Eric Lay](https://www.linkedin.com/in/ericlay-virio)'s [Feb 2026 GTM article](https://www.virio.ai/blog/how-virio-uses-content-gtm-add-1m-arr) names a tension. The best warm outbound happens within hours of engagement. Templates and automation destroy the trust the content built. Both have to be true at once.

The article also gives the rules for what good warm outbound looks like:

> "Reference the specific trigger for outreach. Provide something useful or relevant. Avoid leading with a meeting request."

> "Personalization is not optional. Automation destroys warm outbound."

This artifact is the operational tool for those rules. The scoring step picks the right trigger (top 3 commenters by ICP fit). The opener prompt enforces the rules (specific profile detail required, no fabricated stats, no meeting-request opener). The human approves and sends. The tool drafts; it does not send.

The shape is the **LLM-Whisperer** mode from Emmett's X thread on AI-native service providers: engineers identifying operational inefficiencies and shipping optimizations alongside the operators using them.

## Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│  LinkedIn post page (your logged-in session)                     │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │  content.js                                                │  │
│  │    • Injects "Score Engagers" button                       │  │
│  │    • Mounts Shadow DOM panel host                          │  │
│  │    • Calls extractCommenters() in-page on click            │  │
│  └────────────────────────────────────────────────────────────┘  │
│          │ chrome.runtime.sendMessage({type:'SCORE_BATCH'})       │
│          ▼                                                        │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │  background.js (MV3 service worker)                        │  │
│  │    1. Pre-select top 15 by length + Virio team allowlist   │  │
│  │    2. Open hidden tabs → executeScript(extractProfile)     │  │
│  │    3. Score serially via Anthropic (cache_control hits)    │  │
│  │    4. Rank top 3 by composite                              │  │
│  │    5. Draft openers in parallel                            │  │
│  └────────────────────────────────────────────────────────────┘  │
│          │ stream PROGRESS / PARTIAL_SCORE / TOP_3                │
│          ▼                                                        │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │  panel.js (Shadow DOM)                                     │  │
│  │    • Live progress + partial score list                    │  │
│  │    • Top 3 cards: name, scores, reasoning, opener          │  │
│  │    • Regenerate / copy actions                             │  │
│  └────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────┘
```

Same prompts, same structured-output (`tool_use`) contract, in JS for the extension and Python for the Streamlit fallback. Canonical text lives in `shared/prompts.md`.

## Why design choices land where they do

| Choice | Reason |
|---|---|
| Run in logged-in session (extension), not server-side | LinkedIn doesn't want to be scraped. The extension is *your* browser, on *your* account, looking at posts you can see. No scraping infrastructure, no auth. |
| Two-axis scoring: ICP fit × engagement quality | Substantive comments on a Virio post are mostly content-space peers (coaches, agencies). Those are competitors, not buyers. Vertical-SaaS-fit ICPs are mostly in the one-word "content" CTA-reply pool. Composite = ICP fit weighted heavier. |
| Hidden tabs for profile enrichment | LinkedIn renders profile content in JS, with no clean API. A hidden tab lets `chrome.scripting.executeScript` run our extractor against the rendered DOM, then closes immediately. Throttled 500ms, 10s timeout. |
| Hand-rolled fetch client to Anthropic | The official Node SDK pulls in Node-only globals and won't run in MV3 service workers. ~30 lines of `fetch` does the same job. |
| Prompt caching via `cache_control: ephemeral` | The system prompt is ~600 tokens of rubric. Caching it makes 15 scoring calls cost roughly the same as 1. Cache hits are observable in `usage.cache_read_input_tokens` (logged to console). |
| `tool_use` for structured output | Forced via `tool_choice: {type:'tool', name:'submit_score'}`. No JSON-mode parsing, no schema validation in user code. Anthropic enforces the schema before responding. |
| API key in `chrome.storage.local` | Demo-only. See "Production path" below. |

## Setup

From the repo root:

```bash
# 1. Install Streamlit deps
python3 -m venv streamlit/.venv
source streamlit/.venv/bin/activate
pip install -r streamlit/requirements.txt

# 2. Set the API key for both surfaces
cp env.example .env
echo 'ANTHROPIC_API_KEY=sk-ant-...' >> .env

# 3. Load the extension in Chrome
#    chrome://extensions → Developer mode → Load unpacked → select extension/
#    Then in the extension's service-worker console, set the key:
#       await chrome.storage.local.set({anthropicKey: 'sk-ant-...'})

# 4. (Streamlit only) Run the fallback
streamlit run streamlit/app.py
```

## Demo run (extension)

1. Open the demo target post in Chrome:
   `https://www.linkedin.com/posts/jeremyro_early-q1-update-ive-sourced-592k-in-closed-won-activity-7429244172911505408-tThF`
2. Wait for all comments to load (click "Show more" until it's gone)
3. Click the **Score Engagers** button (top of comments section)
4. Panel opens on the right. Watch:
   - Profile enrichment progress (15 hidden tabs, 500ms throttle)
   - Live scoring (one at a time so cache hits stay observable)
   - Top 3 surface with reasoning + drafted openers
5. Open the service-worker DevTools to see `cache_creation_input_tokens` on the first call and `cache_read_input_tokens` on calls 2-15.

Expected top 3 on this post: three external commenters who match Virio's ICP (a vertical-SaaS founder typically lands #1). Virio teammates are filtered out of the top 3 and surfaced separately in the "all 15 scored" list, since they're colleagues, not prospects.

## Production path (what's missing for this to be a real product)

This is a demo. The honest gaps:

- **LinkedIn's User Agreement prohibits automated browsing.** The extension reads profile pages via `chrome.scripting.executeScript` in hidden tabs. That works for a one-off demo on your own account viewing posts you'd see anyway. At meaningful frequency LinkedIn detects the pattern and restricts the account (confirmed first-hand mid-build). Production answer: replace the in-browser profile reads with a sanctioned enrichment API such as Apollo, Clearbit, or LinkedIn Sales Navigator. The pipeline shape stays identical; only the enrichment layer swaps.
- **API key in extension storage is not safe.** Production: backend proxy. Extension authenticates user, server holds the key, server makes the Anthropic call. Saves the user from extracting `chrome.storage.local` and exfiltrating the key.
- **Reactor support.** Reactors are usually higher-intent than commenters — same pipeline applies, just a different DOM extractor.
- **Real-time monitoring.** This is on-demand. Real version: poll team-member posts on a schedule, surface new high-score engagers via push.
- **Multi-customer scoring rubrics.** ICP is hardcoded to Virio's. A real product templates the system prompt against each customer's ICP definition.
- **No "send the message" action, by design.** Human-in-the-loop is on-thesis with how Virio thinks about AI-native services, and directly addresses the "automation destroys it" rule from Eric's article. The artifact suggests; the human sends.

## Repo layout

```
virio-warm-outbound/
├── README.md                 ← you are here
├── selectors.md              Validated DOM extractors (post + profile)
├── shared/
│   └── prompts.md            Canonical prompts (single source of truth)
├── extension/                Chrome MV3
│   ├── manifest.json
│   ├── background.js         Service worker — orchestration + Anthropic
│   ├── content.js            Button injection + Shadow DOM panel host
│   ├── panel.js              Side-panel render logic
│   ├── panel.css             Scoped panel styles
│   ├── extractors.js         extractCommenters / extractProfile
│   ├── prompts.js            Prompt + tool definitions
│   ├── anthropic.js          Fetch-based Messages API client
│   └── icons/
└── streamlit/                Fallback app
    ├── app.py                Paste JSON → render top 3
    ├── scoring.py            Anthropic Python SDK pipeline
    ├── prompts.py            Mirror of shared/prompts.md
    ├── models.py             Pydantic models
    ├── bookmarklet.js        One-click commenter extraction
    ├── requirements.txt
    └── README.md
```

## Status

Built in roughly three hours on 2026-05-04 as a [job-application artifact](https://www.linkedin.com/posts/echenran_a-college-student-showed-up-to-our-office-activity-7457099232597135360-oli5?utm_source=share&utm_medium=member_desktop&rcm=ACoAACCOuUYBtHtrgFlQVKt0iPIGktgkHjXNEtU) for the Growth/Product Engineer role at Virio.
