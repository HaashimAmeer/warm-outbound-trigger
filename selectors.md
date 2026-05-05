# DOM Selectors — captured 2026-05-04 on Jeremy Ro's $592k post

**Demo post:** https://www.linkedin.com/posts/jeremyro_early-q1-update-ive-sourced-592k-in-closed-won-activity-7429244172911505408-tThF

**Captured against:** Chrome (logged-in session)
**Captured on:** 2026-05-04
**Total unique commenters (excluding Jeremy):** 35

> Move this file into your code repo when you create it.

---

## Post page — comment extraction

```js
function extractCommenters() {
  const POST_AUTHOR = 'https://www.linkedin.com/in/jeremyro';

  const articles = document.querySelectorAll('article.comments-comment-entity');
  const seen = new Set();
  const out = [];

  articles.forEach(article => {
    const link = article.querySelector('div.comments-comment-meta__actor a[href*="/in/"]');
    if (!link) return;

    const profileUrl = link.href.replace(/\/$/, '').replace(/\?.*$/, '');
    if (profileUrl === POST_AUTHOR || seen.has(profileUrl)) return;
    seen.add(profileUrl);

    // Author name from aria-label: "View Gabriel Benchimol's graphic link"
    const ariaLabel = link.getAttribute('aria-label') || '';
    const stripped = ariaLabel.replace(/^View /, '').trim();
    const authorName = stripped.split(/['‘’`]s\s/)[0] || null;

    // Comment body
    const bodyEl = article.querySelector('[class*="main-content"]') ||
                   article.querySelector('span[dir="ltr"]');
    const commentText = bodyEl?.innerText?.trim() || null;

    out.push({ profileUrl, authorName, commentText });
  });

  return out;
}
```

**Returns:** array of `{profileUrl, authorName, commentText}`

---

## Profile page — engager enrichment

```js
function sectionByHeading(text) {
  const sections = document.querySelectorAll('section');
  for (const s of sections) {
    const h = s.querySelector('h2');
    if (h?.innerText?.toLowerCase().includes(text.toLowerCase())) return s;
  }
  return null;
}

function extractProfile() {
  // Top card (anchored by inner element with id="person-medium")
  let topCard = null;
  for (const s of document.querySelectorAll('section')) {
    if (s.querySelector('[id="person-medium"]')) { topCard = s; break; }
  }

  const name = topCard?.querySelector('h1, h2')?.innerText?.trim() || null;

  // About — full bio text
  const about = sectionByHeading('About')?.innerText?.replace(/^About\s*/i, '').trim() || null;

  // Activity — first 3 post bodies
  const actSection = sectionByHeading('Activity');
  const activityPosts = [];
  if (actSection) {
    const items = actSection.querySelectorAll('li');
    [...items].slice(0, 3).forEach(item => {
      activityPosts.push(item.innerText.replace(/\n+/g, ' | ').trim());
    });
  }

  // Headline — extract from first activity post header
  // Format: "NAME | • 3rd+ | HEADLINE | Xd •  | <body>"
  let headline = null;
  if (activityPosts[0]) {
    const segments = activityPosts[0].split('|').map(s => s.trim()).filter(s => s);
    // Skip name (segment 0) and connection-degree marker, find the role-like string
    headline = segments.find(s => s.length > 10 && s !== name && !/^(\d+[dwmoy]\s)|(•)|(reposted)/i.test(s)) || null;
  }

  return { name, headline, about, activityPosts };
}
```

**Returns:** `{name, headline, about, activityPosts: [string, string, string]}`

**Notes:**
- Experience section has 0 `<li>` items in current LinkedIn UI — skipped intentionally. About + Activity is sufficient enrichment.
- LinkedIn anchor IDs are non-semantic icon names (`company-accent-4`, `add-small`) — never select by anchor ID, always select by `<h2>` heading text.

---

## Sample engagers from the demo post

### Sample — likely score 10 (Virio team easter eggs)
- **Eric Lay** — `linkedin.com/in/ericlay-virio` — Founder/CEO @ Virio
- **Jon Gillon** — `linkedin.com/in/jongillon` — Head of Startups @ Virio

### Sample — likely score 8-9 (substantive engagement)
- **Prashant Raj** — `linkedin.com/in/prashant-raj19` — "Executive Influence Systems for Tech Leaders" — content/coaching service
  - Comment: *"The 'warm outbound' section is underrated…"* (substantive, on-thesis)
  - Note: high engagement quality but content-space peer, not vertical SaaS buyer → composite ~8

### Sample — likely score 5-6 (medium ICP, generic engagement)
- **Markiian Bobyliak** — `linkedin.com/in/markiian-bobyliak` — Founder @ Supermega.design (design agency)
  - Comment: *"Would love to close deals like you do. Content!"*

### Sample — likely score 2-4 (one-word "content" replies)
- **Christian Levan, Nick Tarmossin, Connor Simpson, Andy Guo, Wilman Chan, Anthony Uyende, Dmitry Lipkin, David Frankle, Phathit, Umar S, Harshal Suralkar, Hayden Chen, Yash Jain, Anson Lin, Sanaa Elkhas** — all wrote one-word "content" or "Content" (CTA-gated download replies; engagement signal weak even if some have ICP-fit profiles)

### Insight for scoring prompt
The **substantive commenters** in this dataset are mostly **content-space peers** (coaches, agencies, content creators), NOT vertical SaaS buyers. The **vertical-SaaS-fit ICPs** are mostly in the "content" one-word commenter pool. The scoring needs both axes to surface the right top 3:
- Profile ICP fit (job/company/vertical)
- Engagement quality (substantive vs one-word)

A clean composite: ICP score × engagement multiplier.

---

## Notes
- LinkedIn DOM drifts. Rebuild within 48 hours of recording the Loom.
- Selectors are throwaway, hard-coded for one post, one session.
- The aria-label apostrophe character class `[''‘’`]` covers all four common variants (straight, left curly, right curly, backtick) — keep this in production.
