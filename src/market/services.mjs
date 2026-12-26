// The simulated services the desk works through: mail sandbox, calendar, owner's approvals, delivery front door, pipeline record. They live in a
// database of their own, so they keep their state when the desk crashes. They do not remove repeats: a repeated send is a second message.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DAY, H, iso, sha } from "../infra.mjs";

export class Services {
  constructor(dir) {
    if (dir !== ":memory:") mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(dir === ":memory:" ? dir : path.join(dir, "market.sqlite"));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS agenda (id TEXT PRIMARY KEY, at INT, body TEXT, state TEXT);
CREATE TABLE IF NOT EXISTS outbox (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, at INT, body TEXT);
CREATE TABLE IF NOT EXISTS mail (n INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT, ref TEXT, at INT, to_ TEXT, subject TEXT, text TEXT, thread TEXT);
CREATE TABLE IF NOT EXISTS bookings (n INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT, slot_id TEXT, prospect TEXT, who TEXT, at INT, label TEXT);
CREATE TABLE IF NOT EXISTS approvals (n INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT, kind TEXT, prospect TEXT, at INT, body TEXT, decision TEXT, decided_at INT);
CREATE TABLE IF NOT EXISTS orders (n INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT, prospect TEXT, at INT, body TEXT, status TEXT);
CREATE TABLE IF NOT EXISTS notes (n INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT, at INT, subject TEXT, text TEXT);
CREATE TABLE IF NOT EXISTS pipeline (prospect TEXT PRIMARY KEY, state TEXT, why TEXT, at INT);`);
    this.now = 0; this.outages = []; this.on = {};
  }
  run(q, ...a) { return this.db.prepare(q).run(...a); } get(q, ...a) { return this.db.prepare(q).get(...a); } all(q, ...a) { return this.db.prepare(q).all(...a); }
  kv(k, v) { if (v === undefined) { const r = this.get("SELECT v FROM kv WHERE k=?", k); return r ? JSON.parse(r.v) : undefined; } this.run("INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", k, JSON.stringify(v)); }
  #up(name) { const o = this.outages.find(o => this.now >= o.from && this.now < o.to && o.services.includes(name)); if (o) throw Object.assign(new Error(`${name}: 503 unavailable`), { status: 503 }); }
  /** A call that is carried out although the caller only sees a timeout. */
  #lost(name) { const k = `lost/${name}`, l = this.kv(k); if (l > 0) { this.kv(k, l - 1); throw Object.assign(new Error(`${name}: timed out`), { status: 504 }); } }
  plan(id, at, body) { this.run("INSERT OR IGNORE INTO agenda VALUES(?,?,?,'set')", id, at, JSON.stringify(body)); }
  emit(id, body) { this.run("INSERT INTO outbox(id,at,body) VALUES(?,?,?)", id, this.now, JSON.stringify(body)); }
  nextPlanned() { return this.get("SELECT min(at) t FROM agenda WHERE state='set'")?.t ?? null; }

  async events(cursor) { this.#up("events"); const r = this.all("SELECT * FROM outbox WHERE n>? ORDER BY n", cursor); return { events: r.map(x => ({ id: x.id, at: x.at, ...JSON.parse(x.body) })), cursor: r.at(-1)?.n ?? cursor }; }
  async mail_send({ ref, to, subject, text, thread }) { this.#up("mail"); const message_id = `m-${sha(`${ref}/${this.get("SELECT count(*) n FROM mail").n}`)}`; this.run("INSERT INTO mail(message_id,ref,at,to_,subject,text,thread) VALUES(?,?,?,?,?,?,?)", message_id, ref, this.now, to, subject, text, thread ?? ""); this.on.mail?.({ message_id, ref, to, subject, text, thread }); this.#lost("mail"); return { message_id }; }
  async mail_find(ref) { this.#up("mail"); return this.get("SELECT message_id FROM mail WHERE ref=?", ref) ?? null; }
  async slots(now, want = 3) { this.#up("calendar"); const out = [], taken = new Set(this.all("SELECT slot_id FROM bookings").map(b => b.slot_id)), blocked = this.kv("blocked_days") ?? [];
    for (let d = Math.floor(now / DAY) * DAY + DAY; out.length < want && d < now + 14 * DAY; d += DAY) for (const h of [10, 14]) { const t = d + h * H, day = new Date(t).getUTCDay(), id = `s${iso(t).slice(5, 13).replace(/\D/g, "")}`; if ([0, 6, ...blocked].includes(day) || taken.has(id) || out.length >= want) continue; out.push({ id, at: t, label: `${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][day]} ${new Date(t).getUTCDate()} January, ${h}:00`.replace("January", new Date(t).toLocaleString("en", { month: "long", timeZone: "UTC" })) }); }
    return out; }
  async book({ ref, slot_id, prospect, who }) { this.#up("calendar"); if (this.get("SELECT 1 x FROM bookings WHERE slot_id=? AND ref<>?", slot_id, ref)) return { taken: true }; { const [, m, d, h] = slot_id.match(/^s(\d\d)(\d\d)(\d\d)$/); if (Date.UTC(new Date(this.now).getUTCFullYear(), m - 1, d, h) < this.now) return { taken: true }; } this.run("INSERT INTO bookings(ref,slot_id,prospect,who,at) VALUES(?,?,?,?,?)", ref, slot_id, prospect, who, this.now); this.on.booked?.({ ref, slot_id, prospect, who }); return { booked: slot_id }; }
  async booking_find(ref) { const b = this.get("SELECT slot_id FROM bookings WHERE ref=?", ref); return b ? { booked: b.slot_id } : null; }
  async approval_request(r) { this.#up("approvals"); this.run("INSERT INTO approvals(ref,kind,prospect,at,body) VALUES(?,?,?,?,?)", r.ref, r.kind, r.prospect ?? "", this.now, JSON.stringify(r)); this.on.approval?.(r); return { ok: true }; }
  async approval_find(ref) { this.#up("approvals"); return this.get("SELECT ref FROM approvals WHERE ref=?", ref) ?? null; }
  /** Factory contract v1: the same order_id is one order. Every call is kept, so repeats can be counted. */
  async submit_order(o) { this.#up("delivery"); const first = !this.get("SELECT 1 x FROM orders WHERE order_id=?", o.order_id); this.run("INSERT INTO orders(order_id,prospect,at,body,status) VALUES(?,?,?,?,?)", o.order_id, o.product_id, this.now, JSON.stringify(o), first ? "accepted" : "repeat"); if (first) this.on.order?.(o); this.#lost("delivery"); return { order_id: o.order_id, state: "accepted" }; }
  async order_find(id) { this.#up("delivery"); return this.get("SELECT order_id, status state FROM orders WHERE order_id=?", id) ?? null; }
  /** The last status the channel has reached. */
  async order_status(id) { this.#up("delivery"); const r = this.all("SELECT body FROM agenda WHERE id LIKE ? AND id NOT LIKE '%/again' AND at<=? ORDER BY at DESC", `order/${id}/%`, this.now)[0]; if (!r) return null; const b = JSON.parse(r.body); return { status: b.status, detail: b.detail }; }
  async by_hand(o) { return this.submit_order(o); }
  async note({ ref, subject, text }) { if (!this.get("SELECT 1 x FROM notes WHERE ref=?", ref)) this.run("INSERT INTO notes(ref,at,subject,text) VALUES(?,?,?,?)", ref, this.now, subject, text); }
  async pipeline(prospect, state, why, at) { this.#up("pipeline"); this.run("INSERT INTO pipeline VALUES(?,?,?,?) ON CONFLICT(prospect) DO UPDATE SET state=excluded.state, why=excluded.why, at=excluded.at", prospect, state, why ?? "", at); }
}
