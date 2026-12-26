#!/usr/bin/env node
// The owner's hand on a run. node bin/operator.mjs check | status [run] | waiting [run] | kill [run] | resume [run]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOT, iso } from "../src/infra.mjs";
import { Registry } from "../src/registry.mjs";
import { Store } from "../src/store.mjs";

const [cmd = "check", name = "sales-week"] = process.argv.slice(2);
const dir = path.join(ROOT, "data", name), file = path.join(dir, "KILL");
const switchedOn = () => existsSync(file) && readFileSync(file, "utf8").trim() === "on";

if (cmd === "check") {
  const r = new Registry();
  for (const p of r.problems) console.log(`refused ${p.file}: ${p.problems.join("; ")}`);
  console.log("agents  ", Object.values(r.agents).filter(a => a.status === "live").map(a => `${a.id} v${a.version}`).join(", "));
  console.log("products", r.live().map(p => `${p.id} v${p.version} (${Object.keys(p.claims).length} claims)`).join(", "));
  console.log("rules   ", r.rules.length);
  process.exitCode = r.problems.length ? 1 : 0;
} else if (!existsSync(path.join(dir, "operator.sqlite"))) {
  console.error(`no run at ${dir}`);
  process.exitCode = 1;
} else if (cmd === "kill" || cmd === "resume") {
  writeFileSync(file, cmd === "kill" ? "on\n" : "off\n");
  console.log(cmd === "kill" ? "The switch is on. Nothing leaves until you run resume." : "The switch is off.");
} else {
  const s = new Store(dir);
  if (cmd === "status") {
    console.log("kill switch:", switchedOn() || s.kv("killed") ? "on" : "off");
    for (const r of s.all("SELECT state, count(*) n FROM prospects GROUP BY state")) console.log(`${r.state}: ${r.n}`);
    console.log("calls booked:", s.get("SELECT count(*) n FROM actions WHERE tool='book_call' AND state='done'").n);
    console.log("model cost: $" + s.get("SELECT coalesce(sum(cost_usd),0) c FROM ledger").c.toFixed(4));
  } else if (cmd === "waiting") {
    for (const a of s.all("SELECT * FROM actions WHERE state='waiting' ORDER BY at")) console.log(`${iso(a.at)} ${a.tool} ${a.prospect}: ${a.args.slice(0, 300)}`);
  }
  s.db.close();
}
