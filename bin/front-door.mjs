#!/usr/bin/env node
// Connects out to the Sim Hours relay and answers as operator@1.0.0.
//   node bin/front-door.mjs      needs SIMHOURS_RELAY_KEY in .env; keeps its state and what it received in data/door/
import { appendFileSync } from "node:fs";
import path from "node:path";
import { ROOT, env, sleep } from "../src/infra.mjs";
import { door } from "../src/door.mjs";
import { mcpClient } from "../src/mcp.mjs";
import { Registry } from "../src/registry.mjs";
import { World } from "../src/world.mjs";

const host = env.SIMHOURS_HOST ?? "https://swan.10academy.org", key = env.SIMHOURS_RELAY_KEY, dir = env.DOOR_DIR ?? path.join(ROOT, "data", "door");
if (!key) { console.error("SIMHOURS_RELAY_KEY is not set. Put it in .env."); process.exit(1); }
// tokens never reach the screen or the log
const clean = x => JSON.stringify(x, (k, v) => /token|secret|key/i.test(k) && typeof v === "string" ? "[hidden]" : v);
const log = (what, x) => { const line = clean({ at: new Date().toISOString(), what, ...x }); appendFileSync(path.join(dir, "log.jsonl"), line + "\n"); console.log(line.slice(0, 400)); };
const desk = door({ dir, products: new Registry().live().map(p => p.id), log, work: x => new World(x) });
const relay = await mcpClient(`${host}/api/mcp/relay`, key);
console.log("connected to the relay. Run Check health and Check contract in Sim Hours. Stop with Ctrl+C.");

const limit = Number(env.DOOR_ITEMS ?? Infinity), open = new Set();
/** Each item on its own, so that a stop is taken while an event is still being worked on. */
async function take(item) {
  let answer; await relay.call("endpoint_inbox_ack", { message_id: item.message_id }).catch(() => {});
  try {
    if (item.kind === "probe") answer = { output: { status: 200, body: { ok: true, name: "operator-desk" } } };
    else if (item.kind === "webhook") answer = { output: desk.hook(item) };
    else answer = { output: await desk.call(item.tool ?? "describe", item.args) };
  } catch (e) { answer = { error: { code: e.code ?? "internal_error", message: String(e.message).slice(0, 300) } }; }
  for (let i = 0; i < 4; i++) try { const sent = await relay.call("endpoint_reply", { message_id: item.message_id, ...answer }); log("reply", { message_id: item.message_id, answer, sent }); return; } catch (e) { log("relay.error", { why: e.message }); await sleep(1000 * (i + 1)); }
}
for (let seen = 0; seen < limit;) {
  try {
    const r = await relay.call("endpoint_inbox_next", { wait_s: 20 }), item = r?.item ?? (r?.message_id ? r : null);
    if (!item) continue;
    seen++; log("item", { item }); const p = take(item).finally(() => open.delete(p)); open.add(p);
  } catch (e) { log("relay.error", { why: e.message }); await sleep(2000); }
}
await Promise.all(open); await desk.settled(); desk.close();
