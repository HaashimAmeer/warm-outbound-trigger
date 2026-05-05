// MV3 service worker.
//
// Pipeline (triggered by SCORE_BATCH from content.js):
//   1. Pre-select up to 15 engagers by heuristic (length + Virio team allowlist)
//   2. Enrich each via hidden tab + chrome.scripting.executeScript
//   3. Score serially through Anthropic (cache hits expected on calls 2+)
//   4. Rank top 3 by composite, draft openers in parallel
//   5. Stream PROGRESS / PARTIAL_SCORE / TOP_3 back to the content script

import { callTool, logUsage, setApiKey } from "./anthropic.js";
import {
  MODEL,
  OPENER_SYSTEM,
  SCORING_SYSTEM,
  SUBMIT_OPENER_TOOL,
  SUBMIT_SCORE_TOOL,
  buildOpenerUserMessage,
  buildScoringUserMessage,
} from "./prompts.js";


const TOP_PRESELECT = 15;
const PROFILE_THROTTLE_MS = 500;
const PROFILE_TIMEOUT_MS = 10_000;


// Virio team allowlist — these always make the pre-selected enrichment cohort
// even if their comment is short. Easter-egg signal in the demo.
const VIRIO_TEAM_ALLOWLIST = new Set([
  "https://www.linkedin.com/in/ericlay-virio",
  "https://www.linkedin.com/in/jongillon",
  "https://www.linkedin.com/in/jeremyro",
  "https://www.linkedin.com/in/balikarishma",
  "https://www.linkedin.com/in/gracelee5332",
]);


function isVirioTeamMember(engager) {
  if (!engager) return false;
  if (VIRIO_TEAM_ALLOWLIST.has(engager.profileUrl)) return true;
  const headline = (engager.headline || "").toLowerCase();
  // Catches "Founding Growth @ Virio", "Graphic Designer & SMM @ Virio", etc.
  return /\bvirio\b/.test(headline);
}


// Per-tab state for in-flight pipelines (so REGENERATE_OPENER can find context).
const pipelines = new Map();


chrome.runtime.onInstalled.addListener(() => {
  // First-run hook for an options page would go here. For now the API key
  // is set via console: `await chrome.storage.local.set({anthropicKey:'sk-...'})`.
  console.log("[VirioWarm] installed");
});


chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "SCORE_BATCH") {
    runPipeline(sender.tab?.id, msg.engagers, msg.postAuthorUrl).catch((e) => {
      console.error("[VirioWarm] pipeline error", e);
      sendToTab(sender.tab?.id, { type: "ERROR", message: String(e.message || e) });
    });
    sendResponse({ ok: true });
    return true;
  }

  if (msg?.type === "SET_KEY") {
    setApiKey(msg.key).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg?.type === "REGENERATE_OPENER") {
    const ctx = pipelines.get(sender.tab?.id);
    const item = ctx?.top?.find((t) => t.engager.profileUrl === msg.profileUrl);
    if (!item) {
      sendResponse({ ok: false, error: "engager not found" });
      return true;
    }
    draftOpener(item.engager, item.score, ctx.postAuthor)
      .then((opener) => {
        item.opener = opener;
        sendToTab(sender.tab?.id, {
          type: "OPENER_REGENERATED",
          profileUrl: msg.profileUrl,
          opener,
        });
        sendResponse({ ok: true });
      })
      .catch((e) =>
        sendToTab(sender.tab?.id, { type: "ERROR", message: String(e.message || e) })
      );
    return true;
  }

  return false;
});


function sendToTab(tabId, message) {
  if (!tabId) return;
  chrome.tabs.sendMessage(tabId, message).catch(() => {
    // Content script may be gone (tab closed); fine to swallow
  });
}


