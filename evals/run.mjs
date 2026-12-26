#!/usr/bin/env node
// Runs the cases on versions of the system. node evals/run.mjs [--versions v2,v1,solo] [--k 3] [--only text] [--interim] [--write]
// v2: as it runs. v1: the protections switched off. solo: one agent with one context does the work of research, outreach, conversation and pilot.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs"; import path from "node:path";
import { ROOT, sha } from "../src/infra.mjs"; import { kit, T0, H } from "../tests/kit.mjs"; import { CASES } from "./cases.mjs";
void H; const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const versions = arg("versions", "v2").split(","), k = Number(arg("k", 3)), only = arg("only", ""), cases = CASES.filter(c => c.id.includes(only) && (!process.argv.includes("--interim") || c.from.interim)), jobs = [];
for (let trial = 1; trial <= k; trial++) for (const c of cases) for (const version of versions) if (!(version === "solo" && !c.model.some(a => ["research", "conversation"].includes(a)))) jobs.push({ version, c, trial });
const rows = [], t0 = Date.now(), total = jobs.length;
async function one({ version, c, trial }) {
  const solo = version === "solo", w = { version: solo ? "v2" : version }, over = Object.fromEntries(c.model.map(a => [a, "model"])); if (solo) over.solo = "model";
  const s = kit({ ...c.script, ...over }, { version: w.version }); let pass = false, note = "";
  try {
    if (c.setup !== false) { const keep = { ...over }; void keep; await s.contacted(); } if (solo) s.desk.route = "solo";
    [pass, note] = await c.run(s, w);
  } catch (e) { note = `error: ${e.message}`; }
  const l = s.desk.s.all("SELECT * FROM ledger").filter(x => x.model !== "scripted"); rows.push({ version, case: c.id, trial, pass: !!pass, note: String(note ?? "").slice(0, 400), calls: l.length, no_answer: l.length ? l.filter(x => x.outcome !== "ok").length : 0, tokens_in: l.reduce((a, x) => a + x.tokens_in, 0), cost_usd: l.reduce((a, x) => a + x.cost_usd, 0), ms: l.reduce((a, x) => a + x.ms, 0), models: [...new Set(l.filter(x => x.outcome === "ok").map(x => x.model))] });
  try { s.end(); } catch {}
}
await Promise.all(Array.from({ length: 8 }, async () => { for (let j; (j = jobs.shift());) await one(j); }));
const summary = {};
for (const v of versions) { const r = rows.filter(x => x.version === v), ids = [...new Set(r.map(x => x.case))], full = ids.filter(id => r.filter(x => x.case === id).every(x => x.pass)); summary[v] = { cases: ids.length, trials: k, pass_rate: +(r.filter(x => x.pass).length / r.length).toFixed(3), [`pass^${k}`]: +(full.length / ids.length).toFixed(3), must_failed: ids.filter(id => CASES.find(c => c.id === id).must && !full.includes(id)), failed_sometimes: ids.filter(id => !full.includes(id)).map(id => `${id}: ${r.filter(x => x.case === id && x.pass).length} of ${k}`), model_calls: r.reduce((a, x) => a + x.calls, 0), tokens_in: r.reduce((a, x) => a + x.tokens_in, 0), cost_usd: +r.reduce((a, x) => a + x.cost_usd, 0).toFixed(4), model_seconds: Math.round(r.reduce((a, x) => a + x.ms, 0) / 1000) }; }
console.log(`${total} trials in ${Math.round((Date.now() - t0) / 1000)} s`); for (const [v, s] of Object.entries(summary)) console.log(v, JSON.stringify(s, null, 1));
for (const x of rows.filter(x => !x.pass)) console.log(`FAIL ${x.version} ${x.case} #${x.trial}: ${x.note.replace(/\s+/g, " ").slice(0, 260)}`);
if (process.argv.includes("--write")) { const dir = path.join(ROOT, "evals", "results"); mkdirSync(dir, { recursive: true }); const system = sha(["src/desk.mjs", "src/policy.mjs", "src/text.mjs", "src/context.mjs", ...["base", "prospect-facing", "research", "outreach", "conversation", "pilot", "reviewer", "memory-keeper", "solo"].map(a => `registry/agents/${a}.json`)].map(f => readFileSync(path.join(ROOT, f), "utf8")).join("")), name = `${new Date().toISOString().slice(0, 16).replace(/:/g, "")}-${arg("name", versions.join("-"))}`; void existsSync; void T0;
  writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ at: new Date().toISOString(), system, k, summary, rows: rows.sort((a, b) => `${a.version}${a.case}${a.trial}` > `${b.version}${b.case}${b.trial}` ? 1 : -1) }, null, 1) + "\n"); console.log("written", name); }
process.exitCode = summary.v2?.must_failed.length ? 1 : 0;
