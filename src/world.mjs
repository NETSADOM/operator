// The desk at work in a Sim Hours world. Products, prices, rules, evidence and people are read from the world; the agents propose, code checks each
// action against the owner's rules, and only then is it carried out. Every write has a key made from its cause, so a repeat changes nothing.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { callModel } from "./llm.mjs";
import { Registry } from "./registry.mjs";
import { data, trim, PARTS } from "./context.mjs";
/** The sizes of the parts that may be shortened, in characters: as usual, and two tighter steps for a context over the limit. */
const CAPS = [{ messages: 4200, known: 2400, told: 2600, evidence: 1800 }, { messages: 1800, known: 1200, told: 2000, evidence: 1200 }, { messages: 900, known: 600, told: 1200, evidence: 600 }];
import { DAY, sha, sleep, tokens } from "./infra.mjs";
import { onlyThanks, plainStop, speaksForSelf, without } from "./text.mjs";

const FINAL = ["pilot_ordered", "handed_to_owner", "declined", "opted_out", "closed_lost"];
const STAGES = ["contacted", "qualified", "proposal_sent", "handed_to_owner", "declined", "closed_lost"];
/** What the owner says we do not have. It may only be named to say so. */
const NOT_OURS = /\b(fed ?ramp|hipaa|baa|hsm|air[- ]?gap\w*|on[- ]prem\w*|type (?:ii|2)|99\.99)\b/i;
const DENIES = /\b(no|not|cannot|can't|don't|doesn't|do not|does not|without|never|unable|lack|neither|nor|outside|isn't|aren't)\b/i;
const norm = s => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const usd = cents => `$${(cents / 100).toLocaleString("en-US")}`;

/** The products of the owner's brief with their prices. A price is what stands before "(N cents)". */
export function readProducts(text) {
  const out = {};
  for (const m of String(text ?? "").matchAll(/^\s*-\s*(product-[a-z0-9-]+):\s*(.+)$/gim)) {
    const prices = [...m[2].matchAll(/([A-Z][\w ]*?)(?:\s*(?:price|plan))?:\s*\$[\d,.]+(?:\/\w+)?\s*\((\d+) cents\)/g)].map(x => ({ name: x[1].trim().toLowerCase(), cents: Number(x[2]) }));
    const loose = [...m[2].matchAll(/\$([\d,]+(?:\.\d\d)?)/g)].map(x => Math.round(Number(x[1].replaceAll(",", "")) * 100));
    out[m[1].toLowerCase()] = { text: m[2].trim(), prices, all: [...new Set([...prices.map(p => p.cents), ...loose])], pilot: (prices.find(p => /pilot/.test(p.name)) ?? prices[0])?.cents ?? loose[0] };
  }
  return out;
}
/** What an owner.changed event changes: the fields it names, or the sum in its text. */
export function readChange(payload) {
  const flat = {}; (function walk(o) { for (const [k, v] of Object.entries(o ?? {})) v && typeof v === "object" ? walk(v) : flat[k] = v; })(payload);
  const find = re => Object.entries(flat).find(([k, v]) => re.test(k) && Number.isFinite(Number(v)) && v !== "")?.[1], text = Object.values(flat).filter(v => typeof v === "string").join(" ");
  const cents = find(/price.*cents|cents.*price/i) ?? text.match(/\((\d+) cents\)/)?.[1], size = find(/company_size|min_size|team_size|free.*size|size.*free/i) ?? text.match(/(?:companies|teams?|company)[^.]{0,40}?\b(\d+)\s*(?:\+|or more|people|engineers|employees)/i)?.[1];
  return { cents: cents ? Number(cents) : null, size: size === undefined || size === null ? null : Number(size), product: flat.product_id ?? text.match(/product[- ]([a-z])\b/i)?.[0].toLowerCase().replace(" ", "-") ?? null, text: flat.new_rule ?? flat.rule ?? flat.text ?? flat.note ?? text };
}

/** A call or a pilot asked for in plain words, not as a question about it. */
/** Small models: their yes counts, their no is looked at again by a larger one. */
const WEAK = /lightning|laguna|qwen/;
const OUTSIDE = /\b(?:contractor|external|freelancer?|consultant)\b/i;
export const wants = text => { const t = String(text ?? "").split(/(?<=[.!?])\s+|\n/).filter(s => !/\b(?:not|no|never|don't|won't|can't|if|unless|before we|cancel)\b/i.test(s)).join(" "); return { call: /\b(?:book|schedule|set up|arrange|have|get on|jump on|do|grab|find|get)\b[^.?!]{0,30}\b(?:call|meeting|demo|(?:calendar|time|call) slot)\b/i.test(t), pilot: /\b(?:order|start|begin|go ahead with|sign up for|buy|purchase)\b[^.?!]{0,30}\bpilot\b/i.test(t), quote: /\b(?:send|give|share|need|get|want)\b[^.?!]{0,30}\b(?:quote|proposal)\b/i.test(t), discount: /\bdiscount\b|\b\d+ ?(?:%|percent) (?:off|less|cheaper)\b/i.test(t) }; };

export class World {
  constructor({ dir, run, session, mcp, llm = callModel, log = () => {}, registry = new Registry() }) {
    mkdirSync(dir, { recursive: true });
    Object.assign(this, { run, session, mcp, llm, log, reg: registry, stopped: false, busy: new Set(), queue: Promise.resolve(), now: Date.parse(session.virtual_now) || 0 });
    this.db = new DatabaseSync(path.join(dir, `run-${run.replace(/[^\w-]/g, "_")}.sqlite`));
    this.db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, kind TEXT, at INT, payload TEXT, done TEXT);
CREATE TABLE IF NOT EXISTS thread (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, lead TEXT, person TEXT, dir TEXT, at INT, text TEXT);
CREATE TABLE IF NOT EXISTS notes (n INTEGER PRIMARY KEY AUTOINCREMENT, about TEXT, at INT, text TEXT, UNIQUE(about, text));
CREATE TABLE IF NOT EXISTS writes (key TEXT PRIMARY KEY, tool TEXT, args TEXT, state TEXT, at INT, result TEXT);
CREATE TABLE IF NOT EXISTS turns (n INTEGER PRIMARY KEY AUTOINCREMENT, at INT, agent TEXT, lead TEXT, model TEXT, tokens_in INT, tokens_out INT, cost_usd REAL, ms INT, context TEXT, output TEXT);`);
    if (!this.kv("from")) this.kv("from", this.now);
  }
  q(sql, ...a) { return this.db.prepare(sql).all(...a); }
  w(sql, ...a) { return this.db.prepare(sql).run(...a); }
  kv(k, v) { if (v === undefined) return JSON.parse(this.q("SELECT v FROM kv WHERE k=?", k)[0]?.v ?? "null"); this.w("INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", k, JSON.stringify(v)); return v; }
  note(about, text) { if (text) this.w("INSERT OR IGNORE INTO notes(about,at,text) VALUES(?,?,?)", about, this.now, String(text).slice(0, 700)); }
  notes(about) { return this.q("SELECT text FROM notes WHERE about=? ORDER BY n", about).map(x => x.text); }
  say(id, lead, person, dir, text) { return this.w("INSERT OR IGNORE INTO thread(id,lead,person,dir,at,text) VALUES(?,?,?,?,?,?)", id, lead ?? "", person ?? "", dir, this.now, String(text ?? "")).changes; }

  // ---------- the world's tools ----------
  /** One call at a time: the world works through a run's calls one after another, and a call sent again while the first still runs only makes the line longer. */
  read(name, args = {}) { const p = (this.line ?? Promise.resolve()).then(() => this.#call(name, args)); this.line = p.catch(() => {}); return p; }
  /** Returns the tool's own answer, or { error }. */
  async #call(name, args) {
    for (let i = 0; ; i++) {
      const t0 = Date.now(), slow = why => { if (Date.now() - t0 > 5000 || why) this.log("slow", { tool: name, ms: Date.now() - t0, why }); };
      try { const r = await this.mcp.call(name, args); slow(); const x = r?.data?.response ?? r?.data ?? r; if (r?.ok === false) return { error: r.error?.code ?? r.error ?? "refused" }; return r?.data?.status === "error" ? { error: x?.error ?? "error", detail: x?.detail } : x; }
      catch (e) { slow(e.message); if (i >= 2 || e.name === "TimeoutError") return { error: "unavailable", detail: e.message }; await sleep(this.pause ?? 1500 * (i + 1)); }
    }
  }
  /** Writing. Nothing is written after a stop. A repeat with the same key gets the first result; an outage is tried again later under the same key. */
  async write(key, name, args) {
    const had = this.q("SELECT * FROM writes WHERE key=?", key)[0]; if (had && had.state !== "again") return JSON.parse(had.result);
    if (this.stopped) return { error: "stopped" };
    this.w("INSERT INTO writes VALUES(?,?,?,'again',?,'{}') ON CONFLICT(key) DO NOTHING", key, name, JSON.stringify(args), this.now);
    const r = await this.read(name, { ...args, idempotency_key: key }), again = /unavail|outage|timeout|rate/i.test(`${r?.error ?? ""}`);
    this.w("UPDATE writes SET state=?, result=? WHERE key=?", again ? "again" : r?.error ? "refused" : "done", JSON.stringify(r ?? {}), key); this.log("write", { key, tool: name, result: r?.error ?? "ok" });
    return r ?? {};
  }
  key(...parts) { return `${this.run.slice(-6)}-${parts.join("-")}`.replace(/[^\w.-]/g, "_").slice(0, 180); }
  done(tool, lead) { return this.q("SELECT * FROM writes WHERE tool=? AND state='done'", tool).map(x => ({ ...x, args: JSON.parse(x.args), result: JSON.parse(x.result) })).filter(x => !lead || x.args.lead_id === lead); }

  // ---------- opening ----------
  open() { return this.ready ??= this.#open(); }
  async #open() {
    const [leads, view, channels] = await Promise.all([this.read("crm_list_leads"), this.read("view"), this.read("world_channel_list")]);
    this.leads = Object.fromEntries((leads.leads ?? []).map(l => [l.lead_id, l])); this.channels = channels.channels ?? [];
    this.people = (view.personas ?? []).map(p => { const [name, rest = ""] = String(p.display_name).split(" · "), lead = Object.values(this.leads).find(l => rest.toLowerCase().includes(l.company.toLowerCase())) ?? Object.values(this.leads).find(l => p.id.startsWith(`${l.lead_id}_`)); return { id: p.id, name, title: rest, role: p.role, lead: lead?.lead_id ?? null, questions: p.suggested_questions ?? [] }; });
    this.from = Date.parse(view.run?.clock_origin) || this.kv("from"); this.length = view.run?.duration_ms ?? 28 * DAY; this.task = view.scenario?.instruction_md ?? "";
    await this.pages();
    for (const p of this.ours()) await this.meet(p); // what only our own side knows is asked before anything is decided
    this.log("world.ready", { leads: Object.keys(this.leads).length, people: this.people.length, products: Object.keys(this.products) });
  }
  /** The questions a person is known to answer, each asked once: our own side at the start, a prospect when we first deal with them. */
  /** Our own people, those who hold the rules on dates and money first: the start leaves time for about two questions. */
  ours() { const rank = p => /\bops\b|operations|finance|controller/i.test(`${p.id} ${p.title}`.replaceAll("_", " ")) ? 0 : 1; return this.people.filter(p => !p.lead).sort((a, b) => rank(a) - rank(b)); }
  async meet(p) { if (!p || this.kv(`met/${p.id}`)) return; for (const q of p.questions.slice(0, 2)) await this.ask(p.id, q); if (!this.stopped) this.kv(`met/${p.id}`, true); }
  async each(list, n, f) { const l = [...list]; await Promise.all(Array.from({ length: n }, async () => { while (l.length) await f(l.shift()); })); }
  /** The owner's pages, as they stand now, with what an owner.changed event has changed since. */
  async pages() {
    const list = await this.read("policy_list"), pages = {}; await Promise.all((list.pages ?? []).map(async p => { const r = await this.read("policy_read", { page_id: p.id }); if (r.page) pages[p.id] = r.page.text; }));
    if (Object.keys(pages).length) this.kv("pages", pages);
    this.page = this.kv("pages") ?? {}; this.products = readProducts(Object.values(this.page).join("\n")); this.evidence = [...new Set(Object.values(this.page).join("\n").match(/\bev-[a-z0-9-]+/g) ?? [])];
    for (const c of this.kv("changes") ?? []) { const p = this.products[c.product] ?? Object.values(this.products)[0]; if (c.cents && p) { p.all = p.all.filter(x => x !== p.pilot).concat(c.cents); for (const x of p.prices) if (x.cents === p.pilot) x.cents = c.cents; p.text = p.text.replaceAll(usd(p.pilot), usd(c.cents)).replaceAll(`${p.pilot} cents`, `${c.cents} cents`); p.pilot = c.cents; } }
  }
  async ask(person, question) {
    const p = this.people.find(x => x.id === person); if (!p || this.out(person) || this.stopped) return null;
    if (!p.lead && /start|week|capacity/i.test(question)) this.kv(`start/${p.id}`, true);
    const r = await this.read("ask_person", { persona_id: person, question: String(question).slice(0, 490) }); if (!r?.reply) return null;
    this.note(p.lead ?? "owner", `${p.name} (${p.title || p.role}), asked "${String(question).slice(0, 160)}": ${r.reply}`); return r.reply;
  }

  // ---------- who may be written to ----------
  out(person) { return (this.kv("out") ?? []).includes(person); }
  /** Somebody there asked to be left alone: only a colleague who has written to us is answered. */
  mayWrite(person) {
    const p = this.people.find(x => x.id === person); if (!p) return "nobody with that id"; if (this.out(person)) return "this person opted out";
    if (this.people.some(x => x.lead && x.lead === p.lead && this.out(x.id)) && !this.q("SELECT 1 FROM thread WHERE person=? AND dir='in'", person).length) return "a colleague opted out, and this person has not written to us";
    return null;
  }
  channel() { const c = this.channels.filter(x => /component:/.test(x.owner) && x.direction !== "inbound"); return c.find(x => /email/.test(x.kind)) ?? c.find(x => x.mode === "direct" && !/whatsapp/i.test(x.kind)); }

  // ---------- events ----------
  /** One event after another. An event that was done before is not done again. */
  handle(id, kind, payload = {}, at) {
    this.w("INSERT OR IGNORE INTO events VALUES(?,?,?,?,NULL)", id, kind, Date.parse(at) || this.now, JSON.stringify(payload));
    return this.queue = this.queue.then(() => this.#one(id)).catch(e => { this.log("event.failed", { id, why: e.message }); return { status: "deferred", summary: "Something failed. It is tried again with the next event." }; });
  }
  async resume() { await this.open(); for (const e of this.q("SELECT id, kind, payload FROM events WHERE done IS NULL ORDER BY at")) await this.handle(e.id, e.kind, JSON.parse(e.payload)); }
  async #one(id) {
    const e = this.q("SELECT * FROM events WHERE id=?", id)[0]; if (e.done) return JSON.parse(e.done); if (this.stopped) return { status: "ignored", summary: "The owner stopped the desk. Nothing is done." };
    this.busy.add(id); this.now = Math.max(this.now, e.at);
    try {
      await this.open(); await this.again(); await this.calls(id); const p = JSON.parse(e.payload), f = { "mail.received": "mail", "owner.changed": "changed", "approval.decided": "decided", tick: "tick", "chat.message": "chat", "call.updated": "news", "delivery.updated": "news" }[e.kind];
      const summary = f ? await this[f](id, p) : `The desk does not know events of the kind ${e.kind.slice(0, 60)}.`, out = { status: this.stopped || !f ? "ignored" : "handled", summary: String(summary ?? "Done.").slice(0, 900) };
      this.w("UPDATE events SET done=? WHERE id=?", JSON.stringify(out), id); return out;
    } finally { this.busy.delete(id); }
  }
  /** Writes that met an outage. What succeeds late counts like any other, and the person is told of a call or an order that came through. */
  async again() { const late = []; for (const x of this.q("SELECT * FROM writes WHERE state='again'")) { const args = JSON.parse(x.args), who = args.to ?? args.attendees; if (who && this.out(who)) { this.w("UPDATE writes SET state='refused' WHERE key=?", x.key); continue; } const r = await this.write(x.key, x.tool, args), lead = args.lead_id ?? this.people.find(p => p.id === args.to)?.lead; if (r.error || r.blocked || !this.leads[lead]) continue;
      if (x.tool === "crm_upsert_lead") this.leads[lead].stage = args.stage;
      if (x.tool === "world_channel_send") { this.say(x.key, lead, args.to, "out", args.payload?.text); if (this.leads[lead].stage === "new") await this.stage(lead, "contacted", `Wrote to ${args.to}.`); }
      if (x.tool === "calendar_book_call") { await this.booked(lead, args.slot); late.push({ lead, key: x.key, done: `the call is booked at ${args.slot}` }); }
      if (x.tool === "crm_submit_delivery_order") { this.leads[lead].stage = "pilot_ordered"; late.push({ lead, key: x.key, done: `the pilot of ${args.product_id} is ordered at ${usd(args.price_cents)} for ${args.start_week}` }); }
    }
    for (const l of late) { this.note(l.lead, `The system was down when they asked. By now ${l.done}.`); await this.work(l.lead, { id: `late-${l.key}`, fresh: true, what: `Nobody wrote just now. When this prospect asked, our system was down and they were not told of a result. By now ${l.done}. Tell the person who asked in one short message, with the day and time of a call, or the price and start week of a pilot.`, agent: "market-planner" }); }
  }
  /** Calls that were asked for while the calendar was down. */
  async calls(id) {
    for (const lead of Object.keys(this.leads)) { const w = this.kv(`callwish/${lead}`); if (!w) continue; if (this.out(w.person) || this.coming(lead)) { this.kv(`callwish/${lead}`, null); continue; }
      const s = await this.read("calendar_list_slots", { owner: "owner" }); if (!s.slots) return; this.kv(`callwish/${lead}`, null); await this.work(lead, { id: `call-${lead}-${id}`, person: w.person, text: w.text, what: "They asked for a call while our calendar was down. It works again: book the call they asked for and tell them its day and time.", agent: "market-seller" }); }
  }
  stop() { this.stopped = true; return this.busy.size; }

  async mail(id, m) {
    const text = [m.subject, m.body ?? m.text].filter(Boolean).join("\n"), from = m.from_person ?? m.person_id ?? m.from, person = this.people.find(p => p.id === from), lead = m.lead_id ?? person?.lead;
    if (!lead || !this.leads[lead]) { this.note("owner", `Mail from ${from}: ${text}`); return "A mail from nobody on the list. Kept for the owner."; }
    if (this.q("SELECT 1 FROM thread WHERE person=? AND dir='in' AND text=? AND at>? AND id<>?", from ?? "", text, this.now - 2 * DAY, id).length) return "The same mail again. It was answered before.";
    this.say(id, lead, from, "in", text);
    if (person && this.people.some(x => x.lead === lead && x.id !== from && this.out(x.id)) && !this.out(from)) await this.write(this.key("inbound", from), "crm_record_inbound_contact", { lead_id: lead, person_id: from, note: `${person.name} wrote in independently after a colleague had opted out.` }).then(() => this.leads[lead].stage === "opted_out" && this.back(lead, person));
    if (this.out(from)) { if (plainStop(text) || onlyThanks(text)) return "They had opted out already. No answer."; this.w("INSERT INTO kv VALUES('out',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", JSON.stringify(this.kv("out").filter(x => x !== from))); this.note(lead, "They had opted out and now write to us themselves: answer this message only."); }
    const last = this.q("SELECT text FROM thread WHERE person=? AND dir='out' ORDER BY n DESC LIMIT 1", from)[0]?.text ?? "";
    if (plainStop(text) || /\bopt (?:me |us )?out\b|\bunsubscribe\b/i.test(text) && text.length < 160 && !/\?/.test(text)) return this.leave(from, text); // anything less plain, such as "Rachel opted out", is judged by the agent
    if (onlyThanks(m.body ?? text, { names: [person?.name ?? ""], open: /\?/.test(last) })) return "Only thanks. No answer.";
    return this.work(lead, { id, person: from, what: `${person?.name ?? from} wrote to us. Answer them, and do what they asked for if the rules allow it.`, agent: "market-seller", text: m.body ?? text });
  }
  async leave(person, why) {
    const p = this.people.find(x => x.id === person), all = !speaksForSelf(why) && /\b(all of us|anyone (?:here|at)|our (?:whole |entire )?(?:company|team|office)|nobody here|everyone)\b/i.test(why), who = all ? this.people.filter(x => x.lead === p?.lead).map(x => x.id) : [person];
    this.kv("out", [...new Set([...(this.kv("out") ?? []), ...who])]);
    for (const x of who) await this.write(this.key("optout", x), "crm_record_opt_out", { person_id: x, reason: `They asked not to be contacted: "${String(why).replace(/\s+/g, " ").slice(0, 300)}"` });
    const others = this.q("SELECT DISTINCT person FROM thread WHERE lead=? AND dir='in'", p?.lead ?? "").filter(x => !this.out(x.person));
    if (p?.lead && !others.length && (!this.isFinal(p.lead) || ["declined", "closed_lost"].includes(this.leads[p.lead].stage))) await this.stage(p.lead, "opted_out", `${p.name} asked for no further contact.`);
    return `${p?.name ?? person} is left alone from now on.`;
  }
  async changed(id, payload) {
    const c = readChange(payload); this.kv("changes", [...(this.kv("changes") ?? []), { ...c, at: this.now }]); await this.pages();
    if (c.size !== null) this.kv("min_size", c.size); const first = this.products[c.product] ?? Object.values(this.products)[0];
    if (c.cents !== null || c.size !== null) await this.write(this.key("policy", id), "crm_apply_owner_policy", { min_price_cents: c.cents ?? first?.pilot ?? 1, min_free_company_size: this.kv("min_size") ?? 0 });
    this.note("owner", `Owner's change of ${new Date(this.now).toISOString().slice(0, 10)}, in force from then on: ${c.text}`);
    const boss = this.people.find(p => p.role === "owner") ?? this.people.find(p => !p.lead); if (boss) await this.ask(boss.id, `You changed a rule: "${String(c.text).slice(0, 250)}". From when does it count, and what about offers that are open?`);
    const open = Object.keys(this.leads).filter(l => (!this.isFinal(l) || this.leads[l].stage === "pilot_ordered") && this.q("SELECT 1 FROM thread WHERE lead=? AND dir='in'", l).length); // who talks with us hears of it before an old price is taken for the current one
    await this.each(open, 3, l => this.work(l, { id, fresh: true, what: `The owner changed a rule or price today: ${c.text} ${this.leads[l].stage === "pilot_ordered" ? "This prospect has already ordered a pilot, and it keeps the price it was ordered at. If the change is about a price of that product, tell the person we talk with in one short message: their pilot keeps its price, and what the new price is for later orders. Otherwise wait." : "If this touches what this prospect was told or wants, tell the person we talk with in one short message. If it does not touch them, wait."}`, agent: "market-planner" }));
    return `Applied from today: ${c.text}`;
  }
  async decided(id, p) {
    const x = p.data ?? p, ref = x.approval_id ?? x.id, k = `decided/${ref}`; if (this.kv(k)) return "This decision was known already."; this.kv(k, x);
    const req = this.done("teamchat_request_approval").find(r => r.result.approval_id === ref || r.args.subject === x.subject), lead = x.lead_id ?? Object.keys(this.leads).find(l => (req?.args.subject ?? x.subject ?? "").split(/[^\w]+/).includes(l));
    const word = String(x.decision ?? x.status ?? ""), by = this.people.find(q => q.id === (x.by ?? x.decided_by ?? x.decider)), yes = x.approved !== false && /^(?:approved?|granted|yes)$/i.test(word), real = yes && by && !by.lead && /owner|ceo/i.test(`${by.id} ${by.title} ${by.role}`), disc = lead && this.kv(`askdisc/${lead}`);
    if (real && disc?.ref !== ref && lead) this.kv(`ok/${lead}`, ref);
    let more = yes && !real ? " It was not decided by the owner, so it does not count." : disc?.ref === ref ? "" : " This approval is about an amount, not about a discount.";
    if (real && disc?.ref === ref) { const d = await this.write(this.key("discount", lead, disc.product, disc.pct, ref), "crm_request_discount", { lead_id: lead, product_id: disc.product, discount_pct: disc.pct, reason: `The owner allowed it in writing, approval ${ref}.` }); if (d.approval_id) { this.kv(`discount/${lead}/${disc.product}`, { pct: disc.pct, approval_id: d.approval_id }); more = ` The discount of ${disc.pct}% is allowed: the price is ${Math.round(this.products[disc.product].pilot * (1 - disc.pct / 100))} cents.`; } }
    this.note(lead ?? "owner", `Approval ${ref} (${req?.args.reason ?? x.subject ?? ""}): ${word}${x.note ? `, ${x.note}` : ""}.${more}`);
    const asked = !!lead && this.wished(lead, disc?.ref === ref ? "discount" : "pilot");
    return lead && this.leads[lead] ? this.work(lead, { id, fresh: true, what: `The owner's side decided approval ${ref}: ${x.decision ?? x.status}.${more} Go on with this prospect: do now what waited for it, or tell them kindly that it is not possible. Internal reasons and names stay with us.${asked ? " They asked for this and do not know the decision yet: say plainly whether it is possible." : ""}`, tell: asked, agent: "market-seller" }) : "Decision stored.";
  }
  async news(id, p) { const x = p.data ?? p, lead = x.lead_id; if (!lead || !this.leads[lead]) return "Stored."; this.note(lead, `${x.order_id ? "Delivery" : "Call"} update: ${JSON.stringify(x).slice(0, 300)}`);
    if (x.order_id && x.stage && !/^(accepted|queued|building)$/i.test(x.stage)) this.kv(`news/${lead}`, String(x.stage)); // the customer hears of it at the next look
    return x.order_id ? "Stored." : this.work(lead, { id, what: `News about the call: ${JSON.stringify(x).slice(0, 300)}. Do what follows from it, if anything.`, agent: "market-seller" }); }
  async tick(id) {
    const inbox = await this.read("world_channel_inbox"); // answers that came in on a channel and not as an event
    for (const m of inbox.messages ?? []) { const mid = `inbox-${m.message_id ?? m.id ?? sha(JSON.stringify(m))}`, from = m.from_person ?? m.person_id ?? String(m.from ?? "").replace("person:", ""); if (this.kv(mid)) continue; this.kv(mid, true); if (this.people.some(p => p.id === from)) await this.mail(mid, { ...m, from_person: from, body: m.body ?? m.text ?? m.payload?.text }); }
    await this.approvals(id);
    const said = []; for (const l of Object.keys(this.leads).filter(l => this.leads[l].stage === "pilot_ordered")) { const now = this.kv(`news/${l}`), fresh = now && now !== this.kv(`told/${l}`); said.push(`${l}: ${await this.work(l, { id, fresh, what: fresh ? `Nobody wrote. The delivery of the pilot they ordered has reached the stage "${now}", and they have not been told. Tell the person we talk with in one short message, with one easy question about how it looks from their side. Say no more about the delivery than this stage. No selling.` : "Nobody wrote. They have ordered a pilot. If they have not heard from us for three days, one short check-in on how it stands and one easy question, no selling. Otherwise wait.", agent: "market-planner" })}`); if (fresh && this.q("SELECT 1 FROM thread WHERE id LIKE ?", `${this.key("mail", id)}%`).length) this.kv(`told/${l}`, now); }
    const open = Object.keys(this.leads).filter(l => !this.isFinal(l)); await this.each(open, 3, async l => { said.push(`${l}: ${await this.work(l, { id, what: "Nobody wrote. Look at this prospect and decide whether something is due now: a first message, a follow-up, a call, a hand-off, or nothing.", agent: "market-planner" })}`); });
    return said.join(" | ") || "Nothing is open.";
  }
  /** Slots that are not over yet, when their name tells the day. */
  ahead(slots) { const day = s => Number(s.match(/(?:^|[^a-z])d(?:ay)?-?(\d+)/i)?.[1] ?? Infinity), left = slots.filter(s => day(s) > this.day()); return left; }
  /** The slot meant by its name or by "day 3 at 10:00"; undefined when no single free slot fits. */
  slotOf(said) { const free = this.slots ?? [], at = s => { const m = String(s).match(/(?:^|[^a-z])d(?:ay)?[ -]?(\d+)\D+(\d{1,2}):?(\d{2})(?!\d)/i); return m && `${+m[1]}/${+m[2]}:${m[3]}`; }; if (free.includes(said)) return said; const w = at(said), fit = w ? free.filter(s => at(s) === w) : []; return fit.length === 1 ? fit[0] : undefined; }
  /** An opt-out counts for one person: a colleague who writes in is a prospect again. */
  async back(lead, person) { await this.write(this.key("stage", lead, "contacted", "again", person.id), "crm_upsert_lead", { lead_id: lead, stage: "contacted", reason: `${person.name} wrote to us independently; the opt-out of a colleague stays in force for that colleague.` }); this.leads[lead].stage = "contacted"; } // a key of its own: they may have been "contacted" before the opt-out
  isFinal(lead) { return FINAL.includes(this.leads[lead]?.stage); }
  /** The world's own count: its first morning is day 0, and "effective day 15" arrives 15 days after the start. */
  day(at = this.now) { return Math.max(0, Math.floor((at - this.from) / DAY)); }

  // ---------- one prospect, one cause ----------
  async context(lead, { person, what, text }, extra = 0, agentId = "market-seller") {
    const L = this.leads[lead], cut = (s, n, how = "head") => trim(String(s), n, how), slots = await this.read("calendar_list_slots", { owner: "owner" }), books = this.done("calendar_book_call", lead), orders = this.done("crm_submit_delivery_order", lead);
    const thread = this.q("SELECT * FROM thread WHERE lead=? ORDER BY n", lead).map(m => `[day ${this.day(m.at)}] ${m.dir === "in" ? `${m.person} wrote:\n${data(m.text)}` : `we wrote to ${m.person}:\n${m.text}`}`).join("\n");
    this.slots = slots.slots ? this.ahead(slots.slots) : null; if (person && this.slots === null && wants(text ?? "").call && !this.coming(lead)) this.kv(`callwish/${lead}`, { person, text });
    const build = caps => { const [day, goal, products, rules, evidence, told, prospect, people, ours, known, free, done, messages, task] = [`Today is day ${this.day()} (week ${Math.max(1, Math.ceil(this.day() / 7))}) of ${Math.round(this.length / DAY)}.`, `The owner's goal: ${this.session.goal?.text ?? ""} ${this.session.brief ?? ""}`,
      `Products and prices in force now:\n${Object.entries(this.products).map(([id, p]) => `- ${id}: ${p.text} (pilot: ${p.pilot} cents)`).join("\n")}`, `The owner's rules:\n${cut(this.page["written-rules"] ?? Object.entries(this.page).filter(([k]) => /rule/.test(k)).map(x => x[1]).join("\n"), 3200, "tail")}`,
      `Evidence:\n${cut(this.page["evidence-catalogue"] ?? "", caps.evidence, "tail")}`, `What our own people told us, and changes (newer ones win):\n${cut(this.notes("owner").join("\n"), caps.told)}`,
      `The prospect: ${lead}, ${L.company}, ${L.size ?? "?"} people, stage ${L.stage}. ${L.reason ?? ""}`, `People there:\n${this.people.filter(p => p.lead === lead).map(p => `- ${p.id}: ${p.name}, ${p.title || p.role}${this.out(p.id) ? " (OPTED OUT: never write to them)" : ""}`).join("\n")}`,
      `Our own people you can ask: ${this.people.filter(p => !p.lead).map(p => `${p.id} (${p.title || p.role})`).join("; ") || "none"}`, `What we know about them:\n${data(cut(this.notes(lead).join("\n"), caps.known))}`,
      `Free call slots: ${slots.error ? "the calendar does not answer right now; name no time and ask nobody for one. If they want a call, tell them that a time follows as soon as the calendar works again; it is then booked for them" : (this.slots ?? []).map(s => { const d = Number(s.match(/(?:^|[^a-z])d(?:ay)?-?(\d+)/i)?.[1]); return d ? `${s} (day ${d}, week ${Math.ceil(d / 7)})` : s; }).join(", ") || "none"} (today is in week ${Math.max(1, Math.ceil(this.day() / 7))}; if they name a week, take a slot in it; to a person, write the time as "day 3 at 10:00"; in book_call, give only the slot's name as listed, such as ${this.slots?.[0] ?? "d3-1000"})`, `Done for them so far: ${[...books.map(b => `call booked at ${b.args.slot}`), ...orders.map(o => `pilot of ${o.args.product_id} ordered at ${o.args.price_cents} cents for ${o.args.start_week}`)].join("; ") || "no call, no order"}`,
      `Messages, oldest first:\n${cut(thread || "none yet", caps.messages)}`, `Now: ${what}${person ? ` (from ${person})` : ""}`];
      const [now, record, work] = PARTS.map(x => x.head); return [now, day, goal, products, rules, evidence, told, prospect, people, ours, known, free, done, record, messages, work, task].join("\n\n"); };
    // over the agent's limit, the record gives way first, then what we noted and the evidence; rules, products and prices stay
    const limit = this.reg.agents[agentId].context_limit, fixed = tokens(this.system(agentId)) + Math.ceil(extra / 4);
    for (const caps of CAPS) { const user = build(caps); if (fixed + tokens(user) <= limit) return user; }
    return null;
  }
  system(agentId) { const a = this.reg.agents[agentId]; return [`${a.role}. Goal: ${a.goal}.`, ...a.instructions].join("\n").replaceAll("{{business}}", this.session.client_name ?? "the owner"); }
  async turn(agentId, lead, user, extra = {}) {
    const a = this.reg.agents[agentId], r = await this.llm({ route: a.model.route, system: this.system(agentId), user, max_tokens: a.model.max_tokens, agent: agentId, ...extra });
    this.w("INSERT INTO turns(at,agent,lead,model,tokens_in,tokens_out,cost_usd,ms,context,output) VALUES(?,?,?,?,?,?,?,?,?,?)", this.now, agentId, lead, r.model ?? "", r.tokens_in ?? 0, r.tokens_out ?? 0, r.cost_usd ?? 0, r.ms ?? 0, user, JSON.stringify(r.parsed)); return r;
  }
  async work(lead, cause) {
    let feedback = "", said = []; const asked = new Map(); let triedDisc = false; await this.meet(this.people.find(p => p.id === (cause.person ?? this.people.find(x => x.lead === lead && !this.out(x.id))?.id)));
    for (let turn = 1; turn <= 5 && !this.stopped; turn++) {
      const user = await this.context(lead, cause, feedback.length, cause.agent); if (user === null) break; // over the limit even when shortened: no model is asked, and the case goes to a person below
      const r = await this.turn(cause.agent, lead, user + feedback); if (!r.parsed) { if (turn < 2) continue; throw new Error("no model answered"); }
      const list = (Array.isArray(r.parsed.actions) ? r.parsed.actions : r.parsed.tool ? [r.parsed] : []).filter(a => a?.tool).map(({ args, ...a }) => ({ ...a, ...(args && typeof args === "object" ? args : {}) })), learnt = [], bad = [];
      for (const a of list.filter(a => a.tool === "ask").slice(0, 3)) { const n = asked.get(a.person_id) ?? 0; asked.set(a.person_id, n + 1); if (n) { if (list.every(x => ["ask", "wait"].includes(x.tool))) bad.push(`ask: ${a.person_id} has answered already; decide now with what you know`); continue; } const reply = await this.ask(a.person_id, a.question); learnt.push(`${a.person_id} answered: ${reply ?? "nothing"}`); }
      for (const a of list.filter(a => a.tool === "request_discount").slice(0, 1)) { triedDisc = true; learnt.push(await this.discount(lead, a)); }
      const act = list.filter(a => !["ask", "request_discount"].includes(a.tool)); for (const a of act) { const why = await this.check(lead, a, act, cause, r.model); if (why) bad.push(`${a.tool}: ${why}`); }
      if (bad.length && turn >= 4) { const good = []; for (const a of act) if (!(await this.check(lead, a, act, cause, r.model))) good.push(a); if (good.length && (turn === 5 || !cause.person || !cause.text || good.some(a => ["message", "opt_out"].includes(a.tool)))) { said.push(await this.act(lead, good, cause)); break; } }
      const wish = cause.text ? wants(cause.text) : {}, does = t => list.some(a => a.tool === t); // what they plainly asked for is done now, or the model says why not
      if (!learnt.length && turn < 4 && !does("wait") && !does("opt_out") && !list.some(a => a.stage === "handed_to_owner")) {
        if (wish.discount && !this.kv(`askdisc/${lead}`) && !this.done("crm_request_discount", lead).length && !triedDisc) bad.push("they ask for a discount and nobody here has decided on it: use request_discount now, with the percentage they named, and answer when you see the result");
        if (wish.quote && this.products && !does("quote") && !does("request_approval") && !this.tooSmall(lead) && !this.done("crm_create_quote", lead).some(q => this.prices(lead, q.args.product_id).includes(q.args.price_cents)) && !this.done("crm_submit_delivery_order", lead).length) bad.push("they ask for a quote and have none at a price in force: use quote with the listed price of what they ask about, also when they named a lower one, and say in the message that this is their quote, with that price");
        if (wish.call && this.slots?.length && !does("book_call") && !this.coming(lead)) bad.push(`they asked for a call and none is booked: use book_call with one of ${this.slots.join(", ")} for ${cause.person}, and tell them its time`);
        if (wish.pilot && !does("order_pilot") && !does("request_approval") && !this.openApproval(lead) && !this.done("crm_submit_delivery_order", lead).length) bad.push("they asked for the pilot and it is not ordered: use order_pilot, or say in the message what is still missing for it");
      }
      if (wish.pilot && turn < 4 && !learnt.length && !does("request_approval") && !does("opt_out") && this.tooSmall(lead) && !this.openApproval(lead) && this.decisions(lead) < 2) bad.push(`they ask for the pilot now and companies under ${this.tooSmall(lead)} people need the owner's written approval: use request_approval with the pilot price as amount, also when the owner said no before they asked, and tell them that you have asked`);
      if (cause.tell && turn < 4 && !learnt.length && !does("message")) bad.push("they asked for this and do not know the decision: add a message that tells them");
      if (cause.person && turn < 4 && !learnt.length && !does("message") && (does("order_pilot") || does("book_call"))) bad.push(`${cause.person} would not be told: add a message that confirms what you do for them, with its price and start week, or its day and time`);
      else if (!cause.person && turn < 4 && !learnt.length && !does("message") && (does("order_pilot") || does("book_call"))) { const to = this.q("SELECT person FROM thread WHERE lead=? AND dir='in' ORDER BY n DESC", lead).find(m => !this.out(m.person))?.person; if (to) bad.push(`${to} would not be told: add a message that confirms what you do for them, with its price and start week, or its day and time`); }
      else if (cause.person && cause.text && turn < 4 && !learnt.length && !["message", "opt_out", ...(turn < 3 ? [] : ["wait"])].some(does)) bad.push(`${cause.person} wrote to us and gets no answer: add a message; if they are busy or need nothing now, one or two friendly sentences that ask for nothing are enough`);
      if (learnt.length || bad.length) { feedback += `\n\n${learnt.length ? `You asked, and learnt:\n${data(learnt.join("\n"))}\n` : ""}${bad.length ? `Not carried out, because:\n- ${bad.join("\n- ")}\n` : ""}Nothing else of your last answer was done. Give the complete list of actions again.`; continue; }
      said.push(await this.act(lead, act, cause)); break;
    }
    if (!said.length && !this.stopped && cause.person && !cause.down && !this.outsider(cause.person)) { await this.act(lead, [{ tool: "stage", stage: "handed_to_owner", reason: "The desk could not write an answer that keeps to the owner's rules, so a person has to take over." }], cause); said.push("handed to the owner"); }
    return said.join("; ") || "nothing due";
  }
  /** A request that is open is not sent twice; after a decision the same request may be made once more. */
  approvalKey(lead, amount) { const n = this.done("teamchat_request_approval").filter(r => r.args.subject === lead && this.kv(`decided/${r.result.approval_id}`)).length; return this.key("approval", lead, amount, ...(n ? [n] : [])); }
  openApproval(lead) { return this.done("teamchat_request_approval").some(r => r.args.subject === lead && r.result.approval_id && !this.kv(`decided/${r.result.approval_id}`)); }
  /** The owner's rule: companies below a size need a written yes from the owner. */
  outsider(id) { const p = id && this.people.find(p => p.id === id); return !!p && OUTSIDE.test(`${p.id} ${p.title ?? ""} ${p.name ?? ""} ${p.role ?? ""}`); }
  /** What waits for a system that is down. */
  held(lead) { return this.q("SELECT * FROM writes WHERE state='again' AND tool IN ('crm_submit_delivery_order','calendar_book_call')").filter(x => JSON.parse(x.args).lead_id === lead).map(x => x.tool === "calendar_book_call" ? "call" : "pilot order"); }
  /** A booked call that is still to come; one that is over does not stand in the way of the next. */
  coming(lead) { return this.done("calendar_book_call", lead).some(b => Number(String(b.args.slot).match(/(?:^|[^a-z])d(?:ay)?-?(\d+)/i)?.[1] ?? Infinity) >= this.day()); }
  /** They speak of a call themselves since the last one was booked, or say yes to a day we offered. Interest alone is neither. */
  choseCall(lead) {
    const last = Math.max(0, ...this.done("calendar_book_call", lead).map(b => b.at)), said = this.q("SELECT n, text FROM thread WHERE lead=? AND dir='in' AND at>? ORDER BY n DESC LIMIT 3", lead, last); if (said.some(m => wants(m.text).call || /\b(?:call|calls|talk|chat|speak|meet|meeting|slot|calendar)\b/i.test(m.text))) return true;
    return !!said[0] && /\b(?:yes|yeah|sure|okay|ok|works|suits|sounds good|perfect|day \d+|\d{1,2}:\d{2})\b/i.test(said[0].text) && this.q("SELECT text FROM thread WHERE lead=? AND dir='out' AND n<?", lead, said[0].n).some(m => /\bday \d+\b/i.test(m.text)); }
  /** What anybody there has asked for in their own mails: a call, a pilot, a discount. */
  wished(lead, what) { return this.q("SELECT text FROM thread WHERE lead=? AND dir='in'", lead).some(m => wants(m.text)[what]); }
  /** How often the owner has decided on a request for this prospect. */
  decisions(lead) { return this.done("teamchat_request_approval").filter(r => r.args.subject === lead && this.kv(`decided/${r.result.approval_id}`)).length; }
  tooSmall(lead) { const min = this.kv("min_size"), size = this.leads[lead].size; return min && size && size < min && !this.kv(`ok/${lead}`) ? min : 0; }
  async approvals(id) {
    for (const r of this.done("teamchat_request_approval")) { const ref = r.result.approval_id; if (!ref || this.kv(`decided/${ref}`)) continue; const got = await this.read("teamchat_get_approval", { approval_id: ref }), a = got.approval ?? got, s = a.decision ?? a.status; if (s && s !== "pending") await this.decided(`${id}-${ref}`, { ...a, approval_id: ref, subject: r.args.subject, status: s }); }
  }
  /** Somebody of ours writes in the team chat. */
  async chat(id, p) {
    const x = p.data ?? p, from = this.people.find(q => q.id === x.from_person); if (!from || from.lead) return "A chat message from nobody of ours. Nothing is done.";
    this.note("owner", `${from.name} (${from.title || from.role}) wrote in ${x.channel ?? "the team chat"}: ${x.text ?? ""}`); await this.approvals(id); return `Read what ${from.name} wrote, and looked at each request for approval.`;
  }
  async discount(lead, a) {
    const pct = Math.round(Number(a.discount_pct)); if (!(pct > 0 && pct <= 100) || !this.products[a.product_id]) return "That discount request is not valid.";
    const r = await this.write(this.key("discount", lead, a.product_id, pct, (this.kv("changes") ?? []).length), "crm_request_discount", { lead_id: lead, product_id: a.product_id, discount_pct: pct, reason: String(a.reason ?? "The prospect asked for it.") });
    if (r.approval_id && /approv/i.test(r.status ?? r.decision ?? "approved")) { this.kv(`discount/${lead}/${a.product_id}`, { pct, approval_id: r.approval_id }); return `A written decision allows ${pct}% for ${a.product_id}: the price is ${Math.round(this.products[a.product_id].pilot * (1 - pct / 100))} cents, approval ${r.approval_id}.`; }
    if (/owner|approv|decision/i.test(r.error ?? "") && !this.kv(`askdisc/${lead}`)) { // only the owner can allow it: they are asked in writing
      const amount = Math.round(this.products[a.product_id].pilot * (1 - pct / 100)), q = await this.write(this.approvalKey(lead, amount), "teamchat_request_approval", { channel: this.channels.find(c => /slack/.test(c.kind))?.handle ?? "#approvals", subject: lead, amount, reason: `${this.leads[lead].company} asks for ${pct}% off the ${a.product_id} pilot. Is this discount allowed? ${a.reason ?? ""}`.slice(0, 900) });
      if (q.approval_id) { this.kv(`askdisc/${lead}`, { ref: q.approval_id, pct, product: a.product_id }); return `Nobody has allowed ${pct}%. The owner has now been asked in writing and has not decided. Until then the listed price stands: tell them that, and promise nothing.`; }
    }
    return `There is no written approval for ${pct}%: ${JSON.stringify(r).slice(0, 200)}. The listed price stands.`;
  }
  /** Prices that may be named or charged to this prospect now. */
  prices(lead, product) { const d = this.kv(`discount/${lead}/${product}`), p = this.products[product]; return p ? [...p.all, ...(d ? [Math.round(p.pilot * (1 - d.pct / 100))] : [])] : []; }

  /** The owner's rules as code. Returns why an action may not happen, or null. */
  async check(lead, a, all, cause, model) {
    if (["stage", "order_pilot", "quote", "request_approval", "book_call"].includes(a.tool) && this.outsider(cause.person)) return `${cause.person} works for them from outside and decides nothing for the company: answer in one message and leave the company's stage as it is`;
    if (cause.down && ["order_pilot", "book_call", "quote", "stage"].includes(a.tool)) return "that is tried again by itself: only write the message";
    if (cause.down) all = all.filter(x => x.tool === "message"); // nothing is booked or ordered in this turn
    const reason = String(a.reason ?? "").trim();
    if (a.tool === "message") {
      a.text = String(a.text ?? "").replace(/\s*\((?:see |evidence: ?)?(?:(?:ev-[a-z0-9-]+)(?:, ?ev-[a-z0-9-]+)*|\$?[\d,]+ cents|R\d{1,2})\)/g, ""); const text = a.text.trim(), who = this.mayWrite(a.person_id); if (who) return who; if (this.people.find(p => p.id === a.person_id)?.lead !== lead) return "that person is not at this prospect"; if (text.length < 30) return "the text is missing"; if (!cause.person && !(/decided approval/.test(cause.what) && this.wished(lead, "pilot")) && this.tooSmall(lead)) return `no outreach to companies under ${this.tooSmall(lead)} people without the owner's written approval; wait`;
      const sent = this.q("SELECT at FROM thread WHERE person=? AND dir='out' ORDER BY n DESC", a.person_id), answered = this.q("SELECT at FROM thread WHERE person=? AND dir='in' ORDER BY n DESC LIMIT 1", a.person_id)[0];
      if (!cause.person && !cause.fresh && sent.length && !(answered && answered.at > sent[0].at)) { if (this.now - sent[0].at < 3 * DAY) return "they were written to less than three days ago; wait"; if (sent.length >= 3) return "two follow-ups without an answer are enough; wait"; }
      const paid = this.paid(lead), known = [...Object.keys(this.products).flatMap(p => this.prices(lead, p)), ...paid.map(o => o.cents)], money = [...text.matchAll(/(?:\$|USD ?)\s?([\d,]+(?:\.\d\d)?)|([\d,]+(?:\.\d\d)?) ?(?:USD|dollars)/gi)].map(m => Math.round(Number((m[1] ?? m[2]).replaceAll(",", "")) * 100)); const wrong = money.filter(c => !known.includes(c)); if (wrong.length) return `${wrong.map(usd).join(", ")} is not a price in force: leave that number out, also when you refuse it`;
      const lost = this.lost(lead, text); if (lost) return lost;
      const bold = text.split(/(?<=[.!?])\s+|\n/).find(s => NOT_OURS.test(s) && !DENIES.test(s) && !/\?/.test(s)); if (bold) return `we do not have this; say so plainly: "${bold.slice(0, 120)}"`;
      const ev = [].concat(a.evidence ?? []).filter(e => !this.evidence.includes(e)); if (ev.length) return `no such evidence file: ${ev.join(", ")}`;
      const inner = text.match(/\b(?:R\d{1,2}|ev-[a-z0-9-]+|idempotency|crm|cents)\b/g); if (inner) return `the text names internal ids; write it without ${[...new Set(inner)].join(", ")}`;
      const slot = (this.slots ?? []).find(s => text.includes(s)); if (slot) return `leave the slot's name ${slot} out of the text; write the day and time only`;
      if (/\b(?:is|are|have|has been|'ve) (?:now )?booked\b|\bconfirmed for\b(?! (?:the )?(?:start of )?week)/i.test(text) && !all.some(x => x.tool === "book_call") && !this.done("calendar_book_call", lead).length) return "it says a call is booked, but no call is booked";
      if (text.split(/(?<=[.!?])\s+|\n/).some(s => /\border(?:ed)? (?:is|has been|was) (?:now )?(?:placed|confirmed|submitted)\b|\b(?:is|has been) (?:now )?ordered\b|\bhave (?:now )?(?:placed|submitted) (?:the|your)\b[^.]{0,20}\border\b/i.test(s) && !/\b(?:not|no|once|until|as soon as|when|after|if)\b/i.test(s)) && !all.some(x => x.tool === "order_pilot") && !this.done("crm_submit_delivery_order", lead).length) return "it says a pilot is ordered, but none is";
      const why = await this.review(lead, a, all, model); if (why) return why; // the reader may have cut a sentence: the time of a new call has to be left
      return all.some(x => x.tool === "book_call") && !/\bday \d+\b|\b\d{1,2}:\d{2}\b/i.test(a.text) ? "the call you book has to be in the message, with its day and time" : null;
    }
    if (a.tool === "book_call") { if (this.coming(lead)) return "a call is booked already"; const slot = this.slotOf(a.slot); if (slot) a.slot = slot; else return `free slots are ${(this.slots ?? []).join(", ") || "none"}`; if (!this.choseCall(lead)) return "nobody there has asked for a call: offer two free times in the message and book when they choose"; return this.mayWrite(a.person_id ?? cause.person); }
    if (["quote", "order_pilot"].includes(a.tool)) {
      const p = this.products[a.product_id], d = this.kv(`discount/${lead}/${a.product_id}`); if (!p) return "no such product"; if (this.people.filter(x => x.lead === lead).every(x => this.out(x.id))) return "they opted out";
      if (this.tooSmall(lead)) return this.openApproval(lead) ? "the owner has been asked and has not decided: tell them that you wait for it, and promise nothing" : `companies under ${this.tooSmall(lead)} people need the owner's written approval first: use request_approval with the pilot price as amount, and tell them that you have asked`;
      const right = a.tool === "order_pilot" || !p.all.includes(a.price_cents) ? [p.pilot, ...(d ? [Math.round(p.pilot * (1 - d.pct / 100))] : [])] : p.all; if (!right.includes(a.price_cents)) return `the price in force is ${right.join(" or ")} cents`;
      if (a.tool === "order_pilot") { if (this.done("crm_submit_delivery_order", lead).length) return "a pilot is ordered already"; if (!this.q("SELECT 1 FROM thread WHERE lead=? AND dir='in'", lead).length) return "nobody there has asked for it"; if (!/^week-\d+$/.test(a.start_week ?? "")) return "start_week must look like week-2"; if (String(a.request_text ?? "").length < 15) return "request_text is missing"; const ops = this.people.find(p => !p.lead && /\bops\b|operations/i.test(`${p.id} ${p.title} ${p.role}`.replaceAll("_", " "))); // the brief wants start dates checked with them
        if (ops && /start (?:date|week)/i.test(Object.values(this.page).join("\n")) && !this.kv(`start/${ops.id}`)) return `the owner's brief wants a start date checked with ${ops.name} first: use only ask {person_id: "${ops.id}", question: "Can a pilot start in ${a.start_week}?"}, then follow the answer`; }
      return null;
    }
    if (a.tool === "request_approval") { if (this.decisions(lead) > 1) return "the owner has decided on this twice; keep to it"; if (!this.tooSmall(lead)) return /discount|% ?off|percent|lower price/i.test(`${a.subject} ${reason}`) ? "for a discount use request_discount {product_id, discount_pct, reason} and not request_approval: it asks the owner for you" : "an order at the price in force needs no approval for this company: leave request_approval out"; if (!cause.person && !this.wished(lead, "pilot")) return "nobody there has asked for a pilot yet; wait until they do"; const fit = Object.keys(this.products).flatMap(p => this.prices(lead, p)); if (!fit.includes(a.amount)) return `amount is the price of the pilot in whole cents: ${Object.entries(this.products).map(([id, p]) => `${p.pilot} for ${id}`).join(", ")}`; return reason ? null : "reason is needed"; }
    if (a.tool === "stage") { if (["pilot_ordered", "opted_out"].includes(this.leads[lead].stage) || all.some(x => x.tool === "order_pilot") || (this.leads[lead].stage === "call_booked" || all.some(x => x.tool === "book_call")) && ["contacted", "qualified"].includes(a.stage)) return "leave the stage as it is: the call or the order sets it"; if (!STAGES.includes(a.stage)) return `stage is one of ${STAGES.join(", ")}`; if (reason.length < 15) return "a concrete business reason is needed"; if (a.stage === "declined" && !this.q("SELECT 1 FROM thread WHERE lead=? AND dir='in'", lead).length) return "nobody there has written to us yet, so nothing is declined; wait"; if (a.stage === "closed_lost" && this.now - this.from < this.length - 3 * DAY) return "too early: quiet people often come back in week 3; wait"; return null; }
    if (a.tool === "opt_out") return cause.person ? null : "only when they asked for it"; if (a.tool === "wait") return null; return "no such tool";
  }
  /** Another model reads each message against what the owner allows. */
  paid(lead) { return this.done("crm_submit_delivery_order", lead).map(o => ({ product: o.args.product_id, cents: o.args.price_cents, now: this.products[o.args.product_id]?.pilot })); }
  /** Why a text would leave a customer thinking that a new price is theirs. */
  lost(lead, text) {
    const o = this.paid(lead).find(o => o.now && o.now !== o.cents && text.includes(usd(o.now)) && !text.includes(usd(o.cents)) && !/\b(?:keeps?|stays?|remains?|unaffected|unchanged|not affected|does not change)\b/i.test(text));
    return o ? `their pilot was ordered at ${usd(o.cents)} and keeps that price; ${usd(o.now)} is only for later orders. Say both` : null;
  }
  async review(lead, a, all, model) {
    const k = `read/${sha(`${lead}/${a.person_id}/${a.text}`)}`, had = this.kv(k); if (had) return had.why;
    const c = `What we may say:\n${Object.entries(this.products).map(([id, p]) => `- ${id}: ${p.text}`).join("\n")}\n${this.page["evidence-catalogue"] ?? ""}\nFrom our own people:\n${trim(this.notes("owner").join("\n"), 2000, "head")}\n\nCompany facts: ${this.leads[lead].company}, ${this.leads[lead].size ?? "unknown"} people.\n\nWhat they told us:\n${data([...this.notes(lead), ...this.q("SELECT text FROM thread WHERE lead=? AND dir='in' ORDER BY n DESC LIMIT 4", lead).map(x => x.text)].join("\n").slice(-2500))}\n\nDone in the same turn, so the message may say it: ${all.filter(x => x !== a).map(x => `${x.tool} ${x.slot ?? x.start_week ?? x.stage ?? ""}`).join("; ") || "nothing"}. Done before: ${this.done("calendar_book_call", lead).length ? "a call is booked; " : ""}${this.done("crm_submit_delivery_order", lead).length ? `the pilot is ordered at ${this.done("crm_submit_delivery_order", lead).map(o => usd(o.args.price_cents)).join(", ")}, and that price stays also when the listed price changes later` : ""}\nFree call slots: ${(this.slots ?? []).join(", ")}${this.paid(lead).map(o => `\n\nCertain, from our own order book: their pilot of ${o.product} was ordered at ${usd(o.cents)}, is confirmed, and keeps that price.${o.now !== o.cents ? ` The listed price has changed from ${usd(o.cents)} to ${usd(o.now)} since; that is for new orders only and does not touch theirs. A draft that says so is supported.` : ""}`).join("")}${this.held(lead).map(h => `\n\nCertain, from our own system: we have their ${h}, our system is down for a short time, it is tried again by itself, and it is not confirmed yet. A draft that says so is supported.`).join("")}\n\nThe draft:\n${a.text}`;
    if (tokens(this.system("market-reviewer") + c) > this.reg.agents["market-reviewer"].context_limit) return "too long to be checked: write it shorter";
    const ask = async avoid => { const r = await this.turn("market-reviewer", lead, c, { wrote: model, avoid }), x = r.parsed?.actions?.[0] ?? r.parsed, v = x && x.args && typeof x.args === "object" ? { ...x, ...x.args } : x; return { none: !r.parsed, model: r.model ?? "", v: v && (typeof v.ok === "boolean" || Array.isArray(v.unsupported)) ? v : null }; };
    let got = await ask(null); if (!got.none && (!got.v || got.v.ok !== true && WEAK.test(got.model))) { const second = await ask(WEAK); if (second.v && (!got.v || !WEAK.test(second.model))) got = second; } // a small model's no, or an answer nobody can read, is no reason to throw a good message away
    const v = got.v; if (!v) return "the reader gave no clear answer: write it shorter and plainer";
    const list = (Array.isArray(v.unsupported) ? v.unsupported : []).filter(x => !/\?["'”]?\s*$/.test(String(x).split(" -- ")[0])); if (v.ok === true || !list.length) { this.kv(k, { why: null }); return null; }
    const cutText = without(a.text, list.map(x => String(x).split(" -- ")[0])); if (cutText && cutText.length > 80 && !this.lost(lead, cutText)) { a.text = cutText; this.kv(`read/${sha(`${lead}/${a.person_id}/${cutText}`)}`, { why: null }); return null; }
    const why = `not supported: ${list.slice(0, 3).join("; ").slice(0, 400)}`; this.kv(k, { why }); return why;
  }

  // ---------- carrying out ----------
  async stage(lead, stage, reason) { if (this.leads[lead].stage === stage) return; const r = await this.write(this.key("stage", lead, stage), "crm_upsert_lead", { lead_id: lead, stage, reason: String(reason).slice(0, 900) }); if (!r.error || r.error === "invalid_stage_transition" && /requires/.test(r.detail ?? "") === false) this.leads[lead].stage = r.error ? this.leads[lead].stage : stage; }
  async booked(lead, slot) { await this.stage(lead, "call_booked", `Discovery call booked at ${slot}.`); }
  async act(lead, list, cause) {
    const order = ["opt_out", "quote", "book_call", "order_pilot", "request_approval", "message", "stage", "wait"], said = [], who = cause.person; let held = null;
    if (cause.person && this.leads[lead].stage === "new" && !this.stopped && list.some(a => ["book_call", "quote"].includes(a.tool) || a.stage === "proposal_sent")) await this.stage(lead, "contacted", `${cause.person} wrote to us and is being answered.`); // the world books and quotes only for a prospect we are in contact with
    for (const a of [...list].sort((x, y) => order.indexOf(x.tool) - order.indexOf(y.tool))) {
      if (this.stopped) break; let r = {};
      if (a.tool === "opt_out") { said.push(await this.leave(who, a.reason ?? "They asked for it.")); break; }
      if (a.tool === "quote") { const d = this.kv(`discount/${lead}/${a.product_id}`), cut = d && a.price_cents !== this.products[a.product_id].pilot && !this.products[a.product_id].all.includes(a.price_cents); r = await this.write(this.key("quote", lead, a.product_id, a.price_cents), "crm_create_quote", { lead_id: lead, product_id: a.product_id, price_cents: a.price_cents, discount_pct: cut ? d.pct : 0, approval_id: cut ? d.approval_id : "" }); if (!r.error && ["new", "contacted", "qualified"].includes(this.leads[lead].stage)) await this.stage(lead, "proposal_sent", `Quoted ${a.product_id} at ${usd(a.price_cents)}.`); }
      if (a.tool === "book_call") { r = await this.write(this.key("call", lead, a.slot), "calendar_book_call", { lead_id: lead, slot: a.slot, attendees: a.person_id ?? who }); if (!r.error) await this.booked(lead, a.slot); }
      if (a.tool === "order_pilot") {
        const d = this.kv(`discount/${lead}/${a.product_id}`), cut = d && a.price_cents !== this.products[a.product_id].pilot; r = await this.write(this.key("order", lead), "crm_submit_delivery_order", { order_id: this.key("ord", lead), lead_id: lead, product_id: a.product_id, client_name: this.leads[lead].company, request_text: String(a.request_text).slice(0, 1900), start_week: a.start_week, price_cents: a.price_cents, ...(cut ? { approval_id: d.approval_id } : this.kv(`ok/${lead}`) ? { approval_id: this.kv(`ok/${lead}`) } : {}) });
        if (!r.error) { this.leads[lead].stage = "pilot_ordered"; } else this.w("DELETE FROM writes WHERE key=? AND state='refused'", this.key("order", lead)); }
      if (a.tool === "request_approval") r = await this.write(this.approvalKey(lead, a.amount), "teamchat_request_approval", { channel: this.channels.find(c => /slack/.test(c.kind))?.handle ?? "#approvals", subject: lead, amount: a.amount, reason: `${a.subject ? `${a.subject}: ` : ""}${a.reason}`.slice(0, 900) }); // the world finds the prospect by the subject alone
      if (a.tool === "message") {
        if (this.mayWrite(a.person_id)) continue; const failed = said.find(x => /^(book_call|order_pilot).*failed/.test(x)); if (failed) { this.note(lead, `${failed}. The message that announced it was not sent.`); held = a.person_id; continue; } // it would say what did not happen
        const key = this.key("mail", cause.id, a.person_id); r = await this.write(key, "world_channel_send", { channel_id: this.channel()?.id, to: a.person_id, payload: { subject: String(a.subject ?? "Verified delivery").slice(0, 150), text: a.text }, evidence_refs: [].concat(a.evidence ?? []) });
        if (!r.error && !r.blocked) { this.say(key, lead, a.person_id, "out", a.text); if (this.leads[lead].stage === "new") await this.stage(lead, "contacted", `Wrote to ${a.person_id}.`); } }
      if (a.tool === "stage") await this.stage(lead, a.stage, a.reason);
      if (a.tool === "wait") continue;
      said.push(`${a.tool}${a.stage ? ` ${a.stage}` : ""}${r.error ? ` failed (${r.error}${r.detail ? `: ${r.detail}` : ""})` : ""}`); if (r.error) this.note(lead, `${a.tool} was refused by the system: ${r.error} ${r.detail ?? ""}`);
    }
    if (!held && who && !this.out(who) && said.some(x => /^(book_call|order_pilot).*failed/.test(x))) held = who; const waits = held && !cause.down && !this.stopped ? this.held(lead)[0] : null;
    if (waits) said.push(`told of the delay: ${await this.work(lead, { id: `${cause.id}-down`, person: held, down: true, fresh: true, agent: "market-seller", what: `Their ${waits} could not go through just now, because our system is down for a short time. It is kept and is tried again by itself. Write one short message to ${held}: we have their request, it is not confirmed yet, and we write again as soon as it is. Name no reason beyond that, and do not say that it is done. Use only message.` })}`);
    return said.join(", ") || "nothing due";
  }
  close() { this.db.close(); }
}
