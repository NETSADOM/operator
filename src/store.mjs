// The desk's own state, one SQLite file per run: events, checkpoints of agent turns, actions, memory, timers, traces and costs.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

export class Store {
  constructor(dir) {
    if (dir !== ":memory:") mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(dir === ":memory:" ? dir : path.join(dir, "operator.sqlite"));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, type TEXT, prospect TEXT, at INT, body TEXT, done_at INT, retry_at INT, tries INT DEFAULT 0);
CREATE TABLE IF NOT EXISTS steps (key TEXT PRIMARY KEY, agent TEXT, event_id TEXT, prospect TEXT, at INT, state TEXT, output TEXT);
CREATE TABLE IF NOT EXISTS actions (key TEXT PRIMARY KEY, step TEXT, agent TEXT, tool TEXT, prospect TEXT, person TEXT, args TEXT, tier TEXT, state TEXT, why TEXT, at INT, not_before INT, attempts INT DEFAULT 0, sent_at INT, result TEXT, versions TEXT, approved_by TEXT);
CREATE TABLE IF NOT EXISTS memory (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT, subject TEXT, kind TEXT, topic TEXT, text TEXT, source TEXT, at INT, replaced_by INT, forgotten_at INT);
CREATE TABLE IF NOT EXISTS promises (id TEXT PRIMARY KEY, prospect TEXT, person TEXT, what TEXT, due INT, made_in TEXT, at INT, state TEXT, closed_at INT);
CREATE TABLE IF NOT EXISTS prospects (id TEXT PRIMARY KEY, company TEXT, state TEXT, product TEXT, data TEXT, why TEXT, first_at INT, updated INT);
CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, prospect TEXT, person TEXT, dir TEXT, at INT, text TEXT, kind TEXT, ref TEXT);
CREATE TABLE IF NOT EXISTS optouts (key TEXT PRIMARY KEY, scope TEXT, at INT, source TEXT);
CREATE TABLE IF NOT EXISTS timers (key TEXT PRIMARY KEY, due INT, type TEXT, prospect TEXT, body TEXT, state TEXT);
CREATE TABLE IF NOT EXISTS forecasts (id INTEGER PRIMARY KEY AUTOINCREMENT, prospect TEXT, kind TEXT, p REAL, at INT, outcome INT, scored_at INT, UNIQUE(prospect, kind));
CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, at INT, agent TEXT, prospect TEXT, model TEXT, tokens_in INT, tokens_out INT, cost_usd REAL, ms INT, outcome TEXT);
CREATE TABLE IF NOT EXISTS trace (id INTEGER PRIMARY KEY AUTOINCREMENT, at INT, kind TEXT, agent TEXT, prospect TEXT, body TEXT);`);
    this.q = new Map();
  }
  sql(text) { let s = this.q.get(text); if (!s) this.q.set(text, s = this.db.prepare(text)); return s; }
  get(text, ...a) { return this.sql(text).get(...a); }
  all(text, ...a) { return this.sql(text).all(...a); }
  run(text, ...a) { return this.sql(text).run(...a); }
  /** Everything in fn is kept, or nothing is. Calls may nest. */
  tx(fn) {
    if (this.depth) return fn();
    this.depth = 1; this.db.exec("BEGIN IMMEDIATE");
    try { const r = fn(); this.db.exec("COMMIT"); return r; } catch (e) { this.db.exec("ROLLBACK"); throw e; } finally { this.depth = 0; }
  }
  kv(k, v) { if (v === undefined) { const r = this.get("SELECT v FROM kv WHERE k=?", k); return r ? JSON.parse(r.v) : undefined; } this.run("INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", k, JSON.stringify(v)); return v; }
  trace(at, kind, body, agent = "", prospect = "") { this.run("INSERT INTO trace(at,kind,agent,prospect,body) VALUES(?,?,?,?,?)", at, kind, agent ?? "", prospect ?? "", JSON.stringify(body)); }
  prospect(id) { const p = this.get("SELECT * FROM prospects WHERE id=?", id); return p ? { ...p, data: JSON.parse(p.data) } : null; }
  saveProspect(p, at) { this.run("INSERT INTO prospects(id,company,state,product,data,why,first_at,updated) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET company=excluded.company,state=excluded.state,product=excluded.product,data=excluded.data,why=excluded.why,first_at=excluded.first_at,updated=excluded.updated", p.id, p.company, p.state, p.product ?? null, JSON.stringify(p.data), p.why ?? null, p.first_at ?? null, at); }
  timer(key, due, type, prospect, body = {}) { this.run("INSERT OR IGNORE INTO timers(key,due,type,prospect,body,state) VALUES(?,?,?,?,?,'set')", key, due, type, prospect ?? null, JSON.stringify(body)); }
  /** Memory. A later entry on the same subject, kind and topic replaces the earlier one; both stay readable. */
  remember({ scope, subject, kind, topic = "", text, source, at }) {
    const last = this.get("SELECT id, text FROM memory WHERE scope=? AND subject=? AND kind=? AND topic=? AND replaced_by IS NULL AND forgotten_at IS NULL ORDER BY id DESC", scope, subject, kind, topic);
    if (last?.text === text) return last.id;
    const id = Number(this.run("INSERT INTO memory(scope,subject,kind,topic,text,source,at) VALUES(?,?,?,?,?,?,?)", scope, subject, kind, topic, text, source, at).lastInsertRowid);
    if (last) this.run("UPDATE memory SET replaced_by=? WHERE id=?", id, last.id);
    return id;
  }
  recall(scope, subject, kind) { return this.all(`SELECT * FROM memory WHERE scope=? AND subject=? ${kind ? "AND kind=?" : ""} AND replaced_by IS NULL AND forgotten_at IS NULL ORDER BY id`, ...[scope, subject, kind].filter(Boolean)); }
}
