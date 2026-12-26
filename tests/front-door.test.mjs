// The operator@1.0.0 front door against a fake relay and a fake world, over real HTTP.
import { test } from "node:test"; import assert from "node:assert/strict";
import http from "node:http"; import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path";
import { door } from "../src/door.mjs"; import { ROOT } from "../src/infra.mjs";

const open = [], temp = t => { const d = mkdtempSync(path.join(tmpdir(), "door-")); t.after(async () => { for (let x; (x = open.pop());) { await x.settled(); x.close(); } rmSync(d, { recursive: true, force: true }); }); return d; };
const use = x => (open.push(x), x);
const world = { mcp_url: "http://world.invalid/mcp", operator_token: "tok-secret-1", expires_at: "2027-01-01T00:00:00Z" };
const session = { run_id: "r1", client_name: "Acme", brief: "Sell.", goal: { text: "Calls", measure: "calls_booked" }, world, virtual_now: "2027-01-04T08:00:00Z" };
const fakeWorld = async () => ({ listTools: async () => [{ name: "crm.list", inputSchema: {} }] });

test("describe says the contract in exactly these words", t => { const d = use(door({ dir: temp(t), connect: fakeWorld })); const x = d.call("describe"); assert.equal(x.contract, "operator"); assert.equal(x.contract_version, "1"); assert.ok(x.name && x.version); });
test("a session opens once, saves the world's tools and not its token", async t => { const dir = temp(t); let opened = 0; const d = door({ dir, connect: async () => { opened++; return fakeWorld(); } });
  assert.deepEqual(d.call("start_session", session), { accepted: true }); assert.deepEqual(d.call("start_session", session), { accepted: true }); await d.settled(); d.close(); assert.equal(opened, 1); assert.match(readFileSync(path.join(dir, "world-r1.json"), "utf8"), /crm\.list/);
  for (const f of ["door.sqlite", "world-r1.json"]) assert.ok(!readFileSync(path.join(dir, f)).includes("tok-secret-1"), f); });
test("an event gets the same answer again, also after a restart and a stop", t => { const dir = temp(t); let d = door({ dir, connect: fakeWorld }); const e = { event_id: "e1", kind: "tick", virtual_now: "x", payload: {} }, first = d.call("deliver", e); assert.equal(first.status, "deferred"); d.close(); d = use(door({ dir, connect: fakeWorld }));
  assert.deepEqual(d.call("deliver", e), first); assert.deepEqual(d.call("stop", { stop_id: "s1" }), { stopped: true, open_actions: 0 }); assert.deepEqual(d.call("stop", { stop_id: "s1" }), { stopped: true, open_actions: 0 }); assert.equal(d.call("status").state, "stopped"); assert.deepEqual(d.call("deliver", e), first); assert.equal(d.call("deliver", { ...e, event_id: "e2" }).status, "ignored");
  d.call("start_session", { ...session, run_id: "r2", world: undefined }); assert.equal(d.call("status").state, "idle"); });
test("what is missing or unknown is an error, not silence", t => { const d = use(door({ dir: temp(t), connect: fakeWorld })); for (const [n, a] of [["nothing", {}], ["toString", {}], ["deliver", {}], ["start_session", {}], ["stop", {}]]) assert.throws(() => d.call(n, a), n); });

test("over the relay every item is answered", async t => {
  const items = [{ message_id: "1", kind: "health" }, { message_id: "2", kind: "call", tool: "status", args: {} }, { message_id: "3", kind: "call", tool: "nope", args: {} }], replies = []; let n = 0;
  const s = http.createServer((q, r) => { let b = ""; q.on("data", d => b += d).on("end", () => { const m = JSON.parse(b); if (!m.id) return r.writeHead(202).end(); const p = m.params; let out = {}; if (p.name === "endpoint_inbox_next") out = { item: items[n++] ?? null }; if (p.name === "endpoint_reply") replies.push(p.arguments);
    r.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify(out) }] } })}\n\n`); }); });
  await new Promise(ok => s.listen(0, ok)); t.after(() => s.close()); const dir = temp(t); // never the folder of a live run
  const c = spawn(process.execPath, [path.join(ROOT, "bin", "front-door.mjs")], { env: { ...process.env, SIMHOURS_HOST: `http://127.0.0.1:${s.address().port}`, SIMHOURS_RELAY_KEY: "fake", DOOR_ITEMS: "3", DOOR_DIR: dir } });
  const code = await new Promise(ok => c.on("exit", ok));
  assert.equal(code, 0); assert.equal(replies[0].output.contract, "operator"); assert.ok(replies[1].output.state); assert.equal(replies[2].error.code, "unknown_tool"); });
