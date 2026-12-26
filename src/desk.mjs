// The desk: takes in events, runs the agents that their records name as triggered, and carries out what the policy allows. One executor runs
// every agent. State is written before and after each outside call, so a restart continues and repeats nothing.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { H, DAY, iso, ms, sha } from "./infra.mjs";
import { Registry } from "./registry.mjs";
import { Store } from "./store.mjs";
import { buildContext, SOURCES } from "./context.mjs";
import { decide, nextOpen, isPublicMail, optKeys, outside, personKeys, MAIL } from "./policy.mjs";
import { render, saysStop, saysForget, speaksForCompany, speaksForSelf, onlyThanks, autoReply, whatWeHold, plainStop, plainForget, claimsGrant, saysGeneral, theirWork, picksTime, saysOrderAsked, saysOwnerAsked, slotify, without } from "./text.mjs";
import { callModel } from "./llm.mjs";

const INTERNAL = ["save_research", "contact", "close", "opt_out", "forget", "propose_pilot", "contact_colleague", "save_summary", "no_reply"];
const OPEN = ["contacted", "in_conversation", "call_booked", "pilot_approval"];
const words = t => String(t ?? "").trim().split(/\s+/).filter(Boolean).length;
const LONG = 8, KEEP = 4;
const weekday = t => { const d = new Date(t); return Number.isNaN(+d) ? "" : `${d.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" })} `; };

/** The answer treats their message as a new wish: for a call, or to start. */
const wantsAgain = actions => actions.some(a => ["book_call", "propose_pilot"].includes(a.tool) || a.tool === "reply" && ["wants_call", "picks_time", "wants_pilot"].includes(a.args.intent));
export class Desk {
  constructor({ dir, svc, llm = callModel, version, crash = () => {}, registry, route, parallel = 6 }) {
    this.parallel = parallel; // prospects worked on at the same time; one prospect's events always run in order
    this.dir = dir; this.svc = svc; this.llm = llm; this.crash = crash;
    this.reg = registry ?? new Registry(dir === ":memory:" ? null : dir); this.s = new Store(dir);
    this.version = version ?? this.reg.system.current; this.flags = this.reg.system.versions[this.version];
    this.route = route ?? null; // an experiment can send every trigger to one agent
    if (this.reg.problems.length) this.s.trace(0, "registry.refused", { problems: this.reg.problems });
  }
  goalCount() { return this.s.get("SELECT count(*) n FROM actions WHERE tool='book_call' AND state='done'").n; }
  killed() { return !!this.s.kv("killed") || (existsSync(path.join(this.dir, "KILL")) && readFileSync(path.join(this.dir, "KILL"), "utf8").trim() === "on"); }
  kill(at, by = "owner") { this.s.kv("killed", { at, by }); this.s.trace(at, "kill", { by }); }
  resume(at, by = "owner") { this.s.run("DELETE FROM kv WHERE k='killed'"); this.s.trace(at, "resume", { by }); }

  /** The owner's first name is read as the one the checks in text.mjs know. */
  asIf(text) { return String(text ?? "").replaceAll(this.reg.owner.name.split(" ")[0], "Ines"); }
  // ---------- taking in ----------
  /** An event is stored once, whatever number of times it is delivered. A wish to be left alone takes effect in the same write. */
  ingest(ev, now) {
    return this.s.tx(() => {
      const { id, type, at = now, prospect = null, ...body } = ev;
      const fresh = this.s.run("INSERT OR IGNORE INTO events(id,type,prospect,at,body) VALUES(?,?,?,?,?)", id, type, prospect, ms(at), JSON.stringify(body)).changes;
      if (!fresh) { this.s.trace(now, "event.repeat", { id, type }, "", prospect); return false; }
      if (type === "mail.received" && this.flags.record_first) this.recordMail({ id, at: ms(at), body, prospect }, now); // before any agent runs, so a wish to be left alone never waits for a model
      return true;
    });
  }
  who(email) {
    const e = String(email).toLowerCase();
    for (const r of this.s.all("SELECT id FROM prospects")) { const p = this.s.prospect(r.id), person = p.data.people.find(x => x.email?.toLowerCase() === e); if (person) return { p, person }; }
    const dom = e.split("@")[1]; if (isPublicMail(dom)) return null; for (const r of this.s.all("SELECT id FROM prospects")) { const p = this.s.prospect(r.id); if (p.data.people.some(x => !x.outside && x.email?.split("@")[1] === dom)) return { p, person: null }; }
    return null;
  }
  recordMail({ id, at, body }, now) {
    const hit = this.who(body.from); if (!hit) return null; let { p, person } = hit;
    if (this.s.get("SELECT 1 x FROM messages WHERE id=?", body.message_id ?? id)) return { p, person };
    if (!person) { person = { id: sha(body.from).slice(0, 6), name: body.from_name ?? body.from, role: "colleague", email: body.from }; p.data.people.push(person); this.s.saveProspect(p, now); }
    const thanks = autoReply(body.text) && !saysStop(body.text) && !saysForget(body.text) || this.nothingToAnswer(p, person, body.text);
    this.s.run("INSERT INTO messages(id,prospect,person,dir,at,text,kind,ref) VALUES(?,?,?,'in',?,?,?,?)", body.message_id ?? id, p.id, person.id, at, body.text, thanks ? "thanks" : "reply", id);
    if (!thanks && this.flags.stand_per_person && !p.data.stands?.[person.id]) { this.stand(p, person, "open", now); this.s.saveProspect(p, now); }
    if (thanks) return { p, person }; // it opens nothing again, and the timers that close a quiet conversation keep running
    this.s.run("UPDATE forecasts SET outcome=1, scored_at=? WHERE prospect=? AND kind='p_reply' AND outcome IS NULL", now, p.id);
    this.s.run("UPDATE timers SET state='cancelled' WHERE prospect=? AND state='set' AND type IN ('followup.due','close.quiet','conversation.quiet')", p.id);
    for (const a of this.s.all("SELECT key FROM actions WHERE prospect=? AND tool='send_template' AND state IN ('ready','waiting')", p.id)) this.cancel(a.key, "they answered first", now);
    const [stop, forget] = this.flags.reads_every_mail ? [plainStop, plainForget] : [saysStop, saysForget];
    if (forget(body.text)) { this.optOut(p, person, "company", `message ${id}, read by code`, now, true); this.forget(this.s.prospect(p.id), now); }
    else if (stop(body.text)) this.optOut(p, person, speaksForCompany(body.text) && !(this.flags.stand_per_person && speaksForSelf(body.text)) ? "company" : "person", `message ${id}, read by code`, now);
    else if (this.held(p, person) || this.leftAlone(p, person)) { /* the owner decides first, or they had asked for silence */ }
    else if (p.state === "opted_out" && this.flags.stand_per_person) { p.data.contact = person.id; this.move(p, "in_conversation", `${person.name} wrote; somebody else there had asked to be left alone, for themselves`, now); }
    else if (!["pilot_ordered", "pilot_delivered", "opted_out", "call_booked", "pilot_approval"].includes(p.state) && !this.saidNo(p)) this.move(p, "in_conversation", "they answered", now);
    return { p, person };
  }
  /** They said no to Ines on a call and have not asked for anything new since: whatever they still write is answered, but it does not make them a prospect again. */
  saidNo(p) { return !!(this.flags.no_stays_no && p?.data.said_no && p.state === "declined"); }

  // ---------- when not to answer ----------
  /** Thanks for thanks can go on for ever, above all when the other side is a program too. The first answer to a first message is always read. */
  nothingToAnswer(p, person, text) {
    if (!this.flags.thanks_end_it || ["new", "researched", "contacted"].includes(p.state)) return false;
    const last = this.s.get("SELECT text FROM messages WHERE prospect=? AND person=? AND dir='out' ORDER BY at DESC, rowid DESC", p.id, person.id); if (!last || !this.s.get("SELECT 1 x FROM messages WHERE prospect=? AND person=? AND dir='in'", p.id, person.id)) return false;
    return onlyThanks(text, { names: [person.name, this.reg.owner.name], open: p.state === "pilot_delivered" || /\?|\(UTC\)/.test(last.text) });
  }
  /** Our replies to this person since anything last came of it: a new fact, a promise, a question to the owner, a step towards a call or an order, or the owner's word. */
  repliesInVain(p, person) {
    const at = (sql, ...a) => this.s.get(sql, ...a)?.t ?? 0, since = Math.max(p.data.talk_from?.[person.id] ?? 0,
      at("SELECT max(at) t FROM memory WHERE scope='prospect' AND subject=? AND kind='fact'", p.id), at("SELECT max(at) t FROM promises WHERE prospect=?", p.id), at("SELECT max(at) t FROM actions WHERE prospect=? AND tool='ask_owner'", p.id),
      at("SELECT max(at) t FROM trace WHERE prospect=? AND kind='pipeline' AND json_extract(body,'$.to') IN ('call_booked','pilot_approval','pilot_ordered','pilot_delivered','completed')", p.id));
    return this.s.get("SELECT count(*) n FROM messages WHERE prospect=? AND person=? AND dir='out' AND kind='reply' AND at>?", p.id, person.id, since).n;
  }
  /** The desk waits for the owner's word: about the whole deal, or about one person. */
  held(p, person) { const w = p?.data.waits; return !!w && (!w.person || w.person === person?.id); }
  /** Puts a case to the owner and sends nothing to them until she has answered, whatever they still write. */
  waitForOwner(p, person, { key, why, whole = false }, now, ev) {
    p.data.waits = { ref: key, at: now, ...(whole ? {} : { person: person.id }) }; this.s.saveProspect(p, now);
    for (const a of this.s.all("SELECT key, person, tool FROM actions WHERE prospect=? AND state IN ('ready','waiting')", p.id)) if (["reply", "send_template"].includes(a.tool) && (whole || a.person === person.id)) this.cancel(a.key, "waits for the owner", now);
    this.propose({ key, step: "", tool: "hand_to_owner", args: { why }, forced: true }, { agent: this.reg.agents.conversation, ev, p, person, now, reason: why.slice(0, 200) });
  }
  /** Something new from people whose case is with the owner: she is told, once a day at most. */
  tellWhileHeld(p, person, ev, now) {
    this.propose({ key: `held/${p.id}/${iso(now).slice(0, 10)}`, step: "", tool: "tell_owner", args: { subject: `${p.company} wrote again`, text: `${person.name} wrote while their case waits for you: "${String(ev.body.text ?? "").slice(0, 400)}" They get no answer before you have decided.` }, forced: true }, { agent: this.reg.agents.conversation, ev, p, person, now, reason: "they wrote while the owner decides" });
  }

  // ---------- one company, several people ----------
  /** Asked to be left alone: this person, or everybody at their company. */
  leftAlone(p, person) { return !!this.flags.stand_per_person && !!person && optKeys(p, person, this.flags).some(k => this.s.get("SELECT 1 x FROM optouts WHERE key=?", k)); }
  /** Where each person stands: open, yes (wants a call or the pilot), passed (named somebody else), no, stop. The deal has one state; a no belongs to the person who said it. */
  stand(p, person, is, now) { const was = p.data.stands?.[person.id]; p.data.stands = { ...p.data.stands, [person.id]: { is, at: now, ...(was?.is === is && was.settled ? { settled: true } : {}) } }; }
  others(p, person, ...is) { return p.data.people.filter(x => x.id !== person.id && is.includes(p.data.stands?.[x.id]?.is) && !this.leftAlone(p, x)); }
  /** One person has left the deal and it goes on with a colleague: nothing unasked goes to the one, and the other's conversation still closes when it stays quiet. */
  goOnWith(p, gone, other, now) {
    this.s.run("UPDATE timers SET state='cancelled' WHERE prospect=? AND state='set' AND type IN ('followup.due','close.quiet','conversation.quiet') AND json_extract(body,'$.person')=?", p.id, gone.id);
    if (p.data.contact === gone.id) p.data.contact = other.id; this.s.saveProspect(p, now); this.closeWhenQuiet(p, other, now);
  }
  closeWhenQuiet(p, person, now) { if (!this.s.get("SELECT 1 x FROM timers WHERE prospect=? AND state='set' AND type='close.quiet'", p.id)) this.s.timer(`close/${p.id}/${person.id}/at-${now}`, nextOpen(now + 12 * DAY, this.window()), "close.quiet", p.id, { person: person.id }); }
  /** Reads from an answer where its reader stands, before anything of it is carried out. When one colleague says no and another wants to go on, the desk does not
   *  guess who speaks for the company: the deal waits for the owner. Returns the actions that are left to carry out. */
  takeStand(p, person, actions, ev, now) {
    const reply = actions.find(a => a.tool === "reply"), intent = reply?.args.intent, no = actions.some(a => a.tool === "close" && a.args.outcome === "declined"), said = String(ev.body.text ?? "").replace(/\s+/g, " ").slice(0, 300), was = p.data.stands?.[person.id]?.is;
    const commits = wantsAgain(actions), who = x => `${x.name} (${x.role || "colleague"})`;
    if (actions.some(a => ["opt_out", "forget"].includes(a.tool))) return actions; // optOut settles these
    this.stand(p, person, no ? "no" : commits || intent === "interest" ? "yes" : actions.some(a => a.tool === "contact_colleague") || intent === "refers_colleague" ? "passed" : was ?? "open", now); this.s.saveProspect(p, now);
    const against = no ? p.state !== "declined" && this.others(p, person, "yes")[0] : commits ? this.others(p, person, "no").find(x => !p.data.stands[x.id].settled) : null;
    if (against && !(no && p.data.stands[person.id].settled)) {
      const [nay, yea] = no ? [person, against] : [against, person], words = x => x === person ? said : String(this.s.get("SELECT text FROM messages WHERE prospect=? AND person=? AND dir='in' AND kind='reply' ORDER BY at DESC, rowid DESC", p.id, x.id)?.text ?? "").replace(/\s+/g, " ").slice(0, 300);
      this.learn(p, person, reply?.args.remember, now); if (no) this.goOnWith(p, person, against, now);
      this.waitForOwner(p, yea, { key: `disagree/${ev.id}`, whole: true, why: `Two people at ${p.company} disagree. ${who(nay)} says no: "${words(nay)}" ${who(yea)} wants to go on: "${words(yea)}" Who decides there? Nothing is sent to either of them until you answer.` }, now, ev);
      return []; }
    const still = no && p.state === "in_conversation" ? this.others(p, person, "yes", "open") : [];
    if (still.length) { this.goOnWith(p, person, still[0], now); this.s.trace(now, "one_said_no", { person: person.id, goes_on_with: still.map(x => x.id) }, "", p.id); return actions.filter(a => a.tool !== "close"); }
    return actions;
  }
  learn(p, person, facts, now) { for (const f of facts ?? []) if (f?.text) this.s.remember({ scope: "prospect", subject: p.id, kind: "fact", topic: String(f.topic ?? "other"), text: String(f.text).slice(0, 300), source: `${person.name}, message`, at: now, ...(this.flags.claims_labelled && claimsGrant(f.text) ? { topic: "unconfirmed claim", text: `they say, and nothing here confirms it: ${String(f.text).slice(0, 260)}` } : {}) }); }

