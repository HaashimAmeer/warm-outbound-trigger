// Hand-rolled Anthropic Messages-API client for MV3 service workers.
//
// The official Node SDK pulls in Node-only globals and won't run in MV3.
// This is the minimal surface we need:
//   - POST /v1/messages
//   - cache_control: ephemeral on a system text block
//   - tool_use for structured output (force via tool_choice)
//   - usage logging so cache hits are observable
//
// API key lookup: chrome.storage.local.get('anthropicKey'). Stored once on
// first run via the prompt in background.js / a future options page.

const API_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";


export async function getApiKey() {
  return new Promise((resolve) => {
    chrome.storage.local.get(["anthropicKey"], (res) => {
      resolve(res?.anthropicKey || null);
    });
  });
}


export async function setApiKey(key) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ anthropicKey: key }, resolve);
  });
}


/**
 * Call Claude Messages API with a single cached system block, force a
 * specific tool, and return the parsed tool input plus usage metadata.
 *
 * @param {object} opts
 * @param {string} opts.model
 * @param {string} opts.systemText  - cached text block
 * @param {object} opts.tool        - full tool definition
 * @param {string} opts.userMessage
 * @param {number} [opts.maxTokens=400]
 * @returns {Promise<{toolInput: object, usage: object}>}
 */
export async function callTool({
  model,
  systemText,
  tool,
  userMessage,
  maxTokens = 400,
}) {
  const apiKey = await getApiKey();
  if (!apiKey) {
    throw new Error(
      "Anthropic API key not set. Set it in extension storage (see background.js setup flow)."
    );
  }

  const body = {
    model,
    max_tokens: maxTokens,
    system: [
      {
        type: "text",
        text: systemText,
        cache_control: { type: "ephemeral" },
      },
    ],
    tools: [tool],
    tool_choice: { type: "tool", name: tool.name },
    messages: [{ role: "user", content: userMessage }],
  };

  let response;
  try {
    response = await fetch(API_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
        // CORS preflight — allow MV3 service worker calls
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(`Network error calling Anthropic: ${e.message}`);
  }

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Anthropic ${response.status}: ${text.slice(0, 500)}`);
  }

  const data = await response.json();

  // Find the tool_use block matching the requested tool
  const toolBlock = (data.content || []).find(
    (b) => b.type === "tool_use" && b.name === tool.name
  );
  if (!toolBlock) {
    const types = (data.content || []).map((b) => b.type).join(",");
    throw new Error(
      `Model did not call ${tool.name}; got block types: [${types}]`
    );
  }

  return { toolInput: toolBlock.input, usage: data.usage };
}


export function logUsage(stage, usage) {
  const creation = usage?.cache_creation_input_tokens ?? 0;
  const read = usage?.cache_read_input_tokens ?? 0;
  console.log(
    `[VirioWarm:${stage}] input=${usage?.input_tokens} output=${usage?.output_tokens} cache_creation=${creation} cache_read=${read}`
  );
}
