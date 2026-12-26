// Model routes. Free models first come, first served inside each route; adapted from the Week 2 harness (src/infra.mjs there).
import { env, sleep } from "./infra.mjs";

const GEM = (model, price, extra = {}) => ({ provider: "gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", key: env.GEMINI_API_KEY, model, price, json: true, extra });
const NV = (model, price) => ({ provider: "nvidia", url: "https://integrate.api.nvidia.com/v1/chat/completions", key: env.NVIDIA_API_KEY, model, price, extra: { chat_template_kwargs: { enable_thinking: false } } });
const lite = GEM("gemini-3.1-flash-lite", [0.25e-6, 1.5e-6]), lite35 = GEM("gemini-3.5-flash-lite", [0.3e-6, 2e-6], { reasoning_effort: "low" });
const nemo = NV("nvidia/nemotron-3.5-lightning-30b-a3b", [0.05e-6, 0.16e-6]), qwen = NV("qwen/qwen4-35b-a3b", [0.1e-6, 0.4e-6]), laguna = NV("poolside/laguna-xs-2.1", [0.1e-6, 0.4e-6]), big = NV("nvidia/nemotron-3.5-super-vl-120b-a12b", [0.2e-6, 0.8e-6]);
// Groq's free tier, read from its console on 26 December 2026: 10 calls and 8,000 tokens a minute, 100 calls and 200,000 tokens a day. A backup writer, no more.
const oss = { provider: "groq", url: "https://api.groq.com/openai/v1/chat/completions", key: env.GROQ_API_KEY, model: "openai/gpt-oss-120b", price: [0, 0], json: true, extra: { reasoning_effort: "low" }, limit: { rpm: 10, tpm: 8000 } };
// Free tiers only. Gemini writes best; when its daily limit is reached the next one writes. On 26 December 2026 qwen and laguna gave no answer within a minute, so they are asked last; after a timeout it is put last for fifteen minutes.
// The checkers come from two providers: on 26 December 2026 one of them stopped answering for minutes.
// The checker never starts on the writer's model or its family: callModel puts the writer's family last when it is told who wrote.
export const ROUTES = { fast: [laguna, nemo, qwen], writer: [lite, lite35, oss, big, laguna, qwen], checker: [big, nemo, oss, laguna, qwen] };
export const family = model => /gemini|nemotron|qwen|laguna|gpt-oss/.exec(model ?? "")?.[0] ?? model;

const spent = new Map(), turns = new Map(), slow = new Map();
async function turn(model) { // NVIDIA allows about 40 calls a minute for one model
  const t = turns.get(model) ?? []; turns.set(model, t);
  for (;;) { while (t.length && t[0] < Date.now() - 60000) t.shift(); if (t.length < 32) { t.push(Date.now()); return; } await sleep(500); }
}
/** A provider with a small limit per minute is passed over while it is full: the next model answers at once, instead of everybody waiting. */
function room(p, tokens) {
  const t = (turns.get(p.model) ?? []).filter(x => x.at > Date.now() - 60000); turns.set(p.model, t);
  if (t.length >= p.limit.rpm || t.reduce((a, x) => a + x.tokens, 0) + tokens > p.limit.tpm) return false; t.push({ at: Date.now(), tokens }); return true;
}
/** A mail has to be answered within two minutes: while another model is left to ask, a slow one gets 12 seconds. */
export const waitFor = (round, last) => last ? 25000 : 12000;
/** After this long no further model is asked: the desk goes on without an answer instead of holding up the next mail. */
const LIMIT = 75000;
/** One JSON answer. Returns { parsed, content, model, tokens_in, tokens_out, cost_usd, ms, failed: [...] }; parsed is null when no model answered. */
export async function callModel({ route, system, user, max_tokens, temperature = 0.3, wrote = null, avoid = null }) {
  const failed = [], after = p => (avoid?.test(p.model) ? 4 : 0) + (wrote && family(p.model) === family(wrote) ? 2 : 0) + (slow.get(p.model) > Date.now() ? 1 : 0);
  const began = Date.now(), late = () => Date.now() - began > LIMIT;
  for (let round = 0; round < 3 && !late(); round++) {
    const chain = ROUTES[route].filter(p => p.key && !(spent.get(p.model) > Date.now())).sort((a, b) => after(a) - after(b));
    for (const p of chain) {
      if (late()) break;
      if (p.limit && !room(p, Math.ceil((system.length + user.length) / 4) + max_tokens)) continue;
      if (p.provider === "nvidia") await turn(p.model);
      const t0 = Date.now();
      try {
        const r = await fetch(p.url, { method: "POST", signal: AbortSignal.timeout(waitFor(round, p === chain.at(-1))), headers: { Authorization: `Bearer ${p.key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model: p.model, temperature, max_tokens, ...(p.json ? { response_format: { type: "json_object" } } : {}), ...p.extra, messages: [{ role: "system", content: system }, { role: "user", content: user }] }) });
        const text = await r.text();
        if (!r.ok) { if (r.status === 429 && /per ?day/i.test(text)) spent.set(p.model, Date.now() + 30 * 60e3); /* tried again every half hour: the day ends at the provider's midnight, not ours */ failed.push({ model: p.model, why: `http ${r.status}`, ms: Date.now() - t0 }); continue; }
        const j = JSON.parse(text), content = j.choices?.[0]?.message?.content ?? "", u = j.usage ?? {}, m = content.match(/\{[\s\S]*\}/);
        const cost = { tokens_in: u.prompt_tokens ?? 0, tokens_out: u.completion_tokens ?? 0, cost_usd: (u.prompt_tokens ?? 0) * p.price[0] + (u.completion_tokens ?? 0) * p.price[1], ms: Date.now() - t0 };
        let parsed = null; try { parsed = m ? JSON.parse(m[0]) : null; } catch {}
        if (!parsed) { failed.push({ model: p.model, why: "not JSON", ...cost }); continue; }
        return { parsed, content, model: p.model, ...cost, failed };
      } catch (e) { if (e.name === "TimeoutError") slow.set(p.model, Date.now() + 900000); failed.push({ model: p.model, why: e.name, ms: Date.now() - t0 }); }
    }
    if (!late()) await sleep(3000 * 2 ** round);
  }
  return { parsed: null, failed };
}
