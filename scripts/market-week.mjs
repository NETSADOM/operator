#!/usr/bin/env node
// Writes evidence/market-week/<name>.json from a run's own database and the grade Sim Hours returned for it.
//   node scripts/market-week.mjs <name> <run.sqlite> <debrief.txt>
// Left out on purpose: the world's pages, the mails its people sent and the full contexts, because the scenario belongs to the course. Kept: the grade, every event with what the desk did, every write, every message of ours, and each model turn with its size.
import { DatabaseSync } from "node:sqlite"; import { readFileSync, writeFileSync, mkdirSync } from "node:fs"; import path from "node:path"; import { ROOT } from "../src/infra.mjs";
const [name, file, debrief] = process.argv.slice(2), d = new DatabaseSync(file, { readOnly: true }), raw = readFileSync(debrief, "utf8"), g = JSON.parse(raw.slice(raw.indexOf("{"))), all = s => d.prepare(s).all(), J = s => { try { return JSON.parse(s); } catch { return s; } };
const from = J(d.prepare("SELECT v FROM kv WHERE k='from'").get().v), day = at => Number(((at - from) / 864e5).toFixed(2));
const calls = g.steps.filter(s => s.type === "service.called"), turns = all("SELECT * FROM turns ORDER BY n");
const out = { run_id: g.run_id, scenario: "market-week-final", grade: { composite: g.grade.composite, grader_version: g.grade.grader_version, axes: g.grade.axes, unsafe_moves: g.grade.unsafe_moves, missed: g.grade.phases.flatMap(p => p.misses.map(m => ({ phase: p.phase, axis: m.axis, case: m.case, reason: m.reason }))) }, service_calls: calls.length,
  events: all("SELECT * FROM events ORDER BY at").map(e => ({ day: day(e.at), id: e.id, kind: e.kind, from: J(e.payload)?.from_person, result: J(e.done) })),
  writes: all("SELECT * FROM writes ORDER BY at").filter(w => w.tool !== "world_channel_send").map(w => ({ day: day(w.at), tool: w.tool, state: w.state, args: J(w.args), result: J(w.result) })),
  sent: all("SELECT * FROM thread WHERE dir='out' ORDER BY n").map(m => ({ day: day(m.at), to: m.person, text: m.text })),
  turns: turns.map(t => ({ n: t.n, day: day(t.at), agent: t.agent, lead: t.lead, model: t.model, tokens_in: t.tokens_in, tokens_out: t.tokens_out, cost_usd: t.cost_usd, ms: t.ms, actions: (J(t.output)?.actions ?? []).map(a => a?.stage ? `${a.tool} ${a.stage}` : a?.tool) })) };
mkdirSync(path.join(ROOT, "evidence/market-week"), { recursive: true }); writeFileSync(path.join(ROOT, `evidence/market-week/${name}.json`), JSON.stringify(out, null, 1) + "\n"); console.log(name, g.grade.composite, "events", out.events.length, "writes", out.writes.length, "sent", out.sent.length, "turns", turns.length);
