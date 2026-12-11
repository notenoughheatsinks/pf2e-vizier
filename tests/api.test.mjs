// Run with: node tests/api.test.mjs
// Checks the Claude API request: strict tool schema, and forced → auto tool_choice fallback
// for models that reject a forced tool (Sonnet 5.5, Opus 5.5).
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
const ADVISOR = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "advisor.js");

globalThis.Hooks = { once(){}, on(){} };
globalThis.CONST = { TOKEN_DISPOSITIONS: { HOSTILE:-1, FRIENDLY:1 } };
globalThis.foundry = { applications: { api: { ApplicationV2: class {} } }, utils: { deepClone: (o)=>JSON.parse(JSON.stringify(o)) } };
const settings = { apiKey: "k", model: "claude-haiku-5-5" };
globalThis.game = { settings: { get: (m, k) => settings[k] } };

const plan = { intent: "Smash", steps: [{ actions: 1, kind: "other", what: "Roar" }], reasoning: "r", morale: "press the attack", narration: "n" };
const calls = [];
let behaviour = "accept-forced"; // or "reject-forced", "other-400", "no-tool-max-tokens"
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push(body);
  const forced = body.tool_choice?.type === "tool" || body.tool_choice?.type === "any";
  const json = (status, data) => ({ ok: status < 300, status, json: async () => data });
  if (behaviour === "reject-forced" && forced) return json(400, { error: { message: 'tool_choice: type "tool" and "any" are not supported for this model.' } });
  if (behaviour === "other-400") return json(400, { error: { message: "messages: text content blocks must be non-empty" } });
  if (behaviour === "no-tool-max-tokens") return json(200, { content: [{ type: "thinking", thinking: "..." }], stop_reason: "max_tokens" });
  return json(200, { content: [{ type: "thinking", thinking: "hmm" }, { type: "tool_use", name: "propose_turn", input: plan }], stop_reason: "tool_use" });
};

const src = readFileSync(ADVISOR, "utf8") + "\nexport { askClaude, PROPOSE_TURN_TOOL };";
const TMP = join(tmpdir(), "advisor_api_test.mjs"); writeFileSync(TMP, src);
const m = await import(pathToFileURL(TMP).href);
let ok = true; const check = (label, cond) => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); ok &&= !!cond; };

console.log("== Strict tool schema ==");
const objects = [];
(function walk(node) {
  if (!node || typeof node !== "object") return;
  if (node.type === "object") objects.push(node);
  for (const v of Object.values(node)) walk(v);
})(m.PROPOSE_TURN_TOOL.input_schema);
check("tool is strict", m.PROPOSE_TURN_TOOL.strict === true);
check("every object sets additionalProperties: false", objects.length >= 2 && objects.every((o) => o.additionalProperties === false));
check("no minimum/maximum (unsupported in strict schemas)", !JSON.stringify(m.PROPOSE_TURN_TOOL).match(/"(minimum|maximum|minLength|maxLength)"/));
const optional = objects.reduce((n, o) => n + Object.keys(o.properties).filter((k) => !(o.required ?? []).includes(k)).length, 0);
check(`optional properties within the 24 limit (${optional})`, optional <= 24);

console.log("== Haiku: forced tool accepted ==");
let result = await m.askClaude("situation", {});
check("one call, forced tool_choice", calls.length === 1 && calls[0].tool_choice.type === "tool");
check("thinking blocks are skipped; plan comes from the tool call", result.intent === "Smash");
check("max_tokens leaves room for thinking", calls[0].max_tokens >= 4000);

console.log("== Sonnet 5.5: forced tool rejected ==");
calls.length = 0; behaviour = "reject-forced"; settings.model = "claude-sonnet-5-5";
result = await m.askClaude("situation", {});
check("retries with tool_choice auto after the 400", calls.length === 2 && calls[1].tool_choice.type === "auto");
check("the retry tells Claude to call the tool", calls[1].messages[0].content.endsWith("Answer by calling the propose_turn tool."));
check("plan returned", result.intent === "Smash");
calls.length = 0;
await m.askClaude("situation", {});
check("next request goes straight to auto (remembered)", calls.length === 1 && calls[0].tool_choice.type === "auto");
calls.length = 0; settings.model = "claude-haiku-5-5"; behaviour = "accept-forced";
await m.askClaude("situation", {});
check("other models still get the forced call", calls[0].tool_choice.type === "tool");

console.log("== Errors ==");
behaviour = "other-400"; settings.model = "claude-opus-5-5"; calls.length = 0;
let err = await m.askClaude("situation", {}).catch((e) => e);
check("an unrelated 400 is reported, not retried", calls.length === 1 && err.message.includes("non-empty"));
behaviour = "no-tool-max-tokens"; settings.model = "claude-haiku-5-5";
err = await m.askClaude("situation", {}).catch((e) => e);
check("running out of tokens gives a plain-language error", err.message.includes("ran out of room"));

console.log(ok ? "\nALL PASS" : "\nSOME FAILED");
if (!ok) process.exitCode = 1;
