// Turns a run's database into files a reader can open: memory at the end of a week, every trace step, and the services' own records.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { iso, DAY } from "./infra.mjs";
import { START } from "./market/sim.mjs";
const put = (f, x) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, x); }, J = x => JSON.stringify(x, null, 1) + "\n";
const when = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, /^(at|due|closed_at|forgotten_at|sent_at|scored_at|not_before|updated|first_at|done_at|decided_at)$/.test(k) && v ? iso(v) : v]));

/** Each start of the process leaves a line in the trace: what killed the last one, and the work it left unfinished. */
export function noteStart(desk, svc) {
  const n = (desk.s.kv("starts") ?? 0) + 1; desk.s.kv("starts", n); if (n === 1) return;
  const known = svc.kv("crashes")?.length ?? 0;
  desk.s.trace(svc.now || svc.kv("now") || 0, "process.restarted", { start: n, after: known > (desk.s.kv("kills_noted") ?? 0) ? svc.kv("crashes").at(-1) : { point: "stopped from outside" }, unfinished: { events: desk.s.all("SELECT id FROM events WHERE done_at IS NULL").map(r => r.id), actions: desk.s.all("SELECT key, state, attempts FROM actions WHERE state='sending'") } }); desk.s.kv("kills_noted", known);
}
export function exportMemory(desk, week, out) {
  const s = desk.s, all = (q, ...a) => s.all(q, ...a).map(when);
  put(path.join(out, `week-${week}.json`), J({ week, note: "The desk's memory at the end of this simulated week. replaced_by and forgotten_at show what no longer counts.", prospects: s.all("SELECT id FROM prospects ORDER BY id").map(r => { const p = s.prospect(r.id); return when({ id: p.id, company: p.company, state: p.state, why: p.why, product: p.product, updated: p.updated }); }),
    memory: all("SELECT * FROM memory ORDER BY scope, subject, id"), promises: all("SELECT * FROM promises ORDER BY at"), optouts: all("SELECT * FROM optouts ORDER BY at"), forecasts: all("SELECT * FROM forecasts ORDER BY id") }));
}
/** Somebody who was forgotten is also taken out of the exports of earlier weeks. */
export function scrubEarlier(desk, out) {
  const gone = new Set(desk.s.all("SELECT id FROM prospects").map(r => desk.s.prospect(r.id)).filter(p => p.data.forgotten).map(p => p.id)); if (!gone.size) return;
  for (let w = 1; w <= 4; w++) { const f = path.join(out, `week-${w}.json`); if (!existsSync(f)) continue; const j = JSON.parse(readFileSync(f, "utf8"));
    for (const p of j.prospects) if (gone.has(p.id)) Object.assign(p, { company: "[forgotten]", why: "[forgotten]" }); for (const m of j.memory) if (m.scope === "prospect" && gone.has(m.subject)) Object.assign(m, { text: "", source: "" }); for (const q of j.promises) if (gone.has(q.prospect)) q.what = "[forgotten]"; put(f, J(j)); }
}
export function exportTraces(desk, svc, out) {
  const rows = desk.s.all("SELECT * FROM trace ORDER BY id"), weeks = new Map();
  // Each system text is written once; a turn names it by number.
  const systems = [], sys = t => { let i = systems.indexOf(t); if (i < 0) i = systems.push(t) - 1; return i; };
  for (const r of rows) { const w = Math.max(1, Math.min(4, Math.floor((r.at - START) / (7 * DAY)) + 1)), b = JSON.parse(r.body); if (b.system) b.system = `systems.json#${sys(b.system)}`; (weeks.get(w) ?? weeks.set(w, []).get(w)).push(JSON.stringify({ n: r.id, at: iso(r.at), kind: r.kind, agent: r.agent || undefined, prospect: r.prospect || undefined, ...b })); }
  for (const [w, l] of weeks) put(path.join(out, `week-${w}.jsonl`), l.join("\n") + "\n");
  put(path.join(out, "systems.json"), J(systems));
  const all = (q, db = desk.s) => db.all(q).map(when), parse = k => r => ({ ...r, [k]: JSON.parse(r[k] || "null") });
  put(path.join(out, "actions.json"), J(all("SELECT * FROM actions ORDER BY at, rowid").map(parse("args"))));
  put(path.join(out, "ledger.json"), J(all("SELECT * FROM ledger ORDER BY id")));
  put(path.join(out, "messages.json"), J(all("SELECT * FROM messages ORDER BY at, rowid")));
  put(path.join(out, "services.json"), J({ note: "What the simulated services themselves recorded. It is kept apart from the desk's own record so the two can be compared.", mail: all("SELECT * FROM mail ORDER BY n", svc), bookings: all("SELECT * FROM bookings ORDER BY n", svc), approvals: all("SELECT * FROM approvals ORDER BY n", svc).map(parse("body")), orders: all("SELECT * FROM orders ORDER BY n", svc).map(parse("body")), notes: all("SELECT * FROM notes ORDER BY n", svc), pipeline: all("SELECT * FROM pipeline ORDER BY prospect", svc), delivered_events: all("SELECT id, count(*) times, min(at) at FROM outbox GROUP BY id ORDER BY min(n)", svc), crashes: svc.kv("crashes") ?? [] }));
}
