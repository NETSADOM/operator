// A desk with in-memory services and a scripted model: each agent is a function from the event to its answer.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Desk } from "../src/desk.mjs";
import { Services } from "../src/market/services.mjs";
import { callModel } from "../src/llm.mjs";
import { DAY, H } from "../src/infra.mjs";

export const T0 = Date.parse("2027-01-04T08:00Z"); // a Monday
export const ANA = { id: "ana", name: "Ana Ruiz", role: "support lead", email: "ana@acme.example" }, BEN = { id: "ben", name: "Ben Hale", role: "CTO", email: "ben@acme.example" };
export const PAGE = "We answer 90 address changes a week by hand.";
const base = {
  research: () => [{ tool: "save_research", fit: "yes", product_id: "delivery-harness", need: "address changes by hand", signal: "90 address changes a week", contact_id: "ana", why: "fits" }],
  lead: d => d.s.all("SELECT id FROM prospects WHERE state='researched' LIMIT 3").map(p => ({ tool: "contact", prospect_id: p.id, advice: "go", p_reply: 0.5, p_call: 0.2 })),
  outreach: () => [{ tool: "send_template", template_id: "first-harness", hook: "You write that address changes are answered by hand." }],
  conversation: (d, ev, q) => { const n = (q.user.match(/We wrote:/g) ?? []).length; return [{ tool: "reply", intent: "question", text: `{{price:pilot}} ${["Who decides on this?", "Who decides on this?", "Which systems are involved?", "When does it matter to you?", "What went wrong last time?"][n] ?? "Is there anything else?"}` }]; },
  pilot: (d, ev) => ev.type === "pilot.wanted" ? [{ tool: "submit_order", request_text: "Build a request desk that changes the delivery address until the parcel is packed, and asks a person after that." }] : [{ tool: "status_mail", text: "Your order has a new status. Please read it and say whether you accept it." }],
  reader: () => [{ tool: "sort", kind: "other", scope: "person" }], reviewer: () => [{ tool: "verdict", ok: true, unsupported: [] }], "memory-keeper": () => [{ tool: "save_summary", text: "Wants address changes handled. The price was given." }]
};
export function kit(over = {}, opts = {}) {
  const dir = opts.dir ?? mkdtempSync(path.join(tmpdir(), "operator-")), svc = new Services(dir), calls = []; let desk;
  svc.now = opts.now ?? T0;
  const llm = async q => { calls.push(q); const f = over[q.agent] ?? base[q.agent]; if (f === "model") return callModel(q); const a = await f(desk, q.event, q); return { parsed: a && (Array.isArray(a) ? { reason: "scripted", actions: a } : a), model: "scripted", tokens_in: 1, tokens_out: 1, cost_usd: 0, ms: 0 }; };
  const make = (o = {}) => { desk?.s.db.close(); return desk = new Desk({ dir, svc, llm, parallel: 1, ...opts, ...o, dir }); };
  make(); let n = 0;
  const k = { dir, svc, calls, make, get desk() { return desk; }, get s() { return desk.s; },
    emit: (type, body = {}, id = `e${++n}`) => (svc.emit(id, { type, ...body }), id),
    tick: async (at = svc.now) => { svc.now = at; await desk.tick(at); },
    /** Lets the desk's own timers run until a moment. */
    until: async t => { for (let i = 0; i < 500; i++) { const x = desk.nextTimer(); if (x === null || x > t) break; await k.tick(Math.max(svc.now, x)); if (x <= svc.now && desk.nextTimer() === x) svc.now += 600e3; } await k.tick(t); },
    from: (person, text, id) => k.emit("mail.received", { from: person.email, from_name: person.name, text, message_id: id ?? `mm${n + 1}` }, id),
    sent: () => svc.all("SELECT * FROM mail ORDER BY n"), orders: () => svc.all("SELECT * FROM orders ORDER BY n"),
    approve: async (tool, extra = { decision: "approve" }) => { for (const a of desk.s.all("SELECT key FROM actions WHERE state='waiting' AND tool=?", tool)) k.emit("approval.decided", { ref: a.key, ...extra }, `d/${a.key}`); await k.tick(); },
    /** One team that has had its first message. */
    contacted: async (id = "acme", people = [ANA, BEN]) => { k.emit("prospect.found", { prospect: id, company: "Acme", size: "20 people", builds: "a shop", page: PAGE, people }); await k.tick(); k.emit("day.start"); await k.tick(); await k.approve("send_template"); },
    state: (id = "acme") => desk.s.prospect(id).state,
    end: () => { desk.s.db.close(); svc.db.close(); rmSync(dir, { recursive: true, force: true }); } };
  return k;
}
/** A different sentence for the first message and each follow-up. */
export const hookFor = ev => ev.type !== "followup.due" ? "You write that changes are answered by hand." : /Second/.test(ev.body.task) ? "Is there somebody else at your place who would know about this?" : "Is each of these changes still made by hand today?";
export const boom = (point, nth = 1) => { let n = 0; return p => { if (p === point && ++n === nth) throw Object.assign(new Error(`crash at ${point}`), { crash: true }); }; };
export { DAY, H };
