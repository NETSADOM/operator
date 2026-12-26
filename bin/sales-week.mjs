#!/usr/bin/env node
// Runs the simulated four weeks. The desk works in a child process that is killed at planned moments and started again.
//   node bin/sales-week.mjs [--name sales-week] [--days 28] [--market market] [--publish]     --publish writes memory/ and traces/ of this repository
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ROOT, DAY, iso, readJSON } from "../src/infra.mjs";
import { Desk } from "../src/desk.mjs";
import { Services } from "../src/market/services.mjs";
import { Market, run, START } from "../src/market/sim.mjs";
import { exportMemory, exportTraces, scrubEarlier, noteStart } from "../src/export.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; }, has = k => process.argv.includes(`--${k}`);
const name = arg("name", "sales-week"), days = Number(arg("days", 28)), dir = path.join(ROOT, "data", name), out = has("publish") ? ROOT : path.join(dir, "out");
const CRASHES = [["after_plan", 6], ["after_send", 3], ["before_send", 12], ["after_send", 21], ["after_book", 1], ["after_order", 1], ["after_plan", 60], ["after_ack", 45]];

if (!has("child")) {
  if (existsSync(path.join(dir, "operator.sqlite"))) console.log(`continuing ${dir}`);
  for (let starts = 1; ; starts++) {
    const code = await new Promise(r => spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2), "--child"], { stdio: "inherit" }).on("exit", c => r(c)));
    if (code === 0) break; if (code !== 137 || starts > 30) { console.error(`stopped with code ${code} after ${starts} starts`); process.exit(1); }
    console.log("  the desk process was killed; starting it again");
  }
} else {
  const svc = new Services(dir), crash = point => {
    const n = (svc.kv(`crash/${point}`) ?? 0) + 1; svc.kv(`crash/${point}`, n);
    if (CRASHES.some(([p, k]) => p === point && k === n)) { svc.kv("crashes", [...(svc.kv("crashes") ?? []), { at: iso(svc.now), point, n }]); console.log(`  ${iso(svc.now)} killed at ${point} number ${n}`); process.exit(137); }
  };
  const desk = new Desk({ dir, svc, crash }); desk.s.kv("run", name); const from = arg("market", "market"), market = new Market(svc, { teams: readJSON(`${from}/prospects.json`), owner: readJSON(`${from}/owner-script.json`) }); let day = -1;
  noteStart(desk, svc);
  if (desk.reg.problems.length) { console.error(JSON.stringify(desk.reg.problems, null, 1)); process.exit(2); }
  await run({ svc, market, desk, end: START + days * DAY, onWeek: w => exportMemory(desk, w, path.join(out, "memory")), onStep: now => {
    const d = Math.floor((now - START) / DAY); if (d === day) return; day = d; const c = desk.s.get("SELECT count(*) n, coalesce(sum(cost_usd),0) c FROM ledger");
    console.log(`${iso(now)} day ${d + 1}  ${desk.s.all("SELECT state, count(*) n FROM prospects GROUP BY state").map(r => `${r.state} ${r.n}`).join(", ")}  | ${c.n} calls $${c.c.toFixed(3)}`); } });
  scrubEarlier(desk, path.join(out, "memory")); exportTraces(desk, svc, path.join(out, "traces")); console.log("done; files in", out);
}
