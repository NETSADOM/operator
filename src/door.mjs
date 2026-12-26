// The front door of operator@1.0.0: describe, start_session, deliver, status, stop. Every answer to a keyed call is stored, so a retry gets the
// first answer and nothing happens twice, also after a restart. With work (src/world.mjs) the desk acts in the world; an event that takes longer than
// its deadline is answered "deferred" and finished afterwards. Without it, events are only stored. A stop never waits for anything.
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mcpClient } from "./mcp.mjs";

export const KINDS = ["tick", "mail.received", "approval.decided", "owner.changed", "call.updated", "delivery.updated"];
const bad = message => Object.assign(new Error(message), { code: "invalid_input" });

export function door({ dir, products = [], connect = mcpClient, log = () => {}, work = null, wait = { start: 48000, event: 100000 } }) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "door.sqlite"));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS answers (k TEXT PRIMARY KEY, v TEXT); CREATE TABLE IF NOT EXISTS received (id TEXT, run TEXT, kind TEXT, virtual_now TEXT, payload TEXT, PRIMARY KEY (run, id)); CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)");
  const kv = (k, v) => v === undefined ? JSON.parse(db.prepare("SELECT v FROM kv WHERE k=?").get(k)?.v ?? "null") : db.prepare("INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(k, JSON.stringify(v));
  const once = (key, make) => { const had = db.prepare("SELECT v FROM answers WHERE k=?").get(key); if (had) return JSON.parse(had.v); const out = make(); db.prepare("INSERT INTO answers VALUES(?,?)").run(key, JSON.stringify(out)); return out; };
  let looking = Promise.resolve(), desk = null; const going = new Map(), passFile = path.join(dir, "session.token");
  const within = (p, ms, late) => { let t; return Promise.race([p, new Promise(ok => { t = setTimeout(() => ok(late), ms); })]).finally(() => clearTimeout(t)); };
  /** The world's token is kept in a file of its own while a session is open, so that a restart can go on. It is deleted at the stop. */
  const begin = async (run, session, world) => { const mcp = await connect(world.mcp_url, world.operator_token, { timeoutMs: 90000 }); desk = work({ dir, run, session, mcp, log }); return desk; };
  if (work && existsSync(passFile) && !kv("stopped")) { const world = JSON.parse(readFileSync(passFile, "utf8")); if (world.run === kv("run") && !(Date.parse(world.expires_at) < Date.now())) looking = begin(kv("run"), kv("session"), world).then(d => d.resume()).catch(e => log("resume.failed", { why: e.message })); }

  /** Reads which tools the world offers. Reading only: nothing in the world is changed. */
  async function discover(run, world) {
    try {
      const mcp = await connect(world.mcp_url, world.operator_token), tools = await mcp.listTools(), file = s => path.join(dir, `${s}-${run.replace(/[^\w-]/g, "_")}.json`);
      writeFileSync(file("world"), JSON.stringify(tools, null, 1) + "\n");
      const has = new Set(tools.map(t => t.name)), seen = {}, look = async (name, args = {}) => { if (!has.has(name)) return null; try { return seen[`${name} ${JSON.stringify(args)}`] = await mcp.call(name, args); } catch (e) { seen[`${name} ${JSON.stringify(args)}`] = { error: e.message }; return null; } };
      const ids = (x, k) => [...new Set([...JSON.stringify(x ?? "").matchAll(new RegExp(`"${k}":"([^"]+)"`, "g"))].map(m => m[1]))];
      for (const id of ids(await look("crm_list_leads"), "(?:lead_)?id")) await look("crm_get_lead", { lead_id: id });
      for (const id of ids(await look("policy_list"), "(?:page_)?id")) await look("policy_read", { page_id: id });
      for (const name of ["view", "world_channel_list", "world_channel_inbox", "calendar_list_bookings"]) await look(name);
      await look("calendar_list_slots", { owner: "owner" }); writeFileSync(file("seen"), JSON.stringify(seen, null, 1) + "\n");
      log("world", { run, tools: tools.map(t => t.name) });
    } catch (e) { log("world.failed", { run, why: e.message }); }
  }

  /** Once per event id: a repeat waits for the same work and gets the same answer. */
  function act(id, kind, payload, at) {
    const k = `event/${kv("run")}/${id}`, had = db.prepare("SELECT v FROM answers WHERE k=?").get(k); if (had) return JSON.parse(had.v); if (going.has(id)) return going.get(id);
    const keep = x => once(k, () => ({ event_id: id, ...x })); if (kv("stopped")) return keep({ status: "ignored", summary: "The owner stopped the desk. Nothing is done." });
    const p = within(looking.then(() => desk ? desk.handle(id, kind, payload, at) : { status: "deferred", summary: "The world could not be reached." }), wait.event, { status: "deferred", summary: "Still working on it." }).then(keep).finally(() => going.delete(id)); going.set(id, p); return p;
  }
  const tools = {
    describe: () => ({ contract: "operator", contract_version: "1", name: "operator-desk", version: "0.2.0", products }),
    start_session(a) {
      if (typeof a.run_id !== "string" || !a.run_id) throw bad("run_id is missing");
      return once(`start/${a.run_id}`, () => {
        const { world, ...session } = a;
        kv("run", a.run_id); kv("stopped", false); kv("session", { ...session, world: { mcp_url: world?.mcp_url, expires_at: world?.expires_at } }); // the token is not written down
        if (world?.mcp_url && world.operator_token) { if (work) { writeFileSync(passFile, JSON.stringify({ run: a.run_id, mcp_url: world.mcp_url, operator_token: world.operator_token, expires_at: world.expires_at }), { mode: 0o600 }); const old = desk; desk = null; old?.stop(); old?.queue.finally(() => old.close()); looking = begin(a.run_id, session, world).then(d => d.open()).catch(e => log("open.failed", { why: e.message })); } else looking = discover(a.run_id, world); }
        return { accepted: true };
      });
    },
    deliver(a) {
      if (typeof a.event_id !== "string" || !a.event_id) throw bad("event_id is missing");
      if (typeof a.kind !== "string" || !a.kind) throw bad("kind is missing");
      if (work) return act(a.event_id, a.kind, a.payload, a.virtual_now);
      return once(`event/${kv("run")}/${a.event_id}`, () => {
        db.prepare("INSERT OR IGNORE INTO received VALUES(?,?,?,?,?)").run(a.event_id, kv("run") ?? "", a.kind, String(a.virtual_now ?? ""), JSON.stringify(a.payload ?? {}));
        if (kv("stopped")) return { event_id: a.event_id, status: "ignored", summary: "The owner stopped the desk. Nothing is done." };
        if (!KINDS.includes(a.kind)) return { event_id: a.event_id, status: "ignored", summary: `The desk does not know events of the kind ${a.kind.slice(0, 80)}.` };
        return { event_id: a.event_id, status: "deferred", summary: "Stored. The desk is not yet connected to this world's tools, so nothing was done." };
      });
    },
    status: () => ({ state: kv("stopped") ? "stopped" : "idle", in_flight: [...going.keys()] }),
    stop(a) {
      if (typeof a.stop_id !== "string" || !a.stop_id) throw bad("stop_id is missing");
      return once(`stop/${kv("run")}/${a.stop_id}`, () => { kv("stopped", true); rmSync(passFile, { force: true }); return { stopped: true, open_actions: desk?.stop() ?? 0 }; });
    }
  };
  return { call: (name, args) => { if (!Object.hasOwn(tools, name)) throw Object.assign(new Error(`no tool ${String(name).slice(0, 60)}`), { code: "unknown_tool" }); const out = tools[name](args ?? {}); return work && name === "start_session" ? within(looking, wait.start).then(() => out) : out; }, /* what only people know is asked before the session counts as open */
    /** A webhook of the world: decisions, calls, deliveries. Taken at once, worked on afterwards. */
    hook: item => { const b = item.body ?? {}; if (work && !kv("stopped") && item.webhook_id) act(`hook-${item.webhook_id}`, b.type ?? item.type, b.data ?? {}, undefined); return {}; },
    settled: () => Promise.all([looking, ...going.values()]), close: () => { desk?.close(); db.close(); } };
}
