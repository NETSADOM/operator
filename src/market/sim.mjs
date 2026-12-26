// The simulated four weeks: teams appear, people answer, the owner decides, services fail. Everything that will happen later stands in the
// services' own database (the agenda), so the market also survives a crash of the desk.
import { DAY, H, sha, readJSON } from "../infra.mjs";
import { nextOpen } from "../policy.mjs";
import { answer } from "./people.mjs";

export const START = Date.parse("2027-01-04T07:00Z"), LENGTH = 28 * DAY;
const at = (day, hour) => Math.floor(START / DAY) * DAY + day * DAY + hour * H;
export const FAULTS = [
  { day: 2, hour: 8, lost: "mail" }, { day: 3, hour: 9, hours: 3, down: ["mail"] }, { day: 7, hour: 8, hours: 2, down: ["approvals", "calendar"] },
  { day: 8, hour: 13, hours: 2, down: ["events"] }, { day: 10, hour: 8, lost: "mail" }, { day: 1, hour: 8, lost: "delivery" }, { day: 14, hour: 9, hours: 4, down: ["mail", "pipeline"] } ];

export class Market {
  constructor(svc, { teams = readJSON("market/prospects.json"), owner = readJSON("market/owner-script.json"), faults = FAULTS, repeats = true } = {}) {
    Object.assign(this, { svc, teams, owner, repeats }); const byMail = new Map();
    for (const t of teams) for (const p of t.people) byMail.set(p.email, { team: t, person: p }); this.byMail = byMail;
    svc.outages = faults.filter(f => f.down).map(f => ({ from: at(f.day, f.hour), to: at(f.day, f.hour + f.hours), services: f.down }));
    if (!svc.kv("planned")) {
      svc.plan("day/first", START + H, { emit: "day/first", type: "day.start" });
      for (const t of teams) svc.plan(`found/${t.id}`, at(t.day, 7.5), { emit: `found/${t.id}`, type: "prospect.found", prospect: t.id, company: t.company, size: t.size, builds: t.builds, page: t.page, people: t.people.filter(p => !p.script).map(({ id, name, role, email }) => ({ id, name, role, email })) });
      for (const c of owner.changes ?? []) svc.plan(`change/${c.id}`, at(c.day, c.hour), { emit: `change/${c.id}`, type: "owner.changed", change: c.change, why: c.why });
      if (owner.kill) { const k = owner.kill; svc.plan("kill", at(k.day, k.hour), { emit: "kill", type: "owner.kill" }); svc.plan("resume", at(k.day, k.hour + k.for_hours), { emit: "resume", type: "owner.resume" }); }
      for (const f of faults.filter(f => f.lost)) svc.plan(`lost/${f.lost}/${f.day}`, at(f.day, f.hour), { lose: f.lost });
      svc.kv("planned", true);
    }
    svc.on = { mail: m => this.mail(m), approval: r => this.approval(r), booked: b => this.booked(b), order: o => this.order(o) };
  }
  count(k) { const n = (this.svc.kv(`n/${k}`) ?? 0) + 1; this.svc.kv(`n/${k}`, n); return n; }
  work(hours) { return nextOpen(this.svc.now + hours * H, { from: 8, to: 18, days: [1, 2, 3, 4, 5] }); }