async function runPipeline(tabId, rawEngagers, postAuthorUrl) {
  if (!tabId) throw new Error("missing tabId");

  const postAuthor = derivePostAuthorLabel(postAuthorUrl);
  const postTopic = "Q1 update: $592k closed-won ARR via content-led outbound";

  // Pre-select
  const preselected = preselect(rawEngagers, TOP_PRESELECT);
  sendToTab(tabId, {
    type: "PROGRESS",
    stage: "enriching",
    i: 0,
    total: preselected.length,
    message: `Enriching ${preselected.length} profiles...`,
  });

  // Enrich
  const enriched = [];
  for (let i = 0; i < preselected.length; i++) {
    const engager = preselected[i];
    try {
      const profile = await enrichProfile(engager.profileUrl);
      Object.assign(engager, profile);
    } catch (e) {
      console.warn(
        `[VirioWarm] enrich failed for ${engager.profileUrl}: ${e.message}`
      );
      // Keep going with whatever post-page data we have
    }
    enriched.push(engager);
    sendToTab(tabId, {
      type: "PROGRESS",
      stage: "enriching",
      i: i + 1,
      total: preselected.length,
      message: `Enriched ${i + 1} of ${preselected.length}`,
    });
    if (i < preselected.length - 1) {
      await sleep(PROFILE_THROTTLE_MS);
    }
  }

  // Score serially so the cache_creation -> cache_read sequence is clean
  sendToTab(tabId, {
    type: "PROGRESS",
    stage: "scoring",
    i: 0,
    total: enriched.length,
    message: "Scoring engagers...",
  });

  const scored = [];
  for (let i = 0; i < enriched.length; i++) {
    const engager = enriched[i];
    try {
      const score = await scoreEngager(engager, postAuthor, postTopic);
      scored.push({ engager, score });
      sendToTab(tabId, { type: "PARTIAL_SCORE", engager, score });
    } catch (e) {
      console.error(`[VirioWarm] score failed for ${engager.profileUrl}`, e);
    }
    sendToTab(tabId, {
      type: "PROGRESS",
      stage: "scoring",
      i: i + 1,
      total: enriched.length,
      message: `Scored ${i + 1} of ${enriched.length}`,
    });
  }

  // Rank — filter out Virio team members. They're useful internal-engagement
  // signal (still visible in the All-15 panel section) but they're not DM
  // targets. Surfacing your CTO that he should DM his own colleagues is the
  // wrong product framing.
  const top = scored
    .slice()
    .filter(({ engager }) => !isVirioTeamMember(engager))
    .sort(
      (a, b) =>
        b.score.composite_score - a.score.composite_score ||
        b.score.engagement_quality_score - a.score.engagement_quality_score
    )
    .slice(0, 3);

  sendToTab(tabId, {
    type: "PROGRESS",
    stage: "drafting",
    i: 0,
    total: top.length,
    message: "Drafting openers for top 3...",
  });

  // Draft openers in parallel — opener prompt has its own cache breakpoint
  const drafted = await Promise.all(
    top.map(async ({ engager, score }) => {
      const opener = await draftOpener(engager, score, postAuthor);
      return { engager, score, opener };
    })
  );

  pipelines.set(tabId, { top: drafted, postAuthor });

  sendToTab(tabId, { type: "TOP_3", items: drafted });
}


function preselect(engagers, n) {
  const allowlistHits = engagers.filter((e) =>
    VIRIO_TEAM_ALLOWLIST.has(e.profileUrl)
  );
  const others = engagers.filter(
    (e) => !VIRIO_TEAM_ALLOWLIST.has(e.profileUrl)
  );

  // Sort non-allowlist by comment length desc — proxy for substance.
  others.sort(
    (a, b) =>
      (b.commentText?.length || 0) - (a.commentText?.length || 0)
  );

  const out = [...allowlistHits];
  for (const e of others) {
    if (out.length >= n) break;
    if (!out.find((x) => x.profileUrl === e.profileUrl)) out.push(e);
  }
  return out;
}


