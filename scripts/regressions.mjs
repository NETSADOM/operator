// Before and after for a fix: the fix is taken out of a copy of today's code, the test that holds it is run 3 times without it and 3 times with it.
// node scripts/regressions.mjs   writes evals/results/regressions.json
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path"; import { spawnSync } from "node:child_process";
import { ROOT } from "../src/infra.mjs";
const FIXES = [
  { fix: "current values are shown apart from the record", file: "src/context.mjs", find: 'head: "# What holds now', put: 'head: "# Context', test: ["tests/context.test.mjs", "a stored fact stands under"] },
  { fix: "one limit for the whole context, record shortened first", file: "src/context.mjs", find: "if (!(over > 0)) break;", put: "break;", test: ["tests/context.test.mjs", "shortened from the record"] },
  { fix: "over the limit no model is asked", file: "src/desk.mjs", find: "if (ctx.over) {", put: "if (false) {", test: ["tests/context.test.mjs", "no model is asked"] },
  { fix: "a person whose answer could not be written hears that it is with the owner (rule/R3-small)", file: "src/desk.mjs", find: "this.reg.owner.lines.holding && !wanted", put: "false && !wanted", test: ["tests/door.test.mjs", "keeps breaking a rule"] },
  { fix: "a reviewer answer without a verdict is asked for once more (trace/reviewer-catches)", file: "src/desk.mjs", find: "if (!verdict(v).clear && !v.over", put: "if (false && !v.over", test: ["tests/context.test.mjs", "without a verdict"] }
];
const run = (dir, [file, name]) => { let n = 0; for (let i = 0; i < 3; i++) { const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", `--test-name-pattern=${name}`, file], { cwd: dir, encoding: "utf8" }); if (r.status === 0 && /# pass [1-9]/.test(r.stdout)) n++; } return `${n} of 3`; };
const rows = [];
for (const f of FIXES) {
  const dir = mkdtempSync(path.join(tmpdir(), "regress-")); cpSync(ROOT, dir, { recursive: true, filter: s => !/[\\/](\.git|interim-[\w-]+|data|node_modules)([\\/]|$)|\.env$|\.zip$/.test(s.slice(ROOT.length)) });
  const p = path.join(dir, f.file), s = readFileSync(p, "utf8"); if (s.split(f.find).length !== 2) throw new Error(`stale: ${f.fix}`);
  const after = run(dir, f.test); writeFileSync(p, s.replace(f.find, f.put)); const before = run(dir, f.test); rmSync(dir, { recursive: true, force: true });
  rows.push({ fix: f.fix, test: `${f.test[0]}: ${f.test[1]}`, without_the_fix: before, with_the_fix: after }); console.log(f.fix, "| without:", before, "| with:", after);
}
writeFileSync(path.join(ROOT, "evals", "results", "regressions.json"), JSON.stringify(rows, null, 1) + "\n");