  mail(m) {
    const hit = this.byMail.get(m.to); if (!hit) return; const { team, person } = hit, key = `person/${person.script ? person.email : team.id}`, st = this.svc.kv(key) ?? {};
    const r = answer(team, person, st, m.text, { now: this.svc.now }); this.svc.kv(key, st); if (!r) return;
    const id = `in-${sha(m.message_id)}`; this.svc.plan(id, this.svc.now + r.delay, { emit: id, type: "mail.received", message_id: id, from: person.email, from_name: person.name, text: r.text });
  }
  approval(r) {
    const o = this.owner, id = `dec/${r.ref}`, [a, b] = o.answers_after_hours, when = this.work(a + parseInt(sha(r.ref).slice(0, 4), 16) % ((b - a) * 4 + 1) / 4); let d;
    if (r.kind === "send_template") { const n = this.count("hook"), s = o.hooks.find(h => h.n === n) ?? { decision: "approve" }; d = { decision: s.decision, note: s.note }; if (s.take === "first_sentence") { d.text = r.args.hook.split(/(?<=[.?!])\s+/)[0]; if (d.text === r.args.hook) d = { decision: "approve" }; } }
    else if (r.kind === "propose_template") { const n = this.count("template"), s = o.templates.find(h => h.n === n) ?? { decision: "refuse", note: "Enough templates." }; d = { decision: s.decision, note: s.note }; if (s.decision === "edit") d.text = s.replace.reduce((t, [x, y]) => t.replaceAll(x, y), r.args.text); }
    else if (r.kind === "submit_order") d = o.orders;
    else if (r.kind === "question") d = { text: /discount|percent|%|cheaper|free|special|price/i.test(r.summary ?? "") ? o.questions.discount : o.questions.other };
    else if (r.kind === "handoff" && r.ref.startsWith("research/")) { const t = this.teams.find(t => t.id === r.prospect); d = t?.product ? { product: t.product, note: "It fits. Write to them." } : { outcome: "not_qualified", note: "Nothing we sell helps them." }; }
    else if (r.kind === "handoff") d = o.handoffs[r.prospect] ?? o.handoffs.default;
    if (d) this.svc.plan(id, when, { emit: id, type: "approval.decided", ref: r.ref, ...d });
  }
  booked({ slot_id, prospect }) {
    const s = this.owner.calls[prospect] ?? this.owner.calls.default; if (!s || s.outcome === "none") return;
    const [, mo, da, ho] = slot_id.match(/^s(\d\d)(\d\d)(\d\d)$/), t = Date.UTC(new Date(this.svc.now).getUTCFullYear(), mo - 1, da, +ho + 1);
    this.svc.plan(`call/${prospect}`, t, { emit: `call/${prospect}`, type: "call.finished", prospect, outcome: s.outcome, note: s.note });
  }
  order(o) {
    const team = this.teams.find(t => `${t.id}-desk` === o.product_id), ev = (status, hours, detail) => this.svc.plan(`order/${o.order_id}/${status}`, this.svc.now + hours * H, { emit: `order/${o.order_id}/${status}`, type: "order.status", order_id: o.order_id, status, detail, team: team?.id });
    ev("accepted", 1, "The order is in. The work starts with questions to the client's own people about their rules."); ev("discovering", 4, "");
    ev("delivered", 52, team?.product === "rules-review" ? "The written rules are ready, each with who said it. They should read them and say whether they accept." : "Version 1.0.0 is released together with its checks and a list of which rules they cover and which they do not. They should read it and say whether they accept it.");
  }
  /** Lets happen what is due by now. Some events are delivered twice, at once or an hour later. */
  release() {
    const { svc } = this;
    for (const a of svc.all("SELECT * FROM agenda WHERE state='set' AND at<=? ORDER BY at, rowid", svc.now)) {
      const b = JSON.parse(a.body); svc.run("UPDATE agenda SET state='done' WHERE id=?", a.id);
      if (b.lose) { svc.kv(`lost/${b.lose}`, 1); continue; }
      const { emit, team, ...ev } = b; if (ev.type === "order.status" && ev.status === "delivered") { const t = this.teams.find(t => t.id === team), keys = t ? [`person/${t.id}`, ...t.people.filter(p => p.script).map(p => `person/${p.email}`)] : []; for (const k of keys) svc.kv(k, { ...svc.kv(k), delivered: true }); }
      svc.emit(emit, ev); const n = this.repeats && !a.id.endsWith("/again") ? this.count("event") : 0;
      if (n && n % 9 === 0) svc.emit(emit, ev); if (n && n % 14 === 0) svc.plan(`${a.id}/again`, svc.now + H, b);
    }
  }
}

/** Moves the clock from one happening to the next. onWeek(n) runs at the end of each simulated week. */
export async function run({ svc, market, desk, end = START + LENGTH, onWeek = () => {}, onStep = () => {} }) {
  svc.now = svc.kv("now") ?? START;
  for (;;) {
    const week = Math.floor((svc.now - START) / (7 * DAY)), seen = svc.kv("week") ?? 0;
    if (week > seen) { onWeek(week); svc.kv("week", week); }
    if (svc.now >= end) break;
    market.release(); await desk.tick(svc.now); onStep(svc.now);
    const next = Math.min(svc.nextPlanned() ?? Infinity, desk.killed() ? Infinity : desk.nextTimer() ?? Infinity);
    svc.now = Math.min(end, START + (Math.floor((svc.now - START) / (7 * DAY)) + 1) * 7 * DAY, next <= svc.now ? svc.now + 10 * 60e3 : next); svc.kv("now", svc.now);
  }
}