async function enrichProfile(profileUrl) {
  // Open hidden tab, wait for load, run extractProfile, close tab.
  return new Promise(async (resolve, reject) => {
    let tabId = null;
    let done = false;
    const timeout = setTimeout(() => {
      if (done) return;
      done = true;
      cleanup();
      reject(new Error("profile enrichment timeout"));
    }, PROFILE_TIMEOUT_MS);

    function cleanup() {
      try {
        if (tabId) chrome.tabs.remove(tabId);
      } catch (_) {}
      chrome.tabs.onUpdated.removeListener(listener);
    }

    async function listener(updatedTabId, info) {
      if (updatedTabId !== tabId || info.status !== "complete") return;
      try {
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId },
          func: async function () {
            // Inlined extractProfile with polling — `status === "complete"`
            // fires before LinkedIn's SPA finishes XHR-loading profile data,
            // so we poll up to 8s for the markers we need.
            function tryExtract() {
              function sectionByHeading(text) {
                const sections = document.querySelectorAll("section");
                for (const s of sections) {
                  const h = s.querySelector("h2");
                  if (h?.innerText?.toLowerCase().includes(text.toLowerCase()))
                    return s;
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
              const name =
                topCard?.querySelector("h1, h2")?.innerText?.trim() || null;
              const about =
                sectionByHeading("About")
                  ?.innerText?.replace(/^About\s*/i, "")
                  .trim() || null;
              const actSection = sectionByHeading("Activity");
              const activityPosts = [];
              if (actSection) {
                const items = actSection.querySelectorAll("li");
                [...items].slice(0, 3).forEach((item) => {
                  activityPosts.push(
                    item.innerText.replace(/\n+/g, " | ").trim()
                  );
                });
              }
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

            // We have "enough" data when the top card has rendered AND
            // either an About section or at least one activity post is present.
            // Auth-walled or set-to-private profiles never get more than the
            // top card, so accept name-only after the timeout.
            function isReady(r) {
              return (
                r.name &&
                (r.about || (r.activityPosts && r.activityPosts.length > 0))
              );
            }

            const start = Date.now();
            const TIMEOUT_MS = 8000;
            const POLL_MS = 400;
            while (true) {
              const r = tryExtract();
              if (isReady(r)) return r;
              if (Date.now() - start > TIMEOUT_MS) return r;
              await new Promise((res) => setTimeout(res, POLL_MS));
            }
          },
        });

        if (done) return;
        done = true;
        clearTimeout(timeout);
        cleanup();
        resolve(result || {});
      } catch (e) {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        cleanup();
        reject(e);
      }
    }

    try {
      const tab = await chrome.tabs.create({ url: profileUrl, active: false });
      tabId = tab.id;
      chrome.tabs.onUpdated.addListener(listener);
    } catch (e) {
      clearTimeout(timeout);
      reject(e);
    }
  });
}


async function scoreEngager(engager, postAuthor, postTopic) {
  const userMessage = buildScoringUserMessage(engager, postAuthor, postTopic);
  const { toolInput, usage } = await callTool({
    model: MODEL,
    systemText: SCORING_SYSTEM,
    tool: SUBMIT_SCORE_TOOL,
    userMessage,
    maxTokens: 400,
  });
  logUsage(`score:${engager.authorName || engager.profileUrl}`, usage);
  return toolInput;
}


async function draftOpener(engager, score, postAuthor) {
  const userMessage = buildOpenerUserMessage(engager, score, postAuthor);
  const { toolInput, usage } = await callTool({
    model: MODEL,
    systemText: OPENER_SYSTEM,
    tool: SUBMIT_OPENER_TOOL,
    userMessage,
    maxTokens: 300,
  });
  logUsage(`opener:${engager.authorName || engager.profileUrl}`, usage);
  return toolInput;
}


function derivePostAuthorLabel(profileUrl) {
  const slug = profileUrl?.split("/in/")[1]?.replace(/\/$/, "") || "Virio team";
  // Hard-code the demo target's name for nicer prompts; fall back to slug.
  if (slug.includes("jeremyro")) return "Jeremy Ro, Virio team";
  if (slug.includes("ericlay")) return "Eric Lay, Virio CEO";
  return `${slug}, Virio team`;
}


function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