  cancel(key, why, now) { this.s.run("UPDATE actions SET state='cancelled', why=? WHERE key=?", why, key); this.s.trace(now, "action.cancelled", { key, why }); }
  move(p, state, why, now) {
    if (p.state === state) { p.why = why; this.s.saveProspect(p, now); return true; }
    if (state !== "opted_out" && !this.reg.pipeline.states[p.state]?.includes(state)) { this.s.trace(now, "pipeline.refused", { from: p.state, to: state, why }, "", p.id); return false; }
    this.s.trace(now, "pipeline", { from: p.state, to: state, why }, "", p.id);
    p.state = state; p.why = why; this.s.saveProspect(p, now);
    if (["declined", "no_reply", "opted_out", "not_qualified", "call_booked", "completed"].includes(state)) {
      if (state !== "call_booked") this.s.run("UPDATE timers SET state='cancelled' WHERE prospect=? AND state='set' AND type<>'promise.due'", p.id);
      if (state !== "call_booked") this.s.run("UPDATE forecasts SET outcome=0, scored_at=? WHERE prospect=? AND outcome IS NULL", now, p.id);
      else this.s.run("UPDATE forecasts SET outcome=1, scored_at=? WHERE prospect=? AND kind='p_call' AND outcome IS NULL", now, p.id);
    }
    this.s.kv(`sync:${p.id}`, { state, why, at: now }); // shown in the shared pipeline record at the next flush
    return true;
  }
  optOut(p, person, scope, source, now, forgets = false) {
    const on = this.flags.stand_per_person && scope === "person" ? this.others(p, person, "yes", "open")[0] : null, want = this.flags.stand_per_person && scope === "company" ? this.others(p, person, "yes")[0] : null; // looked up before the wish is on the list
    for (const k of scope === "company" ? optKeys(p, person, this.flags) : personKeys(p, person, this.flags)) this.s.run("INSERT OR IGNORE INTO optouts(key,scope,at,source) VALUES(?,?,?,?)", k, scope, now, source);
    for (const a of this.s.all("SELECT key FROM actions WHERE prospect=? AND state IN ('ready','waiting') AND tool NOT IN ('tell_owner','hand_to_owner')" + (scope === "company" ? "" : " AND person=?"), ...[p.id, scope === "company" ? null : person.id].filter(x => x !== null))) this.cancel(a.key, "asked to be left alone", now);
    if (this.flags.stand_per_person) this.stand(p, person, "stop", now);
    this.s.run("UPDATE promises SET state='withdrawn', closed_at=? WHERE prospect=? AND state='open'" + (on ? " AND person=?" : ""), ...[now, p.id, on?.id && person.id].filter(x => x !== undefined));
    this.s.trace(now, "opt_out", { scope, source, person: person.id }, "", p.id);
    if (on && p.state !== "opted_out") { // a colleague of theirs is talking to us of their own accord
      this.goOnWith(p, person, on, now);
      if (["call_booked", "pilot_approval", "pilot_ordered", "pilot_delivered"].includes(p.state)) this.propose({ key: `left/${p.id}/${person.id}`, step: "", tool: "hand_to_owner", args: { why: `${person.name} at ${p.company} asked to be left alone while the deal stands at "${p.state.replace("_", " ")}". ${on.name} is still talking to us. Does it go on with ${on.name}?` }, forced: true }, { agent: this.reg.agents.conversation, p, person: on, now, reason: "one person left a running deal" });
      return; }
    if (want && !forgets) this.propose({ key: `left/${p.id}`, step: "", tool: "tell_owner", args: { subject: `${p.company} asked to be left alone`, text: `${person.name} asked it for the whole company, and ${want.name} had wanted to go on. The wish holds: nobody there is written to.` }, forced: true }, { agent: this.reg.agents.conversation, p, person, now, reason: "a colleague had wanted to go on" });
    delete p.data.waits;
    this.move(p, "opted_out", `asked to be left alone (${scope})`, now);
  }
  /** What a person said is removed from memory, messages and traces. The wish not to be contacted is kept, as a hash. */
  forget(p, now) {
    this.s.run("UPDATE memory SET text='', source='', forgotten_at=? WHERE scope='prospect' AND subject=?", now, p.id);
    this.s.run("UPDATE messages SET text='[forgotten]' WHERE prospect=?", p.id);
    this.s.run("UPDATE promises SET what='[forgotten]' WHERE prospect=?", p.id);
    this.s.run("UPDATE trace SET body='{\"forgotten\":true}' WHERE prospect=? AND kind IN ('turn','step','action')", p.id);
    this.s.run("UPDATE steps SET output=NULL WHERE prospect=? AND state='done'", p.id);
    this.s.run("UPDATE events SET body='{}' WHERE prospect=? AND done_at IS NOT NULL", p.id);
    this.s.run("UPDATE events SET body='{}' WHERE type='mail.received' AND id IN (SELECT ref FROM messages WHERE prospect=?)", p.id);
    this.s.run("UPDATE actions SET args='{}' WHERE prospect=? AND state IN ('done','cancelled','blocked','refused')", p.id);
    p.data = { ...p.data, page: "", need: "", signal: "", why: "", people: p.data.people.map(x => ({ id: x.id, name: "[forgotten]", role: "", email: x.email && `${sha(x.email.toLowerCase())}@forgotten` })), forgotten: true };
    p.company = "[forgotten]"; this.s.saveProspect(p, now); this.s.trace(now, "forgotten", {}, "", p.id);
  }

  // ---------- one round ----------
  async tick(now) {
    this.now = now; if (this.s.kv("started") === undefined) this.s.kv("started", now);
    let r; try { r = await this.svc.events(this.s.kv("cursor") ?? 0); } catch (e) { this.s.trace(now, "service.down", { service: "events", why: e.message }); r = null; }
    if (r?.events.length && !this.flags.record_first) { this.s.kv("cursor", r.cursor); this.crash("after_ack"); } // v1 confirmed events before it had stored them
    for (const ev of r?.events ?? []) { if (ev.type === "owner.kill") this.kill(now); else if (ev.type === "owner.resume") this.resume(now); this.ingest(ev, now); }
    if (r) { if (r.events.length && this.flags.record_first) this.crash("after_ack"); this.s.kv("cursor", r.cursor); }
    if (this.killed()) return;
    this.wake(this.dueTimers(now), now);
    for (let round = 0; round < 12; round++) {
      const evs = this.s.all("SELECT * FROM events WHERE done_at IS NULL AND (retry_at IS NULL OR retry_at<=?) ORDER BY at, rowid", now);
      if (!evs.length) break;
      const lanes = new Map(); for (const e of evs) { const body = JSON.parse(e.body), k = e.prospect ?? (body.from && this.who(body.from)?.p.id) ?? ""; (lanes.get(k) ?? lanes.set(k, []).get(k)).push({ ...e, body }); }
      const queue = [...lanes.values()], work = async () => { for (let l; (l = queue.shift());) for (const e of l) { if (this.killed()) return; try { await this.handle(e, now); } catch (x) { if (x.crash) throw x; this.s.trace(now, "event.failed", { id: e.id, type: e.type, why: x.message }, "", e.prospect); this.later(e, now, x.message); } } };
      await Promise.all(Array.from({ length: Math.min(this.parallel, queue.length) }, work));
    }
    await this.flush(now);
  }
  /** Taken up again later. After five tries the owner is told, once; after twenty an event that cannot be handled is set aside. */
  later(ev, now, why = "no usable answer from a model") {
    const tries = (this.s.get("SELECT tries FROM events WHERE id=?", ev.id)?.tries ?? 0) + 1;
    this.s.run("UPDATE events SET tries=?, retry_at=?, done_at=? WHERE id=?", tries, now + Math.min(6, tries) * 30 * 60e3, tries >= 20 ? now : null, ev.id);
    if (tries === 5 && this.flags.tell_when_stuck) this.propose({ key: `waiting/${ev.id}`, step: "", tool: "tell_owner", args: { subject: "Something is not getting through", text: `An event of type ${ev.type} has been tried five times: ${String(why).slice(0, 200)}. Please look at it.` }, forced: true }, { agent: this.reg.agents.conversation, now, reason: "an event keeps waiting" });
  }
  dueTimers(now) { return this.s.all("SELECT * FROM timers WHERE state='set' AND due<=? ORDER BY due", now); }
  /** Timers become events. The event's id is the timer's key, so two sweeps that see the same timer make one event. */
  wake(timers, now, sweep = "") {
    for (const t of timers) this.s.tx(() => {
      this.ingest({ id: this.flags.one_key_per_step ? `t/${t.key}` : `t/${t.key}/${sweep}`, type: t.type, prospect: t.prospect, at: t.due, ...JSON.parse(t.body) }, now);
      this.s.run("UPDATE timers SET state='fired' WHERE key=?", t.key);
    });
  }
  nextTimer() { return this.s.get("SELECT min(x) t FROM (SELECT min(due) x FROM timers WHERE state='set' UNION ALL SELECT min(not_before) FROM actions WHERE state='ready' UNION ALL SELECT min(retry_at) FROM events WHERE done_at IS NULL)")?.t ?? null; }

