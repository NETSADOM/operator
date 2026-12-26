#!/usr/bin/env node
// Which model should decide whether a product fits a team? Runs only the research agent, on every page of the market, with one model.
//   node evals/research-models.mjs <part of a model name> [times]
// Prints one line of JSON: right answers, time, cost, and which teams were judged wrong.
import { ROUTES } from "../src/llm.mjs";
import { readJSON } from "../src/infra.mjs";
import { kit } from "../tests/kit.mjs";

const [name, times = 2] = process.argv.slice(2);
const model = [...ROUTES.fast, ...ROUTES.writer, ...ROUTES.checker].find(p => p.model.includes(name));
if (!model) throw new Error(`no route has a model named ${name}`);
for (const route of Object.keys(ROUTES)) ROUTES[route] = [model];

const teams = readJSON("market/prospects.json"), k = kit({ research: "model" }, { parallel: 6 }), t0 = Date.now();
const people = t => t.people.filter(p => !p.script).map(({ id, name, role, email }) => ({ id, name, role, email }));
for (let i = 1; i <= Number(times); i++) for (const t of teams) k.emit("prospect.found", { prospect: `${t.id}_${i}`, company: t.company, size: t.size, builds: t.builds, page: t.page, people: people(t) });
await k.tick();

const wrong = [];
let right = 0;
for (let i = 1; i <= Number(times); i++) for (const t of teams) {
  const p = k.s.prospect(`${t.id}_${i}`), ok = t.product ? p.product === t.product : p.state === "not_qualified";
  if (ok) right++; else wrong.push(`${t.id}: ${p.state === "researched" ? p.product : p.state}`);
}
const cost = k.s.get("SELECT coalesce(sum(cost_usd),0) c FROM ledger").c;
console.log(JSON.stringify({ model: model.model, right, of: teams.length * Number(times), seconds: Math.round((Date.now() - t0) / 1000), cost_usd: +cost.toFixed(4), wrong }));
