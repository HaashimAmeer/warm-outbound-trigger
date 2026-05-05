// Content script — runs on every https://www.linkedin.com/posts/* page.
// Responsibilities:
//   1. Inject a "Score Engagers" launcher button near the comments
//   2. Mount a Shadow DOM panel host for the side panel UI
//   3. On click: extract commenters, ask background.js to enrich + score,
//      stream progress and final TOP_3 into the panel.
//
// All UI lives in the Shadow DOM so LinkedIn's stylesheet can't touch it.

(function () {
  "use strict";

  const PANEL_HOST_ID = "virio-warm-panel-host";
  const BUTTON_ID = "virio-warm-launch-btn";

  const POST_AUTHOR_URL = derivePostAuthorUrl();

  // Inject button + mount panel host once
  ensureButton();
  ensurePanelHost();

  // Re-attach when LinkedIn re-renders (SPA navigation, infinite scroll)
  const observer = new MutationObserver(() => {
    ensureButton();
    ensurePanelHost();
  });
  observer.observe(document.body, { childList: true, subtree: true });


  function derivePostAuthorUrl() {
    // LinkedIn post URLs look like:
    //   https://www.linkedin.com/posts/<slug>_<dashed-title>-activity-<id>-<frag>
    // The <slug> matches the author's /in/<slug>.
    const match = location.pathname.match(/^\/posts\/([^_/]+)/);
    return match ? `https://www.linkedin.com/in/${match[1]}` : "";
  }


  function ensureButton() {
    if (document.getElementById(BUTTON_ID)) return;

    // Anchor near the comments header. The exact selector drifts across
    // LinkedIn rebuilds; we walk a small set of known anchors and fall
    // back to body insertion (button stays floating).
    const anchor =
      document.querySelector(".comments-comments-list") ||
      document.querySelector(".comments-comment-list") ||
      document.querySelector('[class*="comments-comment-list"]') ||
      document.querySelector('[class*="comments-list"]');

    const btn = document.createElement("button");
    btn.id = BUTTON_ID;
    btn.type = "button";
    btn.textContent = "Score Engagers";
    Object.assign(btn.style, {
      position: anchor ? "static" : "fixed",
      top: anchor ? "auto" : "120px",
      right: anchor ? "auto" : "24px",
      zIndex: "2147483000",
      padding: "10px 16px",
      margin: "12px 0",
      borderRadius: "999px",
      border: "none",
      background: "#0a66c2",
      color: "#fff",
      fontWeight: "600",
      fontSize: "14px",
      cursor: "pointer",
      boxShadow: "0 2px 8px rgba(0,0,0,0.15)",
    });
    btn.addEventListener("click", onLaunch);

    if (anchor && anchor.parentElement) {
      anchor.parentElement.insertBefore(btn, anchor);
    } else {
      document.body.appendChild(btn);
    }
  }


  function ensurePanelHost() {
    if (document.getElementById(PANEL_HOST_ID)) return;

    const host = document.createElement("div");
    host.id = PANEL_HOST_ID;
    Object.assign(host.style, {
      position: "fixed",
      top: "0",
      right: "0",
      width: "0",  // collapsed until launch
      height: "100vh",
      zIndex: "2147483000",
      pointerEvents: "none",
    });
    document.body.appendChild(host);

    const shadow = host.attachShadow({ mode: "open" });

    // Inject panel.css (loaded via web_accessible_resources)
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = chrome.runtime.getURL("panel.css");
    shadow.appendChild(link);

    const root = document.createElement("div");
    root.className = "panel-root";
    shadow.appendChild(root);

    // panel.js (loaded as content script before content.js) defines window.WarmPanel
    if (self.WarmPanel) {
      self.WarmPanel.attach(root);
    } else {
      console.warn("[VirioWarm] WarmPanel not loaded yet — check manifest order");
    }
  }


  function openPanel() {
    const host = document.getElementById(PANEL_HOST_ID);
    if (host) {
      host.style.width = "380px";
      host.style.pointerEvents = "auto";
    }
  }


  async function onLaunch() {
    openPanel();
    self.WarmPanel?.setState({
      stage: "extracting",
      message: "Extracting commenters from this post...",
    });

    const fn = self.WarmOutbound?.extractCommenters;
    if (!fn) {
      self.WarmPanel?.setState({
        stage: "error",
        message:
          "Extractors didn't load. Check the extension console for load errors.",
      });
      return;
    }

    const engagers = fn(POST_AUTHOR_URL);
    if (!engagers || engagers.length === 0) {
      self.WarmPanel?.setState({
        stage: "error",
        message:
          "No commenters found. Make sure all comments are loaded (click 'Show more comments').",
      });
      return;
    }

    self.WarmPanel?.setState({
      stage: "starting",
      total: engagers.length,
      message: `Found ${engagers.length} engagers. Enriching profiles...`,
    });

    chrome.runtime.sendMessage(
      { type: "SCORE_BATCH", engagers, postAuthorUrl: POST_AUTHOR_URL },
      (ack) => {
        if (chrome.runtime.lastError) {
          self.WarmPanel?.setState({
            stage: "error",
            message: `Background worker error: ${chrome.runtime.lastError.message}`,
          });
        }
      }
    );
  }


  // Stream messages from background.js into the panel
  chrome.runtime.onMessage.addListener((msg) => {
    if (!self.WarmPanel) return;

    switch (msg.type) {
      case "PROGRESS":
        self.WarmPanel.setState({
          stage: msg.stage,
          i: msg.i,
          total: msg.total,
          message: msg.message,
        });
        break;
      case "PARTIAL_SCORE":
        self.WarmPanel.addPartialScore(msg.engager, msg.score);
        break;
      case "TOP_3":
        self.WarmPanel.setState({ stage: "done", top: msg.items });
        break;
      case "OPENER_REGENERATED":
        self.WarmPanel.replaceOpener(msg.profileUrl, msg.opener);
        break;
      case "ERROR":
        self.WarmPanel.setState({ stage: "error", message: msg.message });
        break;
    }
  });
})();