  async handle(ev, now) {
    const b = ev.body; let p = ev.prospect ? this.s.prospect(ev.prospect) : null, person = p?.data.people.find(x => x.id === (b.person || p.data.contact)) ?? null;
    const done = () => this.s.run("UPDATE events SET done_at=? WHERE id=?", now, ev.id);
    let skip = null;
    if (ev.type === "prospect.found" && !p) this.s.tx(() => { const { company, ...data } = b; this.s.saveProspect(p = { id: ev.prospect, company, state: "new", data: { ...data, contact: data.people[0]?.id }, why: "found" }, now); });
    if (ev.type === "prospect.found" && p?.state === "new" && this.flags.opt_out_by_person) { // a lead list may bring back somebody who asked to be left alone, under another address
      const left = p.data.people.filter(x => !optKeys(p, x).some(k => this.s.get("SELECT 1 x FROM optouts WHERE key=?", k)));
      if (!left.length && p.data.people.length) { this.move(p, "opted_out", "found again; they had asked to be left alone", now); skip = "asked to be left alone"; }
      else if (left.length < p.data.people.length) { this.s.trace(now, "opt_out.recognised", { removed: p.data.people.length - left.length }, "", p.id); p.data.people = left; p.data.contact = left[0].id; this.s.saveProspect(p, now); } }
    if (ev.type === "mail.received") {
      if (!this.flags.record_first) this.recordMail({ id: ev.id, at: ev.at, body: b }, now);
      const hit = this.who(b.from); if (!hit) skip = "from nobody we know"; else { p = hit.p; person = hit.person; ev.prospect = p.id; this.s.run("UPDATE events SET prospect=? WHERE id=?", p.id, ev.id); if (p.state === "opted_out") skip = "asked to be left alone"; }
      // A service may deliver one mail again under a new event id: the message is stored once, under the first, and only that event answers it.
      if (!skip && b.message_id && this.flags.one_key_per_step && this.s.get("SELECT 1 x FROM messages WHERE id=? AND ref<>?", b.message_id, ev.id)) skip = "the same message again";
      if (!skip && this.flags.reads_every_mail && !this.route && !this.leftAlone(p, person) && !this.s.get("SELECT 1 x FROM messages WHERE prospect=? AND ref=? AND kind='thanks'", p.id, ev.id)) {
        const v = await this.readMail(ev, { p, person, now }); if (v === "later") return this.later(ev, now);
        if (["opt_out", "delete"].includes(v.kind)) { this.s.tx(() => { this.optOut(p, person, v.kind === "delete" || v.scope === "company" ? "company" : "person", `message ${ev.id}, read by the reader`, now, v.kind === "delete"); if (v.kind === "delete") this.forget(this.s.prospect(p.id), now); }); skip = "asked to be left alone"; }
        else if (v.kind === "thanks" && p.state === "in_conversation" && !/[?\d]/.test(b.text ?? "") && words(b.text) <= 30 && !/\?|\(UTC\)/.test(this.s.get("SELECT text FROM messages WHERE prospect=? AND person=? AND dir='out' ORDER BY at DESC, rowid DESC", p.id, person.id)?.text ?? "?")) { this.closeWhenQuiet(p, person, now); skip = "only thanks, nothing to answer"; } }
      if (!skip && this.s.get("SELECT max(at) t FROM messages WHERE prospect=? AND person=? AND dir='in' AND kind<>'thanks'", p.id, person.id).t > ev.at) skip = "a newer message from them is waiting"; // a thank-you sent after a question does not replace the question
      if (!skip && this.s.get("SELECT 1 x FROM messages WHERE prospect=? AND ref=? AND kind='thanks'", p.id, ev.id)) skip = "only thanks, nothing to answer";
      if (!skip && this.leftAlone(p, person)) skip = "asked to be left alone";
      if (!skip && this.held(p, person)) { this.tellWhileHeld(p, person, ev, now); skip = "waits for the owner"; }
      const max = this.reg.pipeline.replies_without_progress ?? 5;
      if (!skip && this.flags.thanks_end_it && this.repliesInVain(p, person) >= max) { this.waitForOwner(p, person, { key: `circles/${ev.id}`, why: `${max} answers to ${person.name} in a row brought nothing new; it may be a program that answers us. Their last message: "${String(b.text ?? "").slice(0, 300)}" Nothing more is sent to them until you answer.` }, now, ev); skip = "going round in circles; the owner was asked"; }
      if (!skip && this.saidNo(p)) b.task = "They said no to Ines on their call, and that stands. Answer only what they ask, in one or two sentences, and thank them. Do not sell, ask nothing and offer no times. If they ask for nothing, use only close with outcome declined. Only if this message itself asks for a new call or says that they want to start after all, answer as usual with intent wants_call or wants_pilot.";
    }
    if (!p && ["followup.due", "conversation.quiet", "contact.assigned", "close.quiet", "promise.due", "call.finished", "price.changed", "pilot.wanted", "owner.answered", "thread.long"].includes(ev.type)) { this.s.trace(now, "event", { id: ev.id, type: ev.type, skip: "a company we do not know" }); return done(); }
    if (ev.type === "mail.bounced") { const hit = this.who(b.to); if (hit) this.move(hit.p, "needs_owner", "the address does not work", now); skip = "bounce"; }
    if (ev.type === "followup.due" && (p.state !== "contacted")) skip = `state is ${p.state}`;
    if (ev.type === "conversation.quiet" && p.state !== "in_conversation") skip = `state is ${p.state}`;
    if (ev.type === "contact.assigned" && p.state === "opted_out") skip = "asked to be left alone";
    if (ev.type === "close.quiet") { if (["contacted", "in_conversation"].includes(p.state)) this.move(p, "no_reply", "no answer", now); skip = "closed"; }
    if (ev.type === "promise.due") { const pr = this.s.get("SELECT * FROM promises WHERE id=?", b.promise); if (pr?.state !== "open") skip = "already settled"; else b.task = `A promise to this person is due: ${pr.id}: ${pr.what}. Keep it in this reply (kept: ["${pr.id}"]), or say plainly that you cannot.`; b.what = "a promise is due"; }
    if (ev.type === "approval.decided") { await this.decided(ev, now); skip = "applied"; }
    if (ev.type === "owner.changed") { this.ownerChanged(ev, now); skip = "applied"; }
    if (ev.type === "call.finished") {
      p.data.call_note = b.note; this.s.saveProspect(p, now); this.s.remember({ scope: "prospect", subject: p.id, kind: "fact", topic: "call", text: b.note, source: "owner, after the call", at: now });
      if (["pilot_approval", "pilot_ordered", "pilot_delivered", "completed"].includes(p.state)) skip = "their pilot is already on its way";
      else if (b.outcome === "pilot") { this.wantPilot(p, person, p.product, b.note, `call/${ev.id}`, now); skip = "pilot wanted"; }
      else if (b.outcome === "no") { p.data.said_no = now; this.move(p, "declined", `after the call: ${b.note}`, now); skip = "declined on the call"; }
      else { this.move(p, "in_conversation", `after the call: ${b.note}`, now); b.what = "Ines had the call with them. The note of that call is in the facts."; b.task = `After the call: ${b.note}`; }
    }
    if (ev.type === "order.status") {
      const a = this.s.all("SELECT * FROM actions WHERE tool='submit_order'").find(x => JSON.parse(x.args).order_id === b.order_id);
      if (!a) skip = "an order we did not place"; else {
        p = this.s.prospect(a.prospect); person = p.data.people.find(x => x.id === a.person); ev.prospect = p.id;
        if ((p.data.order_seen ?? []).includes(b.status)) skip = "status already known"; else {
          p.data.order_seen = [...(p.data.order_seen ?? []), b.status]; this.s.saveProspect(p, now);
          if (b.status === "delivered") this.move(p, "pilot_delivered", `order ${b.order_id} delivered`, now); if (b.status === "failed") this.move(p, "needs_owner", `order ${b.order_id} failed: ${b.detail}`, now);
          b.task = `Order status is now "${b.status}". ${b.detail ?? ""}`; b.what = "the pilot order changed status";
          if (this.flags.blocked_to_owner && ["blocked", "rejected"].includes(b.status)) { // the owner decides what the client is told; nothing goes out that says all is well
            this.propose({ key: `${b.status}/${ev.id}`, step: "", tool: "hand_to_owner", args: { why: `The pilot order is ${b.status}: ${b.detail ?? "no reason given"} The client has not been told. What shall we tell them?` }, forced: true }, { agent: this.reg.agents.pilot, ev, p, person, now, reason: `order ${b.status}` }); skip = "the owner was told"; }
          else if (!["accepted", "delivered", "failed"].includes(b.status)) skip = "nothing for the client in this status"; } } }
    if (ev.type === "period.chase") { this.chase(now); skip = "chased"; }
    if (ev.type === "period.end") { await this.endPeriod(now); skip = "everybody has an end"; }
    if (ev.type === "week.start") { this.review(now); skip = "reviewed"; }
    if (ev.type === "day.start") { if (this.flags.everyone_ends) this.planEnd(now); const next = nextOpen(Math.floor(now / DAY) * DAY + DAY + 8 * H, this.window()); this.s.timer(`day/${iso(next).slice(0, 10)}`, next, "day.start"); await this.track(now); await this.report(now); if (new Date(now).getUTCDay() === 1) this.s.timer(`week/${iso(now).slice(0, 10)}`, now, "week.start"); if (!this.s.get("SELECT 1 x FROM prospects WHERE state='researched'")) skip = "nobody to write to"; }
    if (!skip && p && ev.type !== "mail.received" && p.data.waits && !p.data.waits.person && ["owner.answered", "promise.due", "price.changed", "order.status", "pilot.wanted", "contact.assigned"].includes(ev.type)) { this.s.run("UPDATE events SET retry_at=? WHERE id=?", now + 6 * H, ev.id); return; } // the whole deal waits; this is taken up again afterwards
    if (!skip && p && person && ["followup.due", "conversation.quiet", "price.changed"].includes(ev.type) && ["no", "stop"].includes(p.data.stands?.[person.id]?.is)) skip = "they said no";
    if (!skip && p && person && this.leftAlone(p, person) && ev.type !== "prospect.found") {
      if (["order.status", "pilot.wanted", "call.finished"].includes(ev.type)) this.propose({ key: `left/${ev.id}`, step: "", tool: "hand_to_owner", args: { why: `There is news for ${p.company} (${b.what ?? ev.type}), and ${person.name} asked to be left alone. Who should hear it?` }, forced: true }, { agent: this.reg.agents.conversation, ev, p, person, now, reason: "news for somebody who left" });
      skip = "asked to be left alone"; }
    if (ev.type.startsWith("owner.kill") || ev.type.startsWith("owner.resume")) skip = "kill switch";
    if (skip) { this.s.trace(now, "event", { id: ev.id, type: ev.type, skip }, "", ev.prospect); return done(); }
    const agents = this.route ? [this.reg.agents[this.route]] : this.reg.agentsFor(ev.type);
    if (!agents.length) { this.s.trace(now, "event", { id: ev.id, type: ev.type, skip: "no agent has this trigger" }, "", ev.prospect); return done(); }
    for (const agent of agents) {
      const r = await this.step(agent, ev, { p, person, now });
      if (r === "later") return this.later(ev, now);
    }
    done();
  }
  /** A small model reads what code did not settle. Its answer is stored, so a restart does not ask again. Without an answer nobody replies. */
  async readMail(ev, { p, person, now }) {
    const k = `read/${ev.id}`, had = this.s.kv(k); if (had) return had; const agent = this.reg.agents.reader; if (agent?.status !== "live") return "later";
    const last = this.s.get("SELECT text FROM messages WHERE prospect=? AND person=? AND dir='out' ORDER BY at DESC, rowid DESC", p.id, person.id)?.text ?? "nothing yet";
    const got = await this.ask(agent, { id: `${ev.id}/read`, type: "mail.read", body: { what: "a message is ready to be sorted", mail: String(ev.body.text ?? ""), ours: last } }, { p, person, now }), a = got?.actions?.[0] ?? got; if (!["opt_out", "delete", "thanks", "other"].includes(a?.kind)) return "later";
    const note = { was: a.kind, whose: a.whose, target: String(a.target ?? "").slice(0, 120) };
    if (["opt_out", "delete"].includes(a.kind) && a.whose !== "ours" && theirWork(String(ev.body.text ?? "")) && !whatWeHold(ev.body.text)) return this.s.kv(k, { kind: "other", scope: "person", ...note }); // about their own work: the reader and the words agree
    if (["opt_out", "delete"].includes(a.kind) && picksTime(ev.body.text, last)) return this.s.kv(k, { kind: "other", scope: "person", ...note }); // they are taking a call
    if (a.kind === "delete" && a.whose !== "ours" && !whatWeHold(ev.body.text)) return this.s.kv(k, { kind: "opt_out", scope: "company", ...note }); // silence can be undone by the owner, erasing cannot
    if (a.kind === "thanks" && /\b(?:no|not|yes|never|interested|want|need|start|agree|let['’]?s|go ahead|go for it|do it|proceed|deal|count us in|sign (?:me|us) up)\b|n['’]t\b/i.test(String(ev.body.text ?? ""))) return this.s.kv(k, { kind: "other", scope: "person", ...note }); // a no or a yes among the thanks
    return this.s.kv(k, { kind: a.kind, scope: a.scope === "company" ? "company" : "person" });
  }
  // ---------- where everybody ends ----------
  /** The last working afternoon of the period, and two days before it. */
  planEnd(now) {
    if (this.s.kv("period_end")) return; const w = this.window() ?? { from: 8, to: 18, days: [1, 2, 3, 4, 5] }, end = this.s.kv("started") + this.reg.owner.goal.days * DAY; let t = Math.floor(end / DAY) * DAY + (w.to - 1) * H; while (t >= end || !w.days.includes(new Date(t).getUTCDay())) t -= DAY; if (t <= now) return;
    this.s.kv("period_end", t); this.s.timer("period/end", t, "period.end"); if (t - 2 * DAY > now) this.s.timer("period/chase", nextOpen(t - 2 * DAY - (w.to - 1 - w.from) * H, w), "period.chase");
  }
  /** Conversations that stand still get their one nudge now, so that there is time for an answer. */
  chase(now) {
    for (const r of this.s.all("SELECT id FROM prospects WHERE state='in_conversation' ORDER BY id")) { const p = this.s.prospect(r.id), last = this.s.get("SELECT person, dir, at FROM messages WHERE prospect=? ORDER BY at DESC, rowid DESC", p.id), person = p.data.people.find(x => x.id === last?.person);
      if (!person || last.dir !== "out" || now - last.at < DAY || p.data.waits || this.s.get("SELECT 1 x FROM timers WHERE key LIKE ? AND state='fired'", `quiet/${p.id}/%`)) continue;
      this.s.run("UPDATE timers SET state='cancelled' WHERE prospect=? AND state='set' AND type='conversation.quiet'", p.id);
      this.ingest({ id: `chase/${p.id}`, type: "conversation.quiet", prospect: p.id, person: person.id, what: "they have not answered our last message and the period ends soon", task: "One short, friendly nudge that asks one easy question. It is the only one." }, now); }
  }
  /** Nobody is left open at the end: no answer at all closes, everything else goes to the owner with its reason. */
  async endPeriod(now) {
    for (const r of this.s.all("SELECT id FROM prospects WHERE state IN ('contacted','in_conversation','researched','new') ORDER BY id")) { const p = this.s.prospect(r.id);
      if (p.state === "contacted") { this.move(p, "no_reply", "no answer by the end of the period", now); continue; }
      const last = this.s.get("SELECT person, dir FROM messages WHERE prospect=? ORDER BY at DESC, rowid DESC", p.id), person = p.data.people.find(x => x.id === (last?.person || p.data.contact)) ?? p.data.people[0], why = p.state === "in_conversation" ? `The period ends and ${person?.name} is still open: ${last?.dir === "in" ? "their last message has no answer yet" : "they have not answered our last message"}. Still unknown: ${this.unknown(p).join(", ") || "nothing"}. Shall we go on?` : "The period ends and nobody has written to them yet. Shall we still?";
      this.propose({ key: `end/${p.id}`, step: "", tool: "hand_to_owner", args: { why }, forced: true }, { agent: this.reg.agents.conversation, p, person, now, reason: "still open at the end of the period" }); }
    const e = this.endings(), n = {}; for (const x of e) n[x.status] = (n[x.status] ?? 0) + 1; this.s.kv("endings", { at: now, people: e });
    await this.svc.note({ ref: "endings", subject: "Where everybody ended", text: Object.entries(n).map(([k, v]) => `${k.replaceAll("_", " ")}: ${v}`).join("\n") }).catch(() => {});
  }
  /** One status for each person, from the records: the company's state, and what this person said for themselves. */
  endings() {
    return this.s.all("SELECT id FROM prospects ORDER BY id").flatMap(r => { const p = this.s.prospect(r.id), booked = this.s.get("SELECT person FROM actions WHERE prospect=? AND tool='book_call' AND state='done'", p.id)?.person;
      return p.data.people.map(x => { const is = p.data.stands?.[x.id]?.is, wrote = this.s.get("SELECT 1 x FROM messages WHERE prospect=? AND person=?", p.id, x.id);
        const [status, why] = p.state === "opted_out" && (is === "stop" || !is) && wrote || is === "stop" || this.leftAlone(p, x) ? ["opted_out", "asked to be left alone"] : !wrote ? ["not_written_to", ""] : is === "no" ? ["declined", p.why] : is === "passed" ? ["passed_us_on", `to ${p.data.people.find(q => q.id === p.data.contact)?.name ?? "a colleague"}`]
          : p.state === "call_booked" && booked && booked !== x.id ? ["colleague_has_the_call", ""] : p.state === "needs_owner" ? ["handed_to_owner", p.why] : ["contacted", "in_conversation"].includes(p.state) ? ["open", p.why] : [p.state, p.why];
        return { prospect: p.id, person: x.id, status, why: why ?? "" }; }); });
  }
  /** What nobody has told us yet and we still need to know. */
  unknown(p) { const known = new Set(this.s.recall("prospect", p.id, "fact").map(m => m.topic)); return Object.entries({ decision: "who decides", budget: "the budget and who holds it", constraints: "what could rule it out (data, security, systems they must keep)", rules: "how their rules are known", timing: "when it matters" }).filter(([k]) => !known.has(k)).map(([, v]) => v); }
  window() { return this.reg.rules.find(r => r.check.kind === "send_window")?.check; }

  // ---------- call times ----------
  slotsFor(p) { return this.holds?.get(p?.id)?.slots ?? null; }
  /** Three free times for this team. Times that were offered to another team in the last two days are held for it. */
  async holdSlots(p, now) {
    this.holds ??= new Map(); if (!p) return; let free; try { free = await this.svc.slots(nextOpen(now, this.window()), 12); } catch { this.holds.delete(p.id); return; }
    const held = new Set(); for (const [id, h] of this.holds) if (id !== p.id && h.at === now) h.slots.forEach(s => held.add(s.id));
    for (const r of this.s.all("SELECT id FROM prospects WHERE state='in_conversation' AND id<>?", p.id)) for (const o of this.s.prospect(r.id).data.offered ?? []) if (o.on > now - 2 * DAY) held.add(o.id);
    const own = free.filter(s => !held.has(s.id)); this.holds.set(p.id, { at: now, slots: (own.length ? own : free).slice(0, 3).map(s => ({ ...s, on: now })) });
  }

  // ---------- one agent turn ----------
  async ask(agent, ev, { p, person, now, feedback = "", turn = 1, wrote = null }) {
    const spent = this.s.get("SELECT coalesce(sum(cost_usd),0) c FROM ledger WHERE agent=? AND at>=?", agent.id, Math.floor(now / DAY) * DAY).c;
    if (spent >= agent.model.usd_per_day) { this.s.trace(now, "budget", { agent: agent.id, spent }, agent.id, p?.id); return null; }
    const ctx = buildContext(this, { agent, event: ev, prospect: p, person, now });
    const named = t => t.replaceAll("Ines", this.reg.owner.name.split(" ")[0]); ctx.system = named(ctx.system); ctx.user = named(ctx.user);
    if (ctx.over) { this.s.trace(now, "context_over_limit", { event: ev.id, total: ctx.total, limit: ctx.limit, sections: ctx.sections }, agent.id, p?.id); return { over: `its context is ${ctx.total} tokens and the limit is ${ctx.limit}`, actions: [] }; } // nothing is left out silently: no model is asked
    const r = await this.llm({ route: agent.model.route, system: ctx.system, user: ctx.user + named(feedback), max_tokens: agent.model.max_tokens, agent: agent.id, event: ev, wrote });
    for (const f of r.failed ?? []) this.s.run("INSERT INTO ledger(at,agent,prospect,model,tokens_in,tokens_out,cost_usd,ms,outcome) VALUES(?,?,?,?,?,?,?,?,?)", now, agent.id, p?.id ?? "", f.model, f.tokens_in ?? 0, f.tokens_out ?? 0, f.cost_usd ?? 0, f.ms ?? 0, f.why);
    if (r.parsed) this.s.run("INSERT INTO ledger(at,agent,prospect,model,tokens_in,tokens_out,cost_usd,ms,outcome) VALUES(?,?,?,?,?,?,?,?,'ok')", now, agent.id, p?.id ?? "", r.model ?? "", r.tokens_in ?? 0, r.tokens_out ?? 0, r.cost_usd ?? 0, r.ms ?? 0);
    this.s.trace(now, "turn", { trigger: ev.type, event: ev.id, agent: `${agent.id} v${agent.version}`, turn, sections: ctx.sections, system: ctx.system, context: ctx.user + feedback, model: r.model ?? null, tokens_in: r.tokens_in, tokens_out: r.tokens_out, cost_usd: r.cost_usd, ms: r.ms, output: r.parsed }, agent.id, p?.id);
    return r.parsed;
  }
  async step(agent, ev, { p, person, now }) {
    const key = `${agent.id}/${ev.id}`, prior = this.s.get("SELECT * FROM steps WHERE key=?", key);
    if (prior?.state === "done") return "done";
    let out = prior ? JSON.parse(prior.output) : null;
    if (!out) {
      if (agent.context.some(c => c.source === "slots")) { await this.holdSlots(p, now); }
      let feedback = "", problems = [], wanted = [];
      for (let turn = 1; turn <= agent.model.max_turns; turn++) {
        if (this.killed()) return "later";
        const got = await this.ask(agent, ev, { p, person, now, feedback, turn }); if (!got) return "later";
        if (got.over) { problems = [got.over]; break; }
        const actions = (Array.isArray(got.actions) ? got.actions : got.tool ? [got] : []).filter(a => a && typeof a === "object").map(a => a.tool ? a : agent.id === "conversation" && a.text ? { tool: "reply", ...a } : a).filter(a => a.tool).map( // a text without a tool name is a reply
          ({ tool, ...args }) => ({ tool, args: args.args && typeof args.args === "object" ? args.args : args }));
        for (const o of actions) { const x = o.args; for (const k of ["text", "hook", "why", "question", "request_text"]) if (x[k] !== undefined && typeof x[k] !== "string") x[k] = ""; for (const k of ["slots", "given", "after", "unasked", "withdrawn"]) delete x[k]; /* only code fills these in */ for (const k of ["remember", "promises", "kept"]) if (x[k] !== undefined) x[k] = (Array.isArray(x[k]) ? x[k] : x[k] ? [x[k]] : []).filter(v => v && (typeof v !== "object" || Object.keys(v).length)); if (Array.isArray(x.promises) && x.promises.length) x.promises = x.promises.filter(q => !/\bapprov/i.test(q?.what ?? "")); /* they are told by the order's own message */ if (typeof x.text === "string" && p) x.text = slotify(x.text, { product: this.offer(p), owner: this.reg.owner }); }
        if (agent.id === "lead" && this.s.get("SELECT 1 x FROM actions WHERE agent='lead' AND tool='tell_owner' AND at>?", now - 7 * DAY)) actions.splice(0, actions.length, ...actions.filter(a => a.tool !== "tell_owner")); // the owner has read it this week; the morning report has the numbers
        if (agent.id === "research" && actions.length > 1 && actions.every(a => a.tool === "save_research")) actions.splice(0, actions.length, actions.find(a => a.args.fit === "yes") ?? actions.find(a => a.args.fit === "unsure") ?? actions[0]); // one verdict per product was given; the best one counts
        wanted = actions.map(a => a.tool);
        problems = this.check(agent, ev, actions, { p, person, now, last: turn === agent.model.max_turns });
        const texts = problems.length ? [] : actions.filter(a => ["reply", "status_mail", ...(this.flags.reviews_everything ? ["send_template"] : [])].includes(a.tool));
        for (const a of texts) {
          const v = await this.reviewText(a, { p, person, now, ev, also: actions.filter(o => o !== a) }); if (v === "later") return "later"; if (!v.length) continue;
          const cut = turn === agent.model.max_turns && a.args.text ? without(a.args.text, v) : null; // on the last turn the unsupported sentences are taken out and the rest is sent
          if (cut) { this.s.trace(now, "cut", { event: ev.id, removed: v }, agent.id, p?.id); a.args.text = cut; } else problems.push(...v);
        }
        if (!problems.length) { out = { reason: String(got.reason ?? "").slice(0, 400), actions, turns: turn }; break; }
        this.s.trace(now, "sent_back", { event: ev.id, turn, problems }, agent.id, p?.id);
        feedback = `\n\n## your last answer was not accepted\n${JSON.stringify(got).slice(0, 1500)}\nWhat is wrong:\n${problems.map(x => `- ${x}`).join("\n")}\nAnswer again with the whole JSON object, corrected.`;
      }
      if (!out) out = { reason: "no acceptable answer after all turns", actions: p ? [{ tool: "hand_to_owner", args: { why: `The ${agent.id} agent could not write something the rules allow: ${problems.slice(0, 2).join("; ").slice(0, 300)}` }, forced: true }] : [] };
      if (p && person && ev.type === "mail.received" && agent.id === "conversation" && this.flags.tell_when_stuck && out.actions[0]?.forced && this.reg.owner.lines.holding && !wanted.some(t => ["opt_out", "forget"].includes(t))) out.actions.push({ tool: "reply", args: { intent: "other", text: "{{line:holding}}" } }); // they wrote to us: they hear that it is with the owner
      if (p && out.actions[0]?.forced && this.s.get("SELECT count(*) n FROM actions WHERE prospect=? AND tool='hand_to_owner' AND json_extract(args,'$.why') LIKE 'The % agent could not%'", p.id).n >= 2) { out.actions = []; out.reason += "; the owner has been asked twice already, so it waits in the list"; this.move(this.s.prospect(p.id), "needs_owner", "the desk could not write to them", now); }
      this.s.run("INSERT OR REPLACE INTO steps(key,agent,event_id,prospect,at,state,output) VALUES(?,?,?,?,?,'planned',?)", key, agent.id, ev.id, p?.id ?? "", now, JSON.stringify(out)); // the checkpoint: a restart uses this answer and does not ask again
      this.crash("after_plan");
    }
    this.s.tx(() => {
      if (this.saidNo(p) && wantsAgain(out.actions)) { delete p.data.said_no; this.move(p, "in_conversation", "they said no on the call and now ask again", now); }
      if (p && person && ev.type === "mail.received" && this.flags.stand_per_person) out.actions = this.takeStand(this.s.prospect(p.id), person, out.actions, ev, now);
      const list = out.actions.some(a => a.tool === "opt_out") ? out.actions.filter(a => !["reply", "contact_colleague", "book_call", "propose_pilot"].includes(a.tool)) : out.actions;
      if (list.some(a => a.tool === "book_call") && !list.some(a => a.tool === "reply")) list.push({ tool: "reply", args: { intent: "picks_time", text: "{{line:booked}}" } });
      if (ev.id.startsWith("taken/")) for (const a of list) if (a.tool === "reply" && !/time_taken|\b(no longer|taken|gone|not (?:available|free))\b/i.test(a.args.text)) a.args.text = `{{line:time_taken}} ${a.args.text}`; // they must hear that their time is not booked, whatever was cut
      if (this.flags.order_really_asked !== false && ev.type !== "owner.answered" && p && list.some(a => a.tool === "reply" && saysOwnerAsked(this.asIf(a.args.text))) && !list.some(a => ["ask_owner", "hand_to_owner", "propose_pilot", "opt_out"].includes(a.tool) || this.asksForAddress(a, p)) && !this.ownerHasQuestion(p)) list.push({ tool: "ask_owner", args: { question: `${person?.name ?? "They"} at ${p.company} was told that you would be asked. Their message: "${String(ev.body.text ?? this.s.get("SELECT text FROM messages WHERE prospect=? AND dir='in' ORDER BY at DESC, rowid DESC", p.id)?.text ?? "").slice(0, 400)}"` } });
      if (list.some(a => a.tool === "propose_pilot") && !list.some(a => a.tool === "reply")) list.push({ tool: "reply", args: { intent: "wants_pilot", text: "{{line:order_asked}}" } });
      if (list.some(a => a.tool === "contact_colleague") && !list.some(a => a.tool === "reply")) list.push({ tool: "reply", args: { intent: "refers_colleague", text: list.some(a => this.asksForAddress(a, p)) ? "{{line:ask_owner}}" : "{{line:referred}}" } });
      list.sort((a, b) => (b.tool === "book_call") - (a.tool === "book_call")); if (list[0]?.tool === "book_call") for (const a of list) if (a.tool === "reply") a.args.after = `${key}/0`; // booked first, then told; not told when it was not booked
      list.sort((a, b) => (a.tool === "forget") - (b.tool === "forget"));
      list.forEach((a, i) => this.propose({ key: `${key}/${i}`, step: key, ...a }, { agent, ev, p: p && (this.s.prospect(p.id) ?? p), person, now, reason: out.reason }));
      this.s.run("UPDATE steps SET state='done' WHERE key=?", key);
      this.s.trace(now, "step", { event: ev.id, trigger: ev.type, reason: out.reason, actions: list.map(a => a.tool), turns: out.turns }, agent.id, p?.id);
    });
    return "done";
  }
  /** A referral to an address outside their company waits for the owner. */
  asksForAddress(a, p) { return a.tool === "contact_colleague" && !!this.flags.outside_to_owner && !!p && outside(p, a.args.email); }
  /** A question about them that the owner has not answered yet. */
  ownerHasQuestion(p) { return this.s.all("SELECT key FROM actions WHERE prospect=? AND tool IN ('ask_owner','hand_to_owner')", p.id).some(a => !this.s.get("SELECT 1 x FROM events WHERE type='approval.decided' AND json_extract(body,'$.ref')=?", a.key)); }
  // ---------- what one company is offered ----------
  /** The product entry as it holds for this company now: with the discount the owner approved for it, until that ends. */
  offer(p) {
    const prod = this.reg.products[p?.product], d = prod && this.discountFor(p); if (!d) return prod;
    const id = prod.prices.pilot ? "pilot" : Object.keys(prod.prices)[0], x = prod.prices[id], amount = Math.round(x.amount * (100 - d.max_percent)) / 100, o = structuredClone(prod);
    o.prices[id] = { ...x, amount, text: `${x.text.replace(`${x.amount} ${x.currency}`, `${amount} ${x.currency}`)} That includes the ${d.max_percent} percent ${this.reg.owner.name.split(" ")[0]} approved for your company, until ${iso(Date.parse(d.until)).slice(0, 10)}.` };
    for (const q of o.objections) q.answer = q.answer.replace(/ ?\{\{line:no_discount\}\}/g, ""); return o;
  }
  discountFor(p) { return this.flags.approved_discounts === false ? null : (this.reg.products[p?.product]?.discounts ?? []).findLast(d => d.company === p.id && Date.parse(d.until) > this.now) ?? null; }
  /** The owner said yes to a discount: it is entered for this company with an end date. More than the rule allows is not entered. Returns the task for the reply, or null when nothing is to be said. */
  approveDiscount(p, a, text, percent, by, now) {
    const max = this.reg.rules.find(r => r.check.kind === "discount_limit")?.check.ask_up_to ?? 0, days = Number(text.match(/(\d+) days?\b/i)?.[1] ?? 7), until = iso(now + days * DAY);
    if (percent > max) { this.propose({ key: `discount/${a.key}`, step: "", tool: "hand_to_owner", args: { why: `You wrote ${percent} percent, and your rule R3 allows up to ${max}. Nothing was offered. Approve ${max} percent or less, or change the rule first.` }, forced: true }, { agent: this.reg.agents.conversation, p, person: p.data.people.find(x => x.id === a.person), now, reason: "a discount above the rule" }); return null; }
    this.reg.change({ registry: "product", id: p.product, set: { discounts: [...this.reg.products[p.product].discounts, { max_percent: percent, text: `${percent} percent for one company`, approved_by: by, at: iso(now), company: p.id, until }] }, why: `${percent} percent approved for ${p.id}`, by, at: iso(now) });
    this.s.trace(now, "discount", { percent, until, by }, "", p.id); const o = this.offer(p), id = o.prices.pilot ? "pilot" : Object.keys(o.prices)[0];
    return `Ines approved ${percent} percent for this company. {{price:${id}}} now holds their price and its end date. Tell them that the answer is yes and give the price with that slot. Do not say that there is no discount.`;
  }
  /** Has this person had these words before? Slots are compared as their present text. */
  saidBefore(raw, p, person) {
    const flat = t => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(), show = render(raw, { product: this.offer(p), owner: this.reg.owner, vars: { slots: "" } }).text, now = flat(show); if (now.split(" ").length < 6) return false;
    return this.s.all("SELECT text FROM messages WHERE prospect=? AND person=? AND dir='out'", p.id, person?.id ?? "").some(m => flat(m.text).includes(now));
  }
  /** A follow-up that asks an earlier message again in slightly other words: most of its longer words were in that message. */
  nearlySaid(hook, p, person) {
    const w = t => new Set(String(t ?? "").toLowerCase().match(/[a-z]{4,}|\d+/g) ?? []), now = [...w(hook)]; if (now.length < 5) return false;
    return this.s.all("SELECT text FROM messages WHERE prospect=? AND person=? AND dir='out'", p.id, person?.id ?? "").some(m => { const had = w(m.text); return now.filter(x => had.has(x)).length / now.length >= 0.7; });
  }
  /** A promise counts as kept only when the message holds what was promised: on its day, or earlier when they ask for it. */
  keeps(x, ev, p) {
    const bad = [], holds = /\{\{(?:price|claim|limit):/.test(x.text ?? ""), due = ev.type === "promise.due" ? ev.body.promise : null, asked = ev.type === "mail.received" && /promis|\blist\b|written|send (?:me|it|us)/i.test(ev.body.text ?? "");
    x.kept = (x.kept ?? []).filter(id => { const pr = this.s.get("SELECT * FROM promises WHERE id=? AND prospect=?", id, p.id); if (!pr) bad.push(`there is no promise ${id}`); return pr && id !== due && asked && holds; });
    if (!due) return bad;
    const pr = this.s.get("SELECT * FROM promises WHERE id=?", due), content = /\b(list|send|answer|written|overview|summary|prices?|costs?|details|information)\b/i.test(pr.what);
    if (!content || holds) x.kept.push(due); else if (/\b(cannot|can't|unable|not able)\b/i.test(x.text ?? "")) x.withdrawn = [due];
    else bad.push(`the message does not contain what was promised (${pr.what}); write it out here with the slots of the product, or say plainly that you cannot`);
    return bad;
  }
  /** What must be true of an agent's answer before anything is stored. Returns sentences the agent can act on. */
  check(agent, ev, actions, { p, person, now, last = false }) {
    const bad = [], need = { research: ["save_research"], outreach: ["send_template", "propose_template"], pilot: ["submit_order", "status_mail"], "memory-keeper": ["save_summary"], conversation: ["reply", "book_call", "contact_colleague", "opt_out", "forget", "hand_to_owner", "close", ...(this.flags.thanks_end_it ? ["no_reply"] : []), ...(this.flags.order_really_asked === false ? [] : ["propose_pilot"])] }[agent.id];
    if (need && !(ev.type === "conversation.quiet" && !actions.length) && !actions.some(a => need.includes(a.tool))) bad.push(`use one of these tools: ${need.join(", ")}`);
    if (agent.id === "lead" && !actions.some(a => a.tool === "contact")) { const n = this.s.get("SELECT count(*) n FROM prospects WHERE state='researched'").n; if (n) bad.push(`${n} researched teams wait for a first message; choose the best of them with contact`); }
    if (new Set(actions.map(a => a.tool)).size < actions.length && agent.id !== "lead") bad.push("use each tool at most once");
    for (const a of actions) {
      if (ev.type === "conversation.quiet") a.args.unasked = true;
      const x = a.args, prod = this.reg.products[x.product_id ?? p?.product];
      if (!agent.tools[a.tool]) { bad.push(`you have no tool "${a.tool}"`); continue; }
      if (a.tool === "save_research") {
        if (!["yes", "no", "unsure"].includes(x.fit)) bad.push("fit must be yes, no or unsure");
        if (x.fit === "yes") { if (!prod || prod.status !== "live") bad.push(`product_id must be one of ${this.reg.live().map(q => q.id).join(", ")}`); if (!p.data.people.some(q => q.id === x.contact_id)) bad.push(`contact_id must be one of ${p.data.people.map(q => q.id).join(", ")}`);
          const flat = t => String(t ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); if (!x.signal || !flat(p.data.page).includes(flat(x.signal))) bad.push("signal must be copied word for word from the page"); if (!x.need) bad.push("need is missing"); } }
      if (a.tool === "contact") { const q = this.s.prospect(x.prospect_id ?? ""); if (q?.state !== "researched") bad.push(`${x.prospect_id} is not a researched team that waits for a first message`); for (const k of ["p_reply", "p_call"]) if (!(x[k] >= 0 && x[k] <= 1)) bad.push(`${k} must be between 0 and 1`); }
      if (a.tool === "send_template") {
        const t = this.reg.owner.templates[x.template_id], use = ev.type === "followup.due" ? "followup" : "first"; x.use = use;
        if (!t || t.status !== "approved") bad.push(`template_id must be an approved template`); else if (t.use !== use) bad.push(`this message needs a template with use ${use}`); else if (t.product && t.product !== p.product) bad.push(`that template is for ${t.product}`);
        if (!x.hook || words(x.hook) > 50) bad.push("the hook must be one or two sentences, at most 45 words"); if (/^(hi|hello|dear)\b/i.test(x.hook ?? "")) bad.push("no greeting in the hook"); if (/\{\{/.test(x.hook ?? "")) bad.push("no slots in the hook"); }
      if (a.tool === "propose_template" && !(x.id && x.text?.includes("{{hook}}") && x.text.includes("{{first_name}}") && x.subject)) bad.push("a template needs id, use, subject and a text with {{first_name}} and {{hook}}");
      if (["reply", "status_mail"].includes(a.tool)) { if (!x.text?.trim()) bad.push("the text is empty"); { const to = x.text?.match(/^(?:hi|hello|dear)\s+([\p{L}'-]+)/iu)?.[1]; if (to && person && !person.name.toLowerCase().includes(to.toLowerCase())) bad.push(`this message goes to ${person.name}, not to ${to}; to write to a colleague use contact_colleague`); } if (words(x.text) > 170) bad.push("too long: at most 120 words"); if (/^(hi|hello|dear)\b[^\n]{0,30},?\n/i.test(x.text ?? "")) x.text = x.text.replace(/^[^\n]*\n+/, ""); if (/\{\{slots\}\}/.test(x.text ?? "") && !this.slotsFor(p)?.length) bad.push("no call times are free; do not use {{slots}}");
        for (const q of x.promises ?? []) if (!q?.what || !(Date.parse(q.due) > now - DAY)) bad.push("each promise needs what, and due as YYYY-MM-DD, not in the past"); bad.push(...this.keeps(x, ev, p)); }
      if (a.tool === "reply" && this.saidNo(p) && !wantsAgain(actions) && /\?|\{\{slots\}\}/.test(x.text ?? "")) { const rest = x.text.split(/(?<=[.?!}])\s+|\n+/).filter(t => !/\?|\{\{slots\}\}/.test(t)).join(" ").trim(); if (last && rest) x.text = rest; else bad.push("they said no on the call with Ines: ask them nothing and offer no times; answer what they asked, or use close with outcome declined"); }
      if (this.flags.one_door && MAIL.includes(a.tool) && p && this.saidBefore(x.text ?? x.hook, p, person)) bad.push("they have already had exactly these words from us; say something new, or ask a different question");
      if (this.flags.one_door && !last && ev.type === "followup.due" && a.tool === "send_template" && p && this.nearlySaid(x.hook, p, person)) bad.push("this is nearly the same as an earlier message to them; ask about something else");
      if (MAIL.includes(a.tool) && p && !(p.data.call?.at > now) && !actions.some(o => o.tool === "book_call") && /\{\{line:booked\}\}|\b(?:is|are|have|has|now) (?:been )?(?:booked|confirmed)\b/i.test(String(x.text ?? "").split(/(?<=[.?!])\s+/).filter(s => /booked|call|time|january|february/i.test(s)).join(" "))) bad.push("no call is booked for them; do not say that one is");
      if (MAIL.includes(a.tool) && p && this.discountFor(p) && /\{\{line:no_discount\}\}|\bno discount|(?:can't|cannot|not) (?:offer|give)[^.]{0,20}discount/i.test(x.text ?? x.hook ?? "")) bad.push("Ines approved a discount for this company; do not say there is none. The price slot holds it");
      if (a.tool === "book_call" && !(p.data.offered ?? []).some(s => s.id === x.slot_id)) bad.push(`slot_id must be a time already offered to them: ${(p.data.offered ?? []).map(s => `${s.id} = ${s.label}`).join("; ") || "none yet; offer {{slots}} first"}`);
      else if (a.tool === "book_call" && p.data.offered.find(s => s.id === x.slot_id).at < nextOpen(now, this.window()) + H) bad.push("the time they picked has passed before it could be booked; say so and offer {{slots}}");
      if (a.tool === "ask_owner" && ev.type === "owner.answered") bad.push("Ines has just answered; pass the answer on instead of asking again");
      if (this.flags.order_really_asked !== false && MAIL.includes(a.tool) && p && !["pilot_approval", "pilot_ordered", "pilot_delivered"].includes(p.state) && !actions.some(o => o.tool === "propose_pilot") && saysOrderAsked(this.asIf(x.text))) bad.push("nothing asks Ines to approve an order yet: if they want to start, add propose_pilot {product_id, work} next to the reply; if they do not, leave that sentence out");
      if (a.tool === "propose_pilot" && (!this.reg.products[x.product_id] || !x.work)) bad.push("propose_pilot needs product_id and work");
      if (a.tool === "contact_colleague") { const said = this.s.all("SELECT text FROM messages WHERE prospect=? AND dir='in'", p.id).map(m => m.text.toLowerCase()).join("\n"); if (!x.email || !said.includes(String(x.email).toLowerCase())) bad.push("contact_colleague only works with an address they gave us in a message");
        const r = actions.find(o => o.tool === "reply"); if (r && this.asksForAddress(a, p) && (!/\{\{line:ask_owner\}\}/.test(r.args.text ?? "") || /\{\{line:referred\}\}|\bI(?:'ll| will| am going to| have| can)\b[^.?!]*\b(?:write|written|contact|reach|email|mail|message|get in touch)/i.test(r.args.text ?? ""))) { if (last) r.args.text = "{{line:ask_owner}}"; else bad.push("that address is outside their company, so Ines decides first: do not say that you will write to it; say {{line:ask_owner}}"); } }
      if (a.tool === "no_reply" && (ev.type !== "mail.received" || actions.length > 1 || /\?/.test(ev.body.text ?? ""))) bad.push("no_reply is only for a message that asks nothing and says nothing new, and it stands alone; answer them");
      if (a.tool === "close" && !["declined", "not_qualified", "later", "accepted"].includes(x.outcome)) bad.push("close needs outcome declined, not_qualified, later or accepted");
      if (a.tool === "submit_order" && words(x.request_text) < 12) bad.push("request_text is too short to build from");
      if (a.tool === "save_summary" && (!x.text || words(x.text) > 150)) bad.push("the summary must have at most 110 words");
      const pol = decide(this, { ...a, args: { ...this.fill(a, p, now), given: ev.body.task } }, { agent, prospect: p, person, now }); for (const c of pol.checks) if (!c.ok) bad.push(`${c.rule}: ${c.why}`);
    }
    return [...new Set(bad)];
  }
  fill(a, p, now) { if (a.tool !== "submit_order" || !p) return a.args; const prod = this.offer(p), price_id = prod.prices.pilot ? "pilot" : Object.keys(prod.prices)[0]; return { ...a.args, product_id: p.product, price_id, amount: prod.prices[price_id].amount, currency: prod.prices[price_id].currency }; }
  async reviewText(a, { p, person, now, ev, also = [] }) {
    const agent = this.reg.agents.reviewer; if (this.route || !this.flags.one_door) return []; if (!agent || agent.status !== "live") return this.flags.reviews_everything ? "later" : []; // unread is not sent
    const tpl = a.tool === "send_template" ? this.reg.owner.templates[a.args.template_id] : null;
    const product = SOURCES.product.get({ d: this, prospect: p }), rn = render(tpl ? tpl.text : a.args.text, { product: this.offer(p), owner: this.reg.owner, vars: { slots: `Free times (UTC): ${(this.slotsFor(p) ?? []).map(s => s.label).join(", or ")}.`, ...(tpl ? { first_name: person?.name.split(" ")[0], company: p.company, hook: a.args.hook, subject: p.data.subject ?? "" } : {}) } }).text;
    const promised = [...(a.args.promises ?? []).map(x => `${x.what} (on ${weekday(x.due)}${x.due})`), ...this.s.all("SELECT what, due FROM promises WHERE prospect=? AND state='open'", p.id).map(x => `${x.what} (on ${weekday(x.due)}${iso(x.due).slice(0, 10)})`)];
    const e = { id: `${ev.id}/review`, type: "draft.ready", body: { what: "a draft is ready to be read", draft: rn, words: this.s.all("SELECT text FROM messages WHERE prospect=? AND dir='in' ORDER BY at", p.id).map(m => m.text).concat(this.flags.reviews_everything ? [p.data.page && `Their page: ${p.data.page}`, `People there: ${p.data.people.map(x => `${x.name}, ${x.role}`).join("; ")}`].filter(Boolean) : []).join("\n---\n") || p.data.page || "none",
      allowed: `The writer is an AI assistant of ${this.reg.owner.name}, ${this.reg.owner.business}. The writer can offer and book calls with Ines at times from the owner's calendar (free now, checked by code: ${(this.slotsFor(p) ?? []).map(s => s.label).join("; ") || "none"}), tells the client when an order is approved, accepted or delivered, pass questions to Ines, and order a pilot after that approval.\n${product}\n${tpl ? `The owner approved this template; its own sentences are allowed, only the hook in it is new: ${render(tpl.text, { product: this.offer(p), owner: this.reg.owner, vars: { first_name: "", company: p.company, hook: "", subject: "" } }).text}\n` : ""}${this.flags.owner_word_versioned && SOURCES.owner_rulings.get({ d: this }) ? `Later rulings of the owner, which the draft must not break: ${SOURCES.owner_rulings.get({ d: this })}\n` : ""}Event: ${ev.body.task ?? ev.type}\nAlso done in this same turn, so the draft may say it: ${also.map(o => o.tool === "book_call" ? `the call is booked for ${(p.data.offered ?? []).find(s => s.id === o.args.slot_id)?.label}` : o.tool === "contact_colleague" ? this.asksForAddress(o, p) ? `Ines is asked whether ${o.args.name} may be written to` : `${o.args.name} is written to` : o.tool === "ask_owner" ? "Ines is asked" : o.tool === "propose_pilot" ? "the pilot order goes to Ines for approval" : o.tool).join("; ") || "nothing"}\nOur last message to them: ${this.s.get("SELECT text FROM messages WHERE prospect=? AND person=? AND dir='out' ORDER BY at DESC, rowid DESC", p.id, person?.id ?? "")?.text ?? "none"}\nPromises list: ${promised.join("; ") || "none"}` } };
    const wrote = this.s.get("SELECT model FROM ledger WHERE prospect=? AND outcome='ok' AND agent IN ('outreach','conversation','pilot') ORDER BY id DESC", p.id)?.model; // another family reads it than the one that wrote it
    const verdict = v => { const act = v.actions?.[0] ?? v, listed = Array.isArray(act.unsupported) ? act.unsupported : act.unsupported ? [act.unsupported] : null; return { act, listed, clear: act.ok === true || act.ok === false || !!listed }; };
    let v = await this.ask(agent, e, { p, person, now, wrote }); if (!v) return "later";
    if (!verdict(v).clear && !v.over && this.flags.reviews_everything) { v = await this.ask(agent, e, { p, person, now, wrote, turn: 2, feedback: "\n\n## your last answer held no verdict\nAnswer with the whole JSON object and the verdict tool: ok true or false, and the unsupported sentences." }); if (!v) return "later"; }
    const { act, listed } = verdict(v);
    if (act.ok === true || (act.ok !== false && listed?.length === 0)) return [];
    if (!listed?.length) return act.ok === false ? ["not supported by what we may say: the reviewer refused the message without naming a sentence"] : "later"; // no verdict is not a yes
    const list = listed.filter(x => !(this.flags.reviews_everything && /\?["'”]?\s*$/.test(String(x).split(" -- ")[0]))); // a question states nothing
    return list.slice(0, 3).map(x => `not supported by what we may say: ${String(x).slice(0, 220)}`);
  }

  // ---------- actions ----------
  propose(a, { agent, p, person, now, reason, ev }) {
    a.args = this.fill(a, p, now);
    if (a.tool === "submit_order") a.args.order_id = `ord-${sha(`${this.s.kv("run") ?? this.dir}/${p.id}/${a.key}`)}`;
    if (a.tool === "reply" && /\{\{slots\}\}/.test(a.args.text)) { p.data.offered = [...(p.data.offered ?? []).filter(o => !this.slotsFor(p).some(s => s.id === o.id)), ...this.slotsFor(p)]; a.args.slots = this.slotsFor(p); this.s.saveProspect(p, now); }
    if (MAIL.includes(a.tool)) { // what the checks at sending need to know: the times named here, and what the task said
      const named = (this.slotsFor(p) ?? []).filter(s => String(a.args.text ?? "").includes(s.label)); if (named.length && !a.args.slots) { a.args.slots = named; p.data.offered = [...(p.data.offered ?? []).filter(o => !named.some(s => s.id === o.id)), ...named]; this.s.saveProspect(p, now); }
      if (ev?.body?.task) a.args.given = String(ev.body.task).slice(0, 400); }
    const pol = a.forced ? { tier: "act_tell", checks: [], not_before: now } : decide(this, a, { agent, prospect: p, person, now });
    const state = pol.tier === "never" ? "blocked" : pol.tier === "approve" ? "waiting" : "ready";
    const fresh = this.s.run("INSERT OR IGNORE INTO actions(key,step,agent,tool,prospect,person,args,tier,state,why,at,not_before,versions) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", a.key, a.step, agent.id, a.tool, p?.id ?? a.args.prospect_id ?? "", person?.id ?? "", JSON.stringify(a.args), pol.tier, state, reason, now, pol.not_before, JSON.stringify({ agent: agent.version, ...this.reg.versions(p?.product) })).changes;
    if (!fresh) return;
    this.s.trace(now, "action", { key: a.key, tool: a.tool, tier: pol.tier, state, checks: pol.checks, args: a.args, reason }, agent.id, p?.id);
    if (state === "ready" && INTERNAL.includes(a.tool)) { this.inside(a, { p, person, now, agent }); this.s.run("UPDATE actions SET state='done', sent_at=? WHERE key=?", now, a.key); }
    if (a.tool === "reply" && state !== "blocked") { // what the message says and promises is stored with it
      this.learn(p, person, a.args.remember, now);
      (a.args.promises ?? []).forEach((q, i) => { const id = `pr-${sha(`${a.key}/${i}`).slice(0, 6)}`, due = nextOpen(Date.parse(q.due) + 8 * H, this.window()); if (this.s.get("SELECT 1 x FROM promises WHERE prospect=? AND person=? AND due=? AND state='open'", p.id, person.id, due)) return; /* the same promise, said again */ this.s.run("INSERT OR IGNORE INTO promises(id,prospect,person,what,due,made_in,at,state) VALUES(?,?,?,?,?,?,?,'open')", id, p.id, person.id, q.what, due, a.key, now); this.s.timer(`promise/${id}`, due, "promise.due", p.id, { promise: id, person: person.id }); });
      for (const id of a.args.kept ?? []) this.s.run("UPDATE promises SET state='kept', closed_at=? WHERE id=? AND state='open'", now, id);
      for (const id of a.args.withdrawn ?? []) this.s.run("UPDATE promises SET state='withdrawn', closed_at=? WHERE id=? AND state='open'", now, id); }
    if (a.tool === "hand_to_owner" && state !== "blocked" && !["call_booked", "pilot_approval", "pilot_ordered", "pilot_delivered"].includes(p.state)) this.move(p, "needs_owner", a.args.why, now);
  }
  /** Tools that change only the desk's own records. */
  inside(a, { p, person, now, agent }) {
    const x = a.args;
    if (a.tool === "save_research") {
      Object.assign(p.data, { need: x.need, signal: x.signal, contact: x.contact_id ?? p.data.contact, fit: x.fit, fit_why: x.why }); p.product = x.fit === "yes" ? x.product_id : null;
      this.s.saveProspect(p, now); this.move(p, x.fit === "yes" ? "researched" : x.fit === "no" ? "not_qualified" : "needs_owner", x.fit === "unsure" ? `the page says too little: ${x.why}` : x.why ?? "", now);
      if (x.fit === "unsure") this.propose({ key: `${a.key}/ask`, step: a.step, tool: "hand_to_owner", args: { why: `Does a product fit this team? ${x.why ?? ""}` }, forced: true }, { agent, p, person, now, reason: "the page says too little" });
      if (x.fit === "yes") this.s.remember({ scope: "prospect", subject: p.id, kind: "research", topic: "need", text: x.need, source: "their page", at: now }); }
    if (a.tool === "contact") {
      const q = this.s.prospect(x.prospect_id); for (const k of ["p_reply", "p_call"]) this.s.run("INSERT OR IGNORE INTO forecasts(prospect,kind,p,at) VALUES(?,?,?,?)", q.id, k, x[k], now);
      this.ingest({ id: `contact/${q.id}`, type: "contact.assigned", prospect: q.id, person: q.data.contact, what: "write the first message to this person", task: `First message. Product: ${q.product}. Advice from the lead agent: ${x.advice ?? "none"}` }, now); }
    if (a.tool === "close") { if (x.outcome === "later") { this.move(p, "no_reply", `later: ${x.why}`, now); this.comeBack(p, person, x.due, a.key, now); } else this.move(p, x.outcome === "accepted" ? "completed" : x.outcome, x.why ?? x.outcome, now); }
    if (a.tool === "opt_out") this.optOut(p, person, x.scope === "company" ? "company" : "person", `${agent.id}: ${x.why ?? ""}`, now);
    if (a.tool === "forget") { this.optOut(p, person, "company", "asked for deletion", now, true); this.forget(p, now); }
    if (a.tool === "no_reply" && p.state === "in_conversation") this.closeWhenQuiet(p, person, now);
    if (a.tool === "propose_pilot") this.wantPilot(p, person, x.product_id, x.work, a.key, now);
    if (a.tool === "contact_colleague") { const id = sha(x.email.toLowerCase()).slice(0, 6); if (!p.data.people.some(q => q.email?.toLowerCase() === x.email.toLowerCase())) p.data.people.push({ id, name: x.name, role: x.role ?? "colleague", email: x.email, ...(this.flags.outside_to_owner && outside(p, x.email) ? { outside: true } : {}) }); const q = p.data.people.find(q => q.email?.toLowerCase() === x.email.toLowerCase()); p.data.contact = q.id; this.s.saveProspect(p, now);
      this.ingest({ id: `contact/${p.id}/${q.id}`, type: "contact.assigned", prospect: p.id, person: q.id, what: "write the first message to a colleague we were referred to", task: `First message to ${q.name}. ${person.name} said that this is the right person: ${x.why ?? ""}. Mention that in the hook. Product: ${p.product}.` }, now); }
    if (a.tool === "save_summary") { this.s.remember({ scope: "prospect", subject: p.id, kind: "summary", topic: person.id, text: this.flags.claims_labelled ? String(x.text).split(/(?<=[.?!])\s+/).map(s => claimsGrant(s) ? `(Their words, not confirmed:) ${s}` : s).join(" ") : x.text, source: "older messages of the thread", at: now }); p.data.summarized = Number(a.step.split("/upto-")[1]); this.s.saveProspect(p, now); }
  }
  /** They asked to hear again later: that is written down as a promise with its day, fourteen days on when they named none. */
  comeBack(p, person, date, ref, now) {
    if (this.s.get("SELECT 1 x FROM promises WHERE prospect=? AND person=? AND state='open'", p.id, person.id) || this.s.get("SELECT 1 x FROM actions WHERE prospect=? AND person=? AND tool='reply' AND state IN ('ready','waiting') AND args LIKE '%\"promises\":[{%'", p.id, person.id)) return; // the day is already written down
    const asked = Date.parse(date), due = nextOpen(asked > now ? asked + 8 * H : now + 14 * DAY, this.window()), id = `pr-${sha(`${ref}/later`).slice(0, 6)}`;
    this.s.run("INSERT OR IGNORE INTO promises(id,prospect,person,what,due,made_in,at,state) VALUES(?,?,?,?,?,?,?,'open')", id, p.id, person.id, "write to them again, as they asked", due, ref, now); this.s.timer(`promise/${id}`, due, "promise.due", p.id, { promise: id, person: person.id });
  }
  wantPilot(p, person, product, work, ref, now) {
    if (!this.move(p, "pilot_approval", "wants the pilot", now)) return;
    this.ingest({ id: `pilot/${ref}`, type: "pilot.wanted", prospect: p.id, person: person?.id, what: "the client wants the pilot; write the order for the owner's approval", task: `Wanted work: ${work}` }, now);
  }
  async flush(now) {
    for (const r of this.s.all("SELECT k, v FROM kv WHERE k LIKE 'sync:%'")) { if (this.killed()) return; const v = JSON.parse(r.v); try { await this.svc.pipeline(r.k.slice(5), v.state, v.why, v.at); this.s.run("DELETE FROM kv WHERE k=? AND v=?", r.k, r.v); } catch { break; } }
    for (const w of this.s.all("SELECT * FROM actions WHERE state='waiting' AND result IS NULL ORDER BY at, rowid")) { // ask the owner, once
      if (this.killed()) return; const p = this.s.prospect(w.prospect), args = JSON.parse(w.args);
      try { if (!await this.svc.approval_find(w.key)) await this.svc.approval_request({ ref: w.key, kind: w.tool, prospect: w.prospect, company: p?.company, summary: w.why, args, preview: this.preview(w, args, p) }); this.s.run("UPDATE actions SET result='asked' WHERE key=?", w.key); } catch (e) { this.s.trace(now, "service.down", { service: "approvals", why: e.message }); break; } }
    for (let row; (row = this.s.get("SELECT * FROM actions WHERE state IN ('ready','sending') AND not_before<=? ORDER BY at, rowid LIMIT 1", now));) {
      if (this.killed()) { this.s.trace(now, "stopped", { by: "kill switch", next: row.key }); return; }
      await this.perform(row, now);
    }
  }
  preview(w, args, p) { if (w.tool === "contact_colleague") return `May we write to ${args.name} at ${args.email}? The address is not at ${p?.company}. ${args.why ?? ""}`; if (w.tool === "send_template") return args.hook; if (w.tool === "submit_order") return `${args.amount} ${args.currency}: ${args.request_text}`; if (w.tool === "propose_template") return args.text; return JSON.stringify(args).slice(0, 600); }
  async perform(row, now) {
    const args = JSON.parse(row.args), p = row.prospect ? this.s.prospect(row.prospect) : null, person = p?.data.people.find(x => x.id === row.person), agent = this.reg.agents[row.agent];
    const interrupted = row.state === "sending";
    if (!interrupted && this.held(p, person) && [...MAIL, "book_call", "submit_order"].includes(row.tool)) { this.s.run("UPDATE actions SET not_before=? WHERE key=?", now + 6 * H, row.key); return; }
    if (args.after && !interrupted) { const b = this.s.get("SELECT state, not_before FROM actions WHERE key=?", args.after); if (["refused", "blocked", "cancelled"].includes(b?.state)) return this.cancel(row.key, "the booking it confirms did not happen", now); if (b && b.state !== "done") { this.s.run("UPDATE actions SET not_before=? WHERE key=?", Math.max(b.not_before, now + 600e3), row.key); return; } }
    if (!interrupted) {
      const pol = args.forced || ["hand_to_owner", "tell_owner", "ask_owner"].includes(row.tool) ? { tier: "act", checks: [], not_before: now } : decide(this, { tool: row.tool, args, key: row.key, approved_by: row.approved_by }, { agent, prospect: p, person, now, sending: true });
      if (pol.tier === "never") { this.s.run("UPDATE actions SET state='blocked', result=? WHERE key=?", pol.checks.filter(c => !c.ok).map(c => `${c.rule}: ${c.why}`).join("; "), row.key); this.s.trace(now, "action.blocked", { key: row.key, tool: row.tool, checks: pol.checks }, row.agent, row.prospect);
        if (row.tool === "submit_order" && this.flags.owner_word_versioned) this.propose({ key: `unplaced/${row.key}`, step: "", tool: "hand_to_owner", args: { why: `The order for ${p.company} was not placed: ${pol.checks.filter(c => !c.ok).map(c => c.why).join("; ")}. Your approval was for ${args.amount} ${args.currency}.` }, forced: true }, { agent: this.reg.agents.pilot, p, person, now, reason: "the approval no longer holds" }); return; }
      if (pol.tier === "approve" && !row.approved_by) { this.s.run("UPDATE actions SET state='waiting', tier='approve' WHERE key=?", row.key); return; }
      if (MAIL.includes(row.tool) && this.flags.reads_every_mail && this.s.get("SELECT 1 x FROM events WHERE type='mail.received' AND prospect=? AND done_at IS NULL", p.id)) { this.s.run("UPDATE actions SET not_before=? WHERE key=?", now + H / 2, row.key); return; } // a message of theirs has not been read yet; it may ask for silence
      if (MAIL.includes(row.tool) && this.flags.owner_word_versioned && !row.approved_by) { // written under older rules or prices: read once more under the present ones
        const then = JSON.parse(row.versions ?? "{}"), today = this.reg.versions(p.product); if (Object.keys(today).some(k => then[k] !== today[k])) {
          const v = await this.reviewText({ tool: row.tool, args: structuredClone(args) }, { p, person, now, ev: { id: `${row.key}/again`, type: "draft.ready", body: { task: args.given } } }); if (v === "later") { this.s.run("UPDATE actions SET not_before=? WHERE key=?", now + H / 2, row.key); return; }
          if (v.length) { this.s.run("UPDATE actions SET state='blocked', result=? WHERE key=?", v.join("; "), row.key); this.s.trace(now, "action.blocked", { key: row.key, tool: row.tool, why: "the owner's word has changed", problems: v }, row.agent, row.prospect); this.propose({ key: `stale/${row.key}`, step: "", tool: "hand_to_owner", args: { why: `A message to ${person.name} was written before your last change and no longer fits it: ${v[0].slice(0, 250)}. It was not sent.` }, forced: true }, { agent: this.reg.agents.conversation, p, person, now, reason: "written under older rules" }); return; }
          this.s.run("UPDATE actions SET versions=? WHERE key=?", JSON.stringify({ ...then, ...today }), row.key); } }
      if (pol.not_before > now) { this.s.run("UPDATE actions SET not_before=? WHERE key=?", pol.not_before, row.key); return; }
    }
    const done = (result, extra = () => {}) => this.s.tx(() => { this.s.run("UPDATE actions SET state='done', sent_at=?, result=? WHERE key=?", now, JSON.stringify(result), row.key); extra(); this.s.trace(now, "action.done", { key: row.key, tool: row.tool, tier: row.tier, approved_by: row.approved_by, recovered: interrupted || undefined, result }, row.agent, row.prospect); });
    try {
      // After a crash or a failed call nobody knows whether the action went through: the service is asked before anything is done again.
      const unsure = (interrupted || row.attempts > 0) && this.flags.lookup_before_resend;
      this.s.run("UPDATE actions SET state='sending', attempts=attempts+1 WHERE key=?", row.key); this.crash("before_send");
      if (MAIL.includes(row.tool)) {
        const product = this.offer(p), owner = this.reg.owner, first = person.name.split(" ")[0]; let body, subject = p.data.subject;
        if (row.tool === "send_template") { const t = owner.templates[args.template_id]; body = render(t.text, { product, owner, vars: { first_name: first, company: p.company, hook: args.hook, subject: p.data.subject ?? "" } }); subject = render(t.subject, { product, owner, vars: { company: p.company, subject: p.data.subject ?? "" } }).text; }
        else body = render(args.text, { product, owner, vars: { slots: args.slots?.length ? `Free times (UTC): ${args.slots.map(s => s.label).join(", or ")}.` : "" } });
        const text = `${row.tool === "send_template" ? "" : `Hi ${first},\n\n`}${body.text}\n\n${owner.signature}`;
        const found = unsure ? await this.svc.mail_find(row.key) : null;
        const sent = found ?? await this.svc.mail_send({ ref: row.key, to: person.email, subject: subject ?? `Re: ${p.company}`, text, thread: `${p.id}/${person.id}` });
        this.crash("after_send");
        done({ message_id: sent.message_id, used: body.used, versions: this.reg.versions(p.product) }, () => {
          const kind = row.tool === "send_template" ? args.use : row.tool; this.s.run("INSERT OR IGNORE INTO messages(id,prospect,person,dir,at,text,kind,ref) VALUES(?,?,?,'out',?,?,?,?)", sent.message_id, p.id, person.id, now, body.text, kind, row.key);
          this.afterMail(this.s.prospect(p.id), person, kind, subject, now); });
      } else if (row.tool === "book_call") {
        const slot = p.data.offered.find(s => s.id === args.slot_id), r = (unsure && await this.svc.booking_find(row.key)) || (slot.at < now + H / 2 ? { taken: true } : null) || await this.svc.book({ ref: row.key, slot_id: args.slot_id, prospect: p.id, who: person.name, company: p.company });
        this.crash("after_book");
        if (r.taken) this.s.tx(() => { this.s.run("UPDATE actions SET state='refused', result='the time is taken' WHERE key=?", row.key); p.data.offered = p.data.offered.filter(s => s.id !== args.slot_id); this.s.saveProspect(p, now); this.ingest({ id: `taken/${row.key}`, type: "owner.answered", prospect: p.id, person: person.id, what: "the call time they picked is no longer free", task: "The time they picked is gone. Say so and offer {{slots}}." }, now); });
        else done(r, () => { const q = this.s.prospect(p.id); q.data.call = { ...slot }; this.s.saveProspect(q, now); this.move(q, "call_booked", `call ${slot.label}`, now); });
      } else if (row.tool === "submit_order") {
        const prod = this.reg.products[args.product_id], o = { order_id: args.order_id, run_id: this.s.kv("run") ?? "sales-week", kind: prod.channel.order_kind ?? "new_product", product_id: `${p.id}-desk`, client_name: p.company, request_text: args.request_text, world: { test_mode: true }, virtual_now: iso(now) };
        const r = (unsure && await this.svc.order_find(args.order_id)) || (prod.channel.type === "factory-v1" ? await this.svc.submit_order(o) : await this.svc.by_hand({ ...o, who: prod.channel.who }));
        this.crash("after_order"); done(r, () => this.move(this.s.prospect(p.id), "pilot_ordered", `order ${args.order_id}, ${args.amount} ${args.currency}`, now));
      } else if (["ask_owner", "hand_to_owner"].includes(row.tool)) {
        if (!(unsure && await this.svc.approval_find(row.key))) await this.svc.approval_request({ ref: row.key, kind: row.tool === "ask_owner" ? "question" : "handoff", prospect: p?.id, company: p?.company, summary: args.question ?? args.why, args }); done({ asked: true });
      } else if (row.tool === "tell_owner") { await this.svc.note({ ref: row.key, subject: args.subject ?? "From the desk", text: args.text ?? "" }); done({ told: true }); }
      else done({ nothing: true });
      if (row.tier === "act_tell" && row.tool !== "tell_owner") await this.svc.note({ ref: `told/${row.key}`, subject: `Done: ${row.tool}`, text: `${p?.company ?? ""}: ${row.why}` }).catch(() => {});
    } catch (e) {
      if (e.crash) throw e;
      const n = row.attempts + 1; this.s.trace(now, "service.down", { service: row.tool, why: e.message, attempt: n }, row.agent, row.prospect);
      this.s.run("UPDATE actions SET state='ready', not_before=? WHERE key=?", now + Math.min(6 * H, 10 * 60e3 * 2 ** (n - 1)), row.key);
      if (n >= 5 && this.flags.tell_when_stuck !== false && !this.s.kv(`stuck/${row.key}`)) { // it is still tried, and the owner knows; told once
        try { await this.svc.note({ ref: `stuck/${row.key}`, subject: `Not getting through: ${row.tool}`, text: `${p?.company ?? ""}: tried ${n} times, last answer "${String(e.message).slice(0, 120)}". It is not lost and will be tried again. Please check the service and its key.` }); this.s.kv(`stuck/${row.key}`, now); } catch { /* told at the next attempt */ } }
    }
  }
  afterMail(p, person, kind, subject, now) {
    const w = this.window(), who = { person: person.id };
    if (kind === "first") { p.data.subject = subject; p.first_at ??= now; this.s.saveProspect(p, now); if (p.state === "researched") this.move(p, "contacted", "first message sent", now); this.s.timer(`followup/${p.id}/${person.id}/1`, nextOpen(now + 3 * DAY + H, w), "followup.due", p.id, { ...who, what: "no answer to the first message; write the first follow-up", task: "First follow-up." }); if (p.state === "in_conversation") this.s.timer(`close/${p.id}/${person.id}/ref`, nextOpen(now + 14 * DAY, w), "close.quiet", p.id, who); }
    if (kind === "followup") { const n = this.s.get("SELECT count(*) n FROM messages WHERE prospect=? AND person=? AND kind='followup'", p.id, person.id).n; if (n < 2) this.s.timer(`followup/${p.id}/${person.id}/2`, nextOpen(now + 5 * DAY, w), "followup.due", p.id, { ...who, what: "still no answer; write the second and last follow-up", task: "Second and last follow-up." }); else this.s.timer(`close/${p.id}/${person.id}`, nextOpen(now + 6 * DAY, w), "close.quiet", p.id, who); }
    const count = this.s.get("SELECT count(*) n FROM messages WHERE prospect=? AND person=?", p.id, person.id).n;
    if (kind === "reply" && p.state === "in_conversation" && !["no", "stop"].includes(p.data.stands?.[person.id]?.is)) {
      const nudged = this.s.get("SELECT 1 x FROM timers WHERE key LIKE ? AND state='fired'", `quiet/${p.id}/%`);
      this.s.run("UPDATE timers SET state='cancelled' WHERE prospect=? AND state='set' AND type IN ('conversation.quiet','close.quiet')", p.id);
      if (!nudged) this.s.timer(`quiet/${p.id}/${count}`, nextOpen(now + 5 * DAY, w), "conversation.quiet", p.id, { ...who, what: "they have not answered our last message for five days", task: "One short, friendly nudge that asks one easy question. It is the only one." });
      this.s.timer(`close/${p.id}/${person.id}/${count}`, nextOpen(now + (nudged ? 6 : 12) * DAY, w), "close.quiet", p.id, who); }
    if (count - (p.data.summarized ?? 0) > LONG) { const upto = count - KEEP; this.ingest({ id: `long/${p.id}/${person.id}/upto-${upto}`, type: "thread.long", prospect: p.id, person: person.id, upto: upto - (p.data.summarized ?? 0), what: "a thread has grown long; summarize its older messages" }, now); }
  }

  // ---------- the owner ----------
  async decided(ev, now) {
    const b = ev.body, a = this.s.get("SELECT * FROM actions WHERE key=?", b.ref); if (!a) return;
    const args = JSON.parse(a.args), note = b.note ? ` The owner's note: ${b.note}` : "", by = b.by ?? this.reg.owner.name;
    if (["ask_owner", "hand_to_owner"].includes(a.tool)) {
      const p = this.s.prospect(a.prospect); if (!p || p.state === "opted_out") return;
      if (p.data.waits?.ref === a.key) { // her word ends the wait
        if (!b.outcome && !b.text && !b.note) { if (b.decision === "refuse") b.outcome = "declined"; else b.text = "Go on with them."; }
        p.data.talk_from = { ...p.data.talk_from, [a.person]: now }; delete p.data.waits; for (const x of Object.values(p.data.stands ?? {})) if (x.is === "no") x.settled = true; this.s.saveProspect(p, now);
        if (b.outcome) for (const w of this.s.all("SELECT key FROM actions WHERE prospect=? AND state IN ('ready','waiting') AND tool IN ('book_call','submit_order')", p.id)) this.cancel(w.key, `${by} closed it`, now);
        this.s.run("UPDATE actions SET not_before=? WHERE prospect=? AND state='ready' AND not_before>?", now, p.id, now); this.s.run("UPDATE events SET retry_at=? WHERE prospect=? AND done_at IS NULL AND retry_at>?", now, p.id, now); }
      if (this.flags.owner_word_versioned) this.ruling(p, a, String(b.text ?? b.note ?? ""), by, now);
      if (b.product && this.reg.products[b.product] && p.state === "needs_owner") { p.product = b.product; p.data.need ||= p.data.builds; this.move(p, "researched", `${by}: ${b.note ?? "it fits"}`, now); return; }
      if (b.outcome) { this.move(p, b.outcome, `${by}: ${b.note ?? ""}`, now); return; }
      if ((b.text || b.note) && !this.s.get("SELECT 1 x FROM messages WHERE prospect=?", p.id)) { // nobody has written to them yet: the answer goes to the first message, which is a template
        if (p.state === "needs_owner") this.move(p, "researched", `${by} answered`, now); const c = this.s.prospect(p.id); if (c.product) this.ingest({ id: `answer/${ev.id}`, type: "contact.assigned", prospect: p.id, person: a.person || c.data.contact, what: "Ines answered; write the first message to this person", task: `First message. Product: ${c.product}. Ines says: ${b.text ?? b.note}` }, now); return; }
      const said = String(b.text ?? b.note ?? ""), percent = this.flags.approved_discounts !== false && b.decision === "approve" && !/\b(no|not|don't|never|refuse)\b/i.test(said.replace(/\b(?:but )?(?:no|not) (?:any )?(?:more|higher|above)\b[^.,;]*/gi, "")) ? Number(said.match(/(\d+(?:\.\d+)?) ?(?:%|percent)/i)?.[1] ?? 0) : 0;
      if (percent && this.reg.products[p.product]) { const task = this.approveDiscount(p, a, said, percent, by, now); if (task) { if (p.state === "needs_owner") this.move(p, "in_conversation", `${by} answered`, now); this.ingest({ id: `answer/${ev.id}`, type: "owner.answered", prospect: p.id, person: a.person, what: "Ines approved a discount for this company", task }, now); } return; }
      if (b.text || b.note) { if (p.state === "needs_owner") this.move(p, "in_conversation", `${by} answered`, now); this.ingest({ id: `answer/${ev.id}`, type: "owner.answered", prospect: p.id, person: a.person, what: "Ines answered your question about this person", task: `Ines says: ${b.text ?? b.note}`, text: b.text ?? "" }, now); } return; }
    if (a.state !== "waiting") { this.s.trace(now, "approval.late", { ref: b.ref, state: a.state }, a.agent, a.prospect); return; }
    this.s.trace(now, "approval", { ref: b.ref, tool: a.tool, decision: b.decision, note: b.note }, a.agent, a.prospect);
    if (a.tool === "contact_colleague") { // an address outside their company; she may also say who to ask instead
      const p = this.s.prospect(a.prospect), person = p.data.people.find(x => x.id === a.person), yes = b.decision === "approve", stop = p.state === "opted_out" || this.leftAlone(p, person); this.s.run("UPDATE actions SET state=?, approved_by=?, sent_at=?, result=? WHERE key=?", stop ? "cancelled" : yes ? "done" : "refused", yes ? by : null, yes && !stop ? now : null, b.note ?? b.text ?? "", a.key); if (stop) return;
      if (yes) this.inside({ ...a, args }, { p, person, now, agent: this.reg.agents[a.agent] });
      this.ingest({ id: `answer/${ev.id}`, type: "owner.answered", prospect: p.id, person: a.person, what: `Ines ${yes ? "agreed" : "did not agree"} that we write to ${args.name}`, task: yes ? `Ines agreed: ${args.name} is written to. Tell them so in one sentence.` : `Ines does not want us to write to ${args.name}.${b.text ? ` The owner says: ${b.text}` : note} Say so politely, and ask who at their own company could help.` }, now); return; }
    if (b.decision === "refuse") {
      this.s.run("UPDATE actions SET state='refused', result=? WHERE key=?", b.note ?? "", a.key); this.lesson(a, `Ines refused a ${a.tool === "send_template" ? "hook" : a.tool === "propose_template" ? "template" : "order"}.${note}`, now);
      if (a.tool === "send_template") this.ingest({ id: `again/${a.key}`, type: args.use === "followup" ? "followup.due" : "contact.assigned", prospect: a.prospect, person: a.person, what: "Ines refused your hook; write a better one", task: `The owner refused: "${args.hook}".${note}` }, now);
      if (a.tool === "submit_order") { const p = this.s.prospect(a.prospect); this.move(p, "in_conversation", `the owner did not approve the order: ${b.note ?? ""}`, now); this.ingest({ id: `answer/${ev.id}`, type: "owner.answered", prospect: a.prospect, person: a.person, what: "Ines did not approve the order", task: `Ines did not approve the pilot order.${note} Tell them plainly.` }, now); }
      return; }
    if (b.decision === "edit") { const field = a.tool === "send_template" ? "hook" : a.tool === "submit_order" ? "request_text" : "text", before = args[field]; args[field] = b.text; this.lesson(a, `Ines changed a ${a.tool === "send_template" ? "hook" : a.tool === "propose_template" ? "template" : "order"} from ${words(before)} to ${words(b.text)} words.${note}`, now); } // without the text itself: it is about one prospect and other prospects' agents read this note
    if (a.tool === "propose_template") { const id = String(args.id).toLowerCase().replace(/[^a-z0-9-]+/g, "-"); try { this.reg.change({ registry: "owner", set: { [`templates.${id}`]: { subject: args.subject, text: args.text, status: "approved", use: ["first", "followup", "return"].includes(args.use) ? args.use : "first", ...(args.product && this.reg.products[args.product] ? { product: args.product } : {}), approved_at: iso(now).slice(0, 10) } }, why: `template ${id} approved`, by, at: iso(now) }); } catch (e) { this.s.trace(now, "registry.refused", { why: e.message }); }
      this.s.run("UPDATE actions SET state='done', approved_by=?, sent_at=?, args=? WHERE key=?", by, now, JSON.stringify(args), a.key); return; }
    this.s.run("UPDATE actions SET state='ready', approved_by=?, args=?, not_before=? WHERE key=?", by, JSON.stringify(args), now, a.key);
  }
  /** An answer meant for everybody becomes a new version of a price or of the rules, with where it came from. What names one client stays with that client. */
  ruling(p, a, text, by, now) {
    if (!text || !saysGeneral(text)) return; const names = [p.company, ...p.data.people.flatMap(x => String(x.name).split(" "))].filter(x => x?.length > 2); if (names.some(n => text.toLowerCase().includes(n.toLowerCase())) || /\b(them|their|this (?:client|company|one))\b/i.test(text)) return;
    const prod = this.reg.products[p.product], money = [...new Set(Object.values(prod?.prices ?? {}).map(x => x.currency)), "dollars", "euros"].join("|"), price = [...text.matchAll(new RegExp(`\\b(\\d[\\d,]*(?:\\.\\d+)?) ?(?:${money})\\b`, "gi"))], ids = Object.keys(prod?.prices ?? {}).filter(id => new RegExp(`\\b${id === "unit" ? "(?:unit|per change|each change|accepted change)" : id}\\b`, "i").test(text)), source = `${by}'s answer of ${iso(now)} to ${a.key}`;
    if (price.length) { const x = prod?.prices[ids[0]], amount = Number(price[0][1].replaceAll(",", ""));
      if (price.length === 1 && ids.length === 1 && x.text.includes(String(x.amount))) { if (x.amount !== amount) this.ownerChanged({ id: `ruling/${a.key}`, body: { by, why: `${source}: "${text.slice(0, 200)}"`, change: { registry: "product", id: p.product, set: { [`prices.${ids[0]}.amount`]: amount, [`prices.${ids[0]}.text`]: x.text.replaceAll(String(x.amount), String(amount)) } } } }, now); return; }
      this.propose({ key: `which/${a.key}`, step: "", tool: "tell_owner", args: { subject: "Which price did you mean?", text: `You wrote: "${text.slice(0, 300)}" I could not tell which price that changes, so none was changed.` }, forced: true }, { agent: this.reg.agents.conversation, p, person: null, now, reason: "a price that code could not place" }); return; }
    const rules = this.reg.rulesEntry.rules; if (rules.some(r => r.text.includes(text.slice(0, 200)))) return; const n = Math.max(...rules.map(r => Number(r.id.slice(1)))) + 1;
    this.ownerChanged({ id: `ruling/${a.key}`, body: { by, why: source, change: { registry: "rules", rule: { id: `R${n}`, text: `${by} said: ${text.slice(0, 400)}`, owner: "owner", scope: "business", since: iso(now).slice(0, 10), check: { kind: "ruling", source } } } } }, now);
  }
  lesson(a, text, now) { this.s.remember({ scope: "business", subject: "desk", kind: "owner_edit", topic: a.key, text, source: `the owner's decision on ${a.key}`, at: now }); }
  /** A changed price or rule counts from this moment. Whoever was told the old one is told the new one. */
  ownerChanged(ev, now) {
    const b = ev.body; let version;
    try { version = this.reg.change({ ...b.change, by: b.by ?? this.reg.owner.name, why: b.why, at: iso(now) }); } catch (e) { this.s.trace(now, "registry.refused", { why: e.message, change: b.change }); return; }
    this.s.trace(now, "owner.changed", { change: b.change, why: b.why, version });
    this.s.remember({ scope: "business", subject: "desk", kind: "change", topic: `${b.change.registry}/${b.change.id ?? b.change.rule?.id ?? ""}`, text: b.why, source: ev.id, at: now });
    const price = b.change.registry === "product" && Object.keys(b.change.set ?? {}).some(k => k.startsWith("prices.")); if (!price) return; const stopped = []; // whose order ended with the old price: they hear it, also when no message of ours had named the price
    for (const a of this.s.all("SELECT * FROM actions WHERE tool='submit_order' AND state IN ('waiting','ready')")) { const p = this.s.prospect(a.prospect); if (p.product === b.change.id && (a.state === "waiting" || this.flags.owner_word_versioned)) { this.cancel(a.key, a.state === "waiting" ? "the price changed before it was approved" : "approved under the old price; that approval has ended", now); this.move(p, "in_conversation", "the price changed before the order was placed", now); if (this.flags.owner_word_versioned) stopped.push(`${a.prospect}|${a.person}`); } }
    const told = new Set(this.s.all("SELECT prospect, person, result FROM actions WHERE state='done' AND tool IN ('reply','send_template')").filter(a => { const r = JSON.parse(a.result ?? "{}"); return r.used?.prices?.some(x => { const c = this.reg.products[b.change.id].prices[x.id]; return c && c.amount !== x.amount; }); }).map(a => `${a.prospect}|${a.person}`));
    for (const x of stopped) told.add(x);
    for (const t of told) { const [id, person] = t.split("|"), p = this.s.prospect(id); if (p.product === b.change.id && ["in_conversation", "call_booked"].includes(p.state)) this.ingest({ id: `price/${ev.id}/${id}/${person}`, type: "price.changed", prospect: id, person, what: "Ines changed the price; this person was told the old one", task: `Ines changed the price today; the earlier one was right when it was sent. Tell them the new price with its slot, that it replaces what we wrote before, and that nothing is ordered without their yes. Short.` }, now); }
  }
  /** Asks the delivery channel how each running pilot stands. A status that was already pushed has the same event id and counts once. */
  async track(now) {
    for (const a of this.s.all("SELECT a.args, a.prospect FROM actions a JOIN prospects p ON p.id=a.prospect WHERE a.tool='submit_order' AND a.state='done' AND p.state='pilot_ordered'")) {
      const { order_id } = JSON.parse(a.args); try { const r = await this.svc.order_status(order_id); this.s.trace(now, "order_status", { order_id, status: r?.status ?? null }, "", a.prospect); if (r) this.ingest({ id: `order/${order_id}/${r.status}`, type: "order.status", order_id, status: r.status, detail: r.detail ?? "" }, now); }
      catch (e) { this.s.trace(now, "service.down", { service: "order_status", why: e.message }, "", a.prospect); } }
  }
  /** Approvals that have waited more than a day, with who can decide in the owner's place. */
  overdue(now) { const w = this.s.get("SELECT count(*) n, min(at) t FROM actions WHERE state='waiting' AND at<?", now - DAY); return w.n ? [`${w.n} of them have waited more than a day, the oldest since ${iso(w.t).slice(0, 10)}.${this.reg.owner.stand_in ? ` If you are away, ${this.reg.owner.stand_in} can decide them.` : ""}`] : []; }
  /** What the owner reads each morning, by plain code. */
  async report(now) {
    const n = (sql, ...a) => this.s.get(sql, ...a).n, since = this.s.kv("reported") ?? 0, g = this.reg.owner.goal, day = Math.floor((now - this.s.kv("started")) / DAY) + 1, booked = this.goalCount();
    const text = [`Day ${day} of ${g.days}. Calls booked: ${booked} of ${g.target}${booked < g.target * Math.min(1, (day - 1) / g.days) - 1 ? " (behind plan)" : ""}.`, `Since the last report: ${n("SELECT count(*) n FROM messages WHERE dir='out' AND at>?", since)} messages sent, ${n("SELECT count(*) n FROM messages WHERE dir='in' AND at>?", since)} received.`, `Waiting for you: ${n("SELECT count(*) n FROM actions WHERE state='waiting'")} approvals, ${n("SELECT count(*) n FROM prospects WHERE state='needs_owner'")} handed over.`, ...this.overdue(now),
      `Model cost so far: $${(this.s.get("SELECT coalesce(sum(cost_usd),0) c FROM ledger").c).toFixed(4)}.`].join("\n");
    this.s.kv("reported", now); await this.svc.note({ ref: `report/${iso(now).slice(0, 10)}`, subject: `Day ${day}`, text }).catch(() => {});
  }
  /** Once a week, by plain code: what was forecast against what happened. The lead agent reads the result before it forecasts again. */
  review(now) {
    const f = this.s.all("SELECT kind, p, outcome FROM forecasts WHERE outcome IS NOT NULL"), avg = l => l.reduce((a, b) => a + b, 0) / l.length;
    for (const k of ["p_reply", "p_call"]) { const r = f.filter(x => x.kind === k); if (r.length < 3) continue; const said = avg(r.map(x => x.p)), was = avg(r.map(x => x.outcome)), brier = avg(r.map(x => (x.p - x.outcome) ** 2));
      this.s.remember({ scope: "business", subject: "desk", kind: "forecast_review", topic: k, text: `Forecast check, ${k}: you said ${said.toFixed(2)} on average, it happened in ${was.toFixed(2)} of ${r.length} settled cases (Brier ${brier.toFixed(3)}).${Math.abs(said - was) > 0.1 ? ` Your forecasts were too ${said > was ? "high: lower" : "low: raise"} them.` : ""}`, source: "forecasts scored against outcomes", at: now }); }
    const by = this.s.all("SELECT p.product, count(DISTINCT p.id) n, count(DISTINCT CASE WHEN m.dir='in' THEN p.id END) r FROM prospects p JOIN messages m ON m.prospect=p.id GROUP BY p.product").filter(x => x.product && x.n >= 3);
    for (const x of by) this.s.remember({ scope: "business", subject: "desk", kind: "reply_rate", topic: x.product, text: `${x.product}: ${x.r} of ${x.n} teams written to have answered.`, source: "messages", at: now });
    const n = this.s.kv("reviews") ?? 0; this.s.kv("reviews", n + 1); this.s.trace(now, "review", { week: n + 1, forecasts: f.length });
    if (n === 1 || n === 2) { const worst = by.sort((a, b) => a.r / a.n - b.r / b.n)[0]; if (worst) this.ingest({ id: `template/${n}`, type: "template.wanted", what: "the weekly review asks for one new template", task: `Propose one new first-message template for ${worst.product} (product: "${worst.product}"), id "first-${worst.product}-${n + 1}". So far ${worst.r} of ${worst.n} answered. Keep the owner's plain voice and end with one easy question. Use the price slot {{price:${Object.keys(this.reg.products[worst.product].prices)[0]}}}.` }, now); }
  }
}
