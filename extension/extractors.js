// Extractors copied verbatim from selectors.md (validated 2026-05-04).
// extractCommenters runs in the content-script context (post page).
// extractProfile runs via chrome.scripting.executeScript in hidden tabs.
//
// Both functions are pure DOM reads and are exposed on window for the
// content script and as plain functions for chrome.scripting.executeScript
// (which serializes the function source, not the global reference).

function extractCommenters(postAuthorUrl) {
  const POST_AUTHOR = (postAuthorUrl || "").replace(/\/$/, "").replace(/\?.*$/, "");

  const articles = document.querySelectorAll("article.comments-comment-entity");
  const seen = new Set();
  const out = [];

  articles.forEach((article) => {
    const link = article.querySelector(
      'div.comments-comment-meta__actor a[href*="/in/"]'
    );
    if (!link) return;

    const profileUrl = link.href.replace(/\/$/, "").replace(/\?.*$/, "");
    if (profileUrl === POST_AUTHOR || seen.has(profileUrl)) return;
    seen.add(profileUrl);

    const ariaLabel = link.getAttribute("aria-label") || "";
    const stripped = ariaLabel.replace(/^View /, "").trim();
    const authorName = stripped.split(/['‘’`]s\s/)[0] || null;

    const bodyEl =
      article.querySelector('[class*="main-content"]') ||
      article.querySelector('span[dir="ltr"]');
    const commentText = bodyEl?.innerText?.trim() || null;

    out.push({ profileUrl, authorName, commentText });
  });

  return out;
}


function extractProfile() {
  function sectionByHeading(text) {
    const sections = document.querySelectorAll("section");
    for (const s of sections) {
      const h = s.querySelector("h2");
      if (h?.innerText?.toLowerCase().includes(text.toLowerCase())) return s;
    }
    return null;
  }

  let topCard = null;
  for (const s of document.querySelectorAll("section")) {
    if (s.querySelector('[id="person-medium"]')) {
      topCard = s;
      break;
    }
  }
  const name = topCard?.querySelector("h1, h2")?.innerText?.trim() || null;

  const about =
    sectionByHeading("About")?.innerText?.replace(/^About\s*/i, "").trim() ||
    null;

  const actSection = sectionByHeading("Activity");
  const activityPosts = [];
  if (actSection) {
    const items = actSection.querySelectorAll("li");
    [...items].slice(0, 3).forEach((item) => {
      activityPosts.push(item.innerText.replace(/\n+/g, " | ").trim());
    });
  }

  // Activity posts include both original posts and reposts. Reposts fundamentally
  // contain someone else's metadata, not the reposter's, so we skip them entirely.
  // If all activity is reposts (common for low-volume posters), headline stays null
  // and the panel renders without a subheadline rather than showing wrong data.
  let headline = null;
  for (const post of activityPosts) {
    if (!post) continue;
    if (/reposted this/i.test(post)) continue;
    const segments = post
      .split("|")
      .map((s) => s.trim())
      .filter((s) => s);
    const found = segments.find(
      (s) =>
        s.length > 10 &&
        s !== name &&
        !/^(\d+[dwmoy]\s)|(•)|(reposted)/i.test(s) &&
        !/^(visit my website|see all activity|view profile|view full profile)$/i.test(
          s
        )
    );
    if (found) {
      headline = found;
      break;
    }
  }

  return { name, headline, about, activityPosts };
}


// Expose on the page-script global for content.js to use directly.
// background.js uses extractProfile via chrome.scripting.executeScript with
// `func: extractProfile` — that path serializes the function source, so
// global exposure isn't required for it.
self.WarmOutbound = self.WarmOutbound || {};
self.WarmOutbound.extractCommenters = extractCommenters;
self.WarmOutbound.extractProfile = extractProfile;
