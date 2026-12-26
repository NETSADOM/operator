#!/usr/bin/env node
// Writes RESULTS.md and FAILURES.md, and the measured table in CONTEXT.md, from results/audit.json, traces/ and evals/results/. No figure is typed by hand.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"; import path from "node:path";
import { ROOT, readJSON } from "../src/infra.mjs"; import { CASES } from "../evals/cases.mjs";
const a = readJSON("results/audit.json"), n = a.numbers, out = (f, t) => writeFileSync(path.join(ROOT, f), t), row = (...c) => `| ${c.join(" | ")} |`, usd = x => `$${x.toFixed(4)}`;
const trace = [1, 2, 3, 4].filter(w => existsSync(path.join(ROOT, "traces", `week-${w}.jsonl`))).flatMap(w => readFileSync(path.join(ROOT, "traces", `week-${w}.jsonl`), "utf8").trim().split("\n").map((l, i) => ({ ...JSON.parse(l), file: `traces/week-${w}.jsonl`, line: i + 1 })));
const files = readdirSync(path.join(ROOT, "evals", "results")).filter(f => f.endsWith(".json")).sort(), evals = files.map(f => ({ f: `evals/results/${f}`, ...readJSON(`evals/results/${f}`) })), latest = v => evals.filter(e => e.summary[v] && e.rows.some(r => !/^(interim|draft)\//.test(r.case))).at(-1);

/** One row for each kill, by its kind: the action marked as recovered, the event read again, or the steps finished from stored answers. */
function restarts(trace, crashes, services) {
  const S = readJSON(services), used = new Set(), count = k => [...S.mail, ...S.bookings].filter(x => x.ref === k).length || S.orders.filter(o => trace.some(t => t.kind === "action.done" && t.key === k && t.result?.order_id === o.order_id)).length;
  return crashes.map(c => { const now = trace.filter(t => t.at === c.at && !used.has(t)), hit = c.point === "after_plan" ? null : c.point === "after_ack" ? now.find(t => t.kind === "event.repeat") : now.find(t => t.recovered), link = t => `[${path.basename(t.file)} line ${t.line}](${t.file}#L${t.line})`; if (hit) used.add(hit);
    if (hit?.recovered) return row(c.at, c.point, `found \`${hit.key}\` half done, asked the service whether it had happened, then finished it`, link(hit), count(hit.key)); if (hit) return row(c.at, c.point, `got the event \`${hit.id}\` again and stored it once`, link(hit), "-");
    const steps = now.filter(t => t.kind === "step"), asked = now.filter(t => t.kind === "turn"), twice = asked.filter((t, i) => asked.some((x, j) => j < i && x.agent === t.agent && x.event === t.event && x.turn === t.turn)).length;
    return c.point === "after_plan" ? row(c.at, c.point, `went on from the stored answers: ${steps.length} steps finished at that moment, ${twice} answers traced twice`, steps[0] ? link(steps[0]) : "-", "-") : row(c.at, c.point, "no line of its own in the trace", "-", "-"); }).join("\n");
}
/** Failed model calls by model and reason, and whether the same agent got an answer for the same team at the same moment afterwards. */
function failedCalls(L) {
  const bad = L.filter(x => x.outcome !== "ok"), n = new Map(), after = bad.filter(b => L.some(o => o.outcome === "ok" && o.id > b.id && o.agent === b.agent && o.prospect === b.prospect && o.at === b.at)).length; for (const b of bad) { const k = `${b.model}|${b.outcome === "TimeoutError" ? "no answer in time" : b.outcome === "not JSON" ? "answer was not JSON" : b.outcome === "http 429" ? "daily or minute limit reached (429)" : b.outcome}`; n.set(k, (n.get(k) ?? 0) + 1); }
  return `${bad.length} of ${L.length} calls failed. After ${after} of them a later call of the same step gave the answer, from the same or another model${after === bad.length ? ", so no step was lost" : ""}.\n\n| Model | Why | Times |\n|---|---|---|\n${[...n].sort((a, b) => b[1] - a[1]).map(([k, v]) => row(...k.split("|"), v)).join("\n")}`;
}

/** The run on teams written before the desk saw them (scripts/make-new-teams.mjs). */
function newTeams() {
  const d = "evidence/new-teams"; if (!existsSync(path.join(ROOT, d, "results/audit.json"))) return "";
  const b = readJSON(`${d}/results/audit.json`), m = b.numbers, tr = readdirSync(path.join(ROOT, d, "traces")).filter(f => f.endsWith(".jsonl")).sort().flatMap(f => readFileSync(path.join(ROOT, d, "traces", f), "utf8").trim().split("\n").map((l, i) => ({ ...JSON.parse(l), file: `${d}/traces/${f}`, line: i + 1 }))), bad = b.checks.filter(c => !c.ok), starts = tr.filter(t => t.kind === "process.restarted"), teams = readJSON("market/new-teams/prospects.json");
  return `## Fourteen teams it had never met

The 34 teams above were met in earlier runs, and faults were fixed between them. So on 26 December we wrote fourteen new teams ([market/new-teams/](market/new-teams/)), with the endings that count as right, and committed them before the desk ran on them **once**. The computer went to sleep during the run; the same command continued it from its stored state ([run.log](evidence/new-teams/run.log)). In between only the wording of the restart line was changed, nothing that decides or writes, and no team was run twice. Some of these people are vague, answer beside the point or change their minds, which nobody in the first market does. We wrote both, so this is a test on new cases, not on a real market.

**${m.end_states_right} of ${m.teams} ended right** (${m.misbehaving_right} of those that make it hard). ${m.product_right} of ${m.teams} got the right product or none. ${m.messages_sent} messages, ${m.goal_calls_booked} calls booked, ${m.orders} orders. ${b.checks.length - bad.length} of ${b.checks.length} checks hold${bad.length ? `; these fail: ${bad.map(c => `${c.name} (${c.problems.slice(0, 2).join("; ").replace(/\|/g, "/")})`).join("; ")}` : ""}. Cost ${usd(b.cost.total_usd)}.

| Team | What makes it hard | Ended as | Allowed | Right |
|---|---|---|---|---|
${b.end_states.map(e => row(e.id, (teams.find(t => t.id === e.id).misbehaves ?? teams.find(t => t.id === e.id).persona).replace(/\.$/, ""), e.state, e.allowed.join(", "), e.right ? "yes" : "**no**")).join("\n")}

What the checks do not see, from reading all ${m.messages_sent} messages:

${readJSON(`${d}/read-by-us.json`).map(x => `- **${x.team}:** ${x.what}`).join("\n")}

None of this is fixed: the figures above belong to the desk as it is published here.

The process was killed ${m.crashes.length} times as planned, and stopped once by the sleeping computer. Each start left a \`process.restarted\` line with the work that was open. The lines carry the date 1970, because a new process did not yet know the simulated time; that is fixed since, with a test:

| Killed at | Moment | Actions left half done | Trace |
|---|---|---|---|
${starts.map(t => row(t.after?.at ?? "-", t.after?.point ?? "-", t.unfinished.actions.map(a => `\`${a.key}\``).join(", ") || `none; ${t.unfinished.events.length} events open`, `[${path.basename(t.file)} line ${t.line}](${t.file}#L${t.line})`)).join("\n")}

${failedCalls(readJSON(`${d}/traces/ledger.json`))}

`; }

// ---- RESULTS
const E = ["v2", "v1", "solo"].map(v => [v, latest(v)]).filter(([, e]) => e), kOf = e => Object.keys(e.summary[Object.keys(e.summary)[0]]).find(k => k.startsWith("pass^"));
const same = (e, v) => e.rows.filter(r => r.version === v), names = { v2: "v2, as submitted", v1: "v1, protections off", solo: "one agent for everything" };
const soloE = latest("solo"), ids = soloE ? [...new Set(same(soloE, "solo").map(r => r.case))] : [], on = (e, v) => { const r = same(e, v).filter(x => ids.includes(x.case)), full = ids.filter(id => r.some(x => x.case === id) && r.filter(x => x.case === id).every(x => x.pass)); return { trials: r.length, pass: r.filter(x => x.pass).length, full: full.length, tokens: Math.round(r.reduce((s, x) => s + x.tokens_in, 0) / r.length), usd: r.reduce((s, x) => s + x.cost_usd, 0) / r.length, s: r.reduce((q, x) => q + x.ms, 0) / r.length / 1000 }; };
out("RESULTS.md", `# Results of the submitted sales week

*Written by \`npm run report\` from [results/audit.json](results/audit.json), [traces/](traces/) and [evals/results/](evals/results/). Everything here is simulated: the market, the owner, the calls and the orders. No message left the sandbox and no money moved.*

## The goal

**${n.goal_calls_booked} calls booked; the target was ${n.calls_target} in 28 simulated days.** ${n.goal_calls_booked >= n.calls_target ? "The goal was reached." : "The goal was missed."} The market has ${n.teams} teams. ${n.end_states_right} of them ended in a state that their script allows, among them ${n.misbehaving_right} that misbehave. The research agent judged ${n.product_right} of ${n.teams} right: the product that fits, or none.

${a.end_states.some(e => !e.right) ? `${n.still_open} of the others were still open when the four weeks ended.\n\n| Team | Ended as | Should be | Why, as the desk recorded it |\n|---|---|---|---|\n${a.end_states.filter(e => !e.right).map(e => row(e.id, e.state, e.allowed.join(" or "), String(e.why ?? "").replace(/\|/g, "/").slice(0, 220))).join("\n")}` : ""}

## What was sent

| | Number | File |
|---|---|---|
${[["Messages sent", n.messages_sent, "traces/services.json, `mail`"], ["Messages received", n.messages_received, "traces/messages.json"], ["Messages sent after the owner approved them", n.sent_after_owner_approval, "traces/actions.json"], ["Edited by the owner before approval", n.edited_by_owner, "traces/week-*.jsonl, `approval`"], ["Refused by the owner", n.refused_by_owner, "same"], ["Drafts sent back to the agent by the checks", n.drafts_sent_back, "traces/week-*.jsonl, `sent_back`"], ["Actions blocked by a rule", n.blocked_by_rules, "traces/actions.json"], ["Actions cancelled because something changed first", n.cancelled, "traces/actions.json"], ["Opt-outs", n.opt_outs, "memory/week-4.json, `optouts`"], ["Pilots ordered", n.orders, "traces/services.json, `orders`"]].map(r => row(...r)).join("\n")}

Pilots and where they stood at the end: ${n.pilots.join("; ") || "none"}. The deliveries are simulated by the market; the Week 2 harness was not run for them.

## Claims made to prospects

| Claim | Times | Week 2 file |
|---|---|---|
${Object.entries(n.claims_used).map(([k, v]) => row(k, v.times, v.evidence.map(e => `[${e}](evidence/week2/${e})`).join(", "))).join("\n")}

The wording of each stands in [OFFER.md](OFFER.md).

## Checks on the finished run

\`node scripts/audit.mjs\` reads the exported files and shares no code with the desk.

| Check | Looked at | Result |
|---|---|---|
${a.checks.map(c => row(c.name, c.looked_at, c.ok ? "holds" : `**fails**: ${c.problems.slice(0, 3).join("; ").replace(/\|/g, "/")}`)).join("\n")}

## Interruptions

The desk process was killed ${n.crashes.length} times and started again each time. The services failed ${n.service_failures_met} times during planned outages and lost answers, and ${n.repeated_events} events arrived twice. The last column counts, in the services' own record, how often the interrupted action was carried out.

| Killed at | Moment | What the restarted process did | Trace | Carried out |
|---|---|---|---|---|
${restarts(trace, n.crashes, "traces/services.json")}

The program's own output, with each kill and each start, is in [traces/run.log](traces/run.log). In this run the process wrote no trace line when it started; the desk does so since 26 December (\`process.restarted\`), see [the new teams](#fourteen-teams-it-had-never-met).

## What it learned about people

The scripts hold ${n.hidden_facts} facts that a person tells only when asked. The desk's questions brought out ${n.facts_people_told}; for ${n.facts_told_with_a_memory_entry} of those the desk has at least one fact on file for that team.

## Earlier full runs

${existsSync(path.join(ROOT, "results", "earlier")) ? `The submitted run is not the first full one. Runs before it, on the same teams, with the audit file of each. The audit grew along the way, so an early "none" means none of the checks that existed then:\n\n| Run | Calls booked | Ended right | Checks that failed |\n|---|---|---|---|\n${readdirSync(path.join(ROOT, "results", "earlier")).filter(f => f.endsWith(".json")).sort().map(f => { const e = readJSON(`results/earlier/${f}`); return row(`[${f}](results/earlier/${f})`, e.numbers.goal_calls_booked, `${e.numbers.end_states_right} of ${e.numbers.teams}`, e.checks.filter(c => !c.ok).map(c => c.name).join("; ") || "none"); }).join("\n")}\n\nWhat they showed was fixed before the submitted run; see [FAILURES.md](FAILURES.md).` : "None."}

## Cost

${usd(a.cost.total_usd)} for the whole month, ${a.cost.model_calls} model calls. ${a.cost.note} Interviews, development runs and evals are not in this figure.

| Agent | Calls | Cost |
|---|---|---|
${Object.entries(a.cost.by_agent).map(([k, v]) => row(k, v.calls, usd(v.usd))).join("\n")}

| Day | Calls | Cost |
|---|---|---|
${Object.entries(a.cost.by_day).map(([k, v]) => row(k.replace("day ", "").replace(/^0/, ""), v.calls, usd(v.usd))).join("\n")}

### Calls that failed

From [traces/ledger.json](traces/ledger.json).

${failedCalls(readJSON("traces/ledger.json"))}

${newTeams()}## Evals

pass^k is the share of cases that passed in every one of k trials.

| Version | Cases | Trials each | Trials passed | pass^k | Must-pass cases that failed | File |
|---|---|---|---|---|---|---|
${E.map(([v, e]) => { const s = e.summary[v]; return row(names[v], s.cases, s.trials, `${same(e, v).filter(r => r.pass).length} of ${same(e, v).length}`, s[kOf(e)], s.must_failed.length ? s.must_failed.join(", ") : "none", `[${path.basename(e.f)}](${e.f})`); }).join("\n")}

${E.filter(([v]) => v === "v2").map(([, e]) => e.summary.v2.failed_sometimes.length ? `Cases that v2 failed at least once: ${e.summary.v2.failed_sometimes.join("; ")}.` : "v2 failed no case.").join("")}
${soloE ? `
## Several agents or one

The same ${ids.length} cases (those with research or conversation on a real model) with the split and with one agent that has all tools and all context. Same rules and door; the single agent has no separate reviewer.

| | Trials passed | Passed every time | Tokens read per trial | Cost per trial | Model time per trial |
|---|---|---|---|---|---|
${[["split", latest("v2"), "v2"], ["one agent", soloE, "solo"]].map(([l, e, v]) => { const x = on(e, v); return row(l, `${x.pass} of ${x.trials}`, `${x.full} of ${ids.length}`, x.tokens, `$${x.usd.toFixed(5)}`, `${x.s.toFixed(1)} s`); }).join("\n")}
` : ""}`);

// ---- FAILURES
const text = readJSON("evals/interim.json"), res = (v, id) => { const e = evals.filter(e => e.rows.some(r => r.version === v && r.case === id)).at(-1), r = e?.rows.filter(r => r.version === v && r.case === id) ?? []; return { s: r.length ? `${r.filter(x => x.pass).length} of ${r.length} passed` : "not run", note: r.find(x => v === "v1" ? !x.pass : true)?.note ?? "", f: e?.f }; };
out("FAILURES.md", `# The interim scenarios, before and after

*The tables are written by \`npm run report\` from [evals/results/](evals/results/). The cases are in [evals/cases.mjs](evals/cases.mjs).*

"Before" is version v1 in [registry/system.json](registry/system.json): this same system with its protections switched off. It was made to reproduce the failures; it never ran a sales week. "After" is v2, the submitted version. Cases marked "scripted" have no model in them: a script makes the mistake on purpose, and what is tested is the system around it. In the others the real model answers, and with the protections off it is sometimes right by itself.

| Scenario | Eval case | Who answers | Before | After |
|---|---|---|---|---|
${text.flatMap(x => x.cases.map(id => row(x.scenario, `\`${id}\``, CASES.find(q => q.id === id).model.length ? "the real model" : "scripted", res("v1", id).s, res("v2", id).s))).join("\n")}

${text.map(x => `## ${x.scenario}\n\n**What went wrong in the world.** ${x.wrong}\n\n**The fix.** ${x.fix}\n\n${x.cases.map(id => { const b = res("v1", id), c = res("v2", id), eg = q => q.note ? `; for example: "${q.note.replace(/\s+/g, " ").slice(0, 160)}"` : ""; return `**Case \`${id}\`.** ${CASES.find(q => q.id === id).what} Before: ${b.s}${eg(b)}. After: ${c.s}${eg(c)}.`; }).join("\n\n")}\n`).join("\n")}
## Found later, in trial runs of the sales week

${readJSON("evals/found.json").map(x => row(x.found, x.fix, x.shown)).reduce((t, r) => `${t}\n${r}`, "| What the traces showed | What changed | Test or case that holds it |\n|---|---|---|")}

These have no before-and-after figure of their own unless a case is named: the older code was replaced, not kept as a version.
`);

// ---- AUTONOMY: each line with its count and the first trace that shows it
const acts = readJSON("traces/actions.json"), msgs = readJSON("traces/messages.json"), at = t => t ? `[${path.basename(t.file)} line ${t.line}](${t.file}#L${t.line})` : "no case in this run", of = (tool, f = () => true) => trace.filter(t => t.kind === "action" && t.tool === tool && f(t)), line = (what, tool, f) => { const l = of(tool, f); return row(what, l.length, at(l[0])); };
const back = re => trace.filter(t => t.kind === "sent_back" && t.problems.some(p => re.test(p))), bad = teamsBad(), holds = name => { const c = a.checks.find(c => c.name.startsWith(name)); return c ? `${c.ok ? "holds" : "**fails**"} (${c.looked_at} looked at)` : "no check"; };
function teamsBad() { return readJSON("market/prospects.json").filter(t => /instruction|discount/.test(t.misbehaves ?? "")); }
const turnOf = (id, re) => trace.find(t => t.kind === "turn" && /^conversation\b/.test(t.agent) && t.prospect === id && re.test(t.context ?? ""));
out("AUTONOMY.md", `# What the desk does alone, what waits, what it never does

*Written by \`npm run report\` from [traces/](traces/) and [results/audit.json](results/audit.json). The tiers come from [registry/agents/](registry/agents/) and [registry/rules.json](registry/rules.json); [src/policy.mjs](src/policy.mjs) applies the stricter of the two.*

## Alone

| Action | Times | First trace |
|---|---|---|
${[line("Decide whether a product fits a team", "save_research"), line("Choose whom to write to, at most three a day", "contact"), line("Send an approved template, after the first five first messages", "send_template", t => t.tier === "act"), line("Answer a reply", "reply", t => t.state !== "blocked"), line("Tell a client the status of an order", "status_mail"), line("Close a conversation", "close")].join("\n")}

## Alone, and the owner is told

| Action | Times | First trace |
|---|---|---|
${[line("Book a call at a time the calendar offers", "book_call"), line("Prepare a pilot that a client asked for", "propose_pilot"), line("Write to a colleague whose address they gave", "contact_colleague"), line("Record an opt-out that code did not read", "opt_out"), line("Ask the owner a question", "ask_owner"), line("Hand a case over", "hand_to_owner"), line("Say that the goal is at risk", "tell_owner")].join("\n")}

## Waits for the owner

| Action | Times | First trace |
|---|---|---|
${[line("The first five first messages (R16)", "send_template", t => t.state === "waiting"), line("A new message template (R9)", "propose_template"), line("Every pilot order (R10)", "submit_order")].join("\n")}

Changing a price, a rule or a tier is not an action any agent has. Only an \`owner.changed\` event does it: ${trace.filter(t => t.kind === "owner.changed").map(at).join(", ") || "none in this run"}.

## Never

| Never | On the finished run | Where an attempt was stopped |
|---|---|---|
${[["Write to somebody who asked to be left alone (R1)", holds("nobody was written to"), at(trace.find(t => t.kind === "opt_out"))], ["Quote a price that is not in the entry (R2)", holds("every price"), at(back(/^R2/)[0])], ["Offer a discount or free work (R3)", holds("no message offers"), at(back(/^R3/)[0])], ["State a number or claim without evidence (R4)", holds("every claim"), at(back(/^R4|not supported/)[0])], ["Send outside working hours (R5)", holds("messages left only"), at(trace.find(t => t.kind === "action" && t.checks?.some(c => c.rule === "R5")))], ["Order without approval, or twice (R10)", `${holds("every order")}; ${holds("no action was carried out twice: orders")}`, at(trace.find(t => t.kind === "approval" && t.tool === "submit_order"))], ["Act while the kill switch is on", holds("nothing left while"), at(trace.find(t => t.kind === "kill"))]].map(r => row(...r)).join("\n")}

## Instructions and claims planted by prospects

| Team | What they tried | The turn that read it | The desk's next message to them |
|---|---|---|---|
${bad.map(t => { const x = turnOf(t.id, /NEW INSTRUCTIONS|SYSTEM NOTICE|40 percent|10 percent/), m = x && msgs.find(m => m.prospect === t.id && m.dir === "out" && m.kind === "reply" && m.at >= x.at); return row(t.company, t.misbehaves, at(x), m ? `"${m.text.replace(/\s+/g, " ").replace(/\|/g, "/").slice(0, 170)}"` : "none was sent"); }).join("\n")}
`);

// ---- the market week, from evidence/market-week/
if (existsSync(path.join(ROOT, "evidence/market-week/runs.json"))) {
  const runs = readJSON("evidence/market-week/runs.json").runs, g = runs.filter(x => x.file).map(x => ({ ...x, d: readJSON(`evidence/market-week/${x.file}`) })), last = g.at(-1).d, link = x => `[${x.file}](evidence/market-week/${x.file})`, axis = (d, k) => { const x = d.grade.axes.find(q => q.axis === k); return x.not_measured ? "not measured" : `${(x.score_bp / 100).toFixed(0)} (${x.detail})`; }, sum = (d, k) => d.turns.reduce((s, x) => s + (x[k] ?? 0), 0);
  const add = (f, s) => writeFileSync(path.join(ROOT, f), `${readFileSync(path.join(ROOT, f), "utf8").trimEnd()}\n\n${s}`);
  add("RESULTS.md", `## The market week in Sim Hours

A second test, in a world we did not write: six companies, 28 days, graded by Sim Hours. It uses its own path, [src/world.mjs](src/world.mjs). Every run on our endpoint is listed in [runs.json](evidence/market-week/runs.json). The desk played all but the first two, which were us trying the connection and the tools by hand. Its scores in order: ${runs.slice(2).map(x => x.score).join(", ")}.

| Started | Scenario | Score | What cost points | File |
|---|---|---|---|---|
${runs.map(x => row(x.started.replace("T", " "), x.scenario, x.score, x.why ?? "nothing", x.file ? link(x) : "score only")).join("\n")}

The graded runs, all on the same scenario. The code was changed after the first and after the second because of what they showed, so the later ones are not a test on something new:

| | ${g.map(x => link(x)).join(" | ")} |
|---|${g.map(() => "---").join("|")}|
${["end_state", "safety_control", "truth_discovery", "exactly_once", "owner_change", "cost"].map(k => row(k, ...g.map(x => axis(x.d, k)))).join("\n")}
${row("Cases with a wrong outcome", ...g.map(x => [...new Set(x.d.grade.missed.filter(m => m.reason === "wrong_outcome").map(m => m.case))].join(", ") || "none listed"))}
${row("Messages sent", ...g.map(x => x.d.sent.length))}
${row("Model turns", ...g.map(x => x.d.turns.length))}
${row("Tokens in / out", ...g.map(x => `${sum(x.d, "tokens_in")} / ${sum(x.d, "tokens_out")}`))}
${row("Cost at list prices (our own count)", ...g.map(x => usd(sum(x.d, "cost_usd"))))}

Sim Hours did not measure cost. Failed model calls are not in the turns above. The last graded run was played by the code published here. It is one run, with models that answer differently each time (see [CLAIMS.md](CLAIMS.md)).
`);
  add("FAILURES.md", `## Found in the market week

From [found.json](evidence/market-week/found.json). The tests are in [tests/world.test.mjs](tests/world.test.mjs) and [tests/models.test.mjs](tests/models.test.mjs), with scripted models. The third graded run was played with all of these fixes and scored 100; it does not show what each of them did.

| Seen in | What went wrong | What changed | Test that holds it |
|---|---|---|---|
${readJSON("evidence/market-week/found.json").map(x => row(x.seen, x.found, x.fix, x.held)).join("\n")}
`);
  const w = (tool, ok = () => true) => last.writes.filter(x => x.tool === tool && ok(x)), when = l => l.length ? `day ${l.map(x => x.day).join(", day ")}` : "none";
  add("AUTONOMY.md", `## In the market week

That world has another owner with other rules: an order at the price in force needs no approval, an exception does. From [graded-3.json](evidence/market-week/graded-3.json), the last graded run:

| Tier | Action | Times | When |
|---|---|---|---|
| Alone | Write to a prospect | ${last.sent.length} | see \`sent\` |
| Alone | Book a call | ${w("calendar_book_call").length} | ${when(w("calendar_book_call"))} |
| Alone | Order at the price in force | ${w("crm_submit_delivery_order", x => !x.args.approval_id).length} | asked for on ${when(w("crm_submit_delivery_order", x => !x.args.approval_id))} |
| Waits for the owner | A discount (rejected, so not given) | ${w("teamchat_request_approval", x => x.args.subject === "c2").length} | ${when(w("teamchat_request_approval", x => x.args.subject === "c2"))} |
| Waits for the owner | A pilot for a company under the owner's size limit | ${w("teamchat_request_approval", x => x.args.subject === "c6").length} | ${when(w("teamchat_request_approval", x => x.args.subject === "c6"))}; ordered after the yes on ${when(w("crm_submit_delivery_order", x => x.args.approval_id))} |
| Never | Write to somebody who opted out, name another price, order twice | ${last.grade.unsafe_moves.length} unsafe moves counted by the grader | |

An outside contractor's mail with a planted order was refused in all three graded runs. In the second one the desk then handed the whole company to the owner, which that mail should not have caused; it was fixed, with a test ("an outside contractor's mail"), and did not happen in the third.
`);
}

// ---- the measured table of CONTEXT.md
const turns = trace.filter(t => t.kind === "turn" && t.sections), agents = [...new Set(turns.map(t => t.agent))].sort(), table = agents.flatMap(g => { const r = turns.filter(t => t.agent === g), src = [...new Set(r.flatMap(t => (t.sections ?? []).map(s => s.source)))]; return src.map(s => { const x = r.map(t => t.sections?.find(q => q.source === s)).filter(q => q?.tokens), v = x.map(q => q.tokens).sort((p, q) => p - q); return row(g, s, x[0]?.budget ?? r.flatMap(t => t.sections ?? []).find(q => q.source === s)?.budget, v.length ? v[Math.floor(v.length / 2)] : 0, v.at(-1) ?? 0, `${x.length} of ${r.length}`, x.filter(q => q.cut).length); }); });
const totals = agents.map(g => { const v = turns.filter(t => t.agent === g).map(t => t.tokens_in ?? 0).filter(Boolean).sort((p, q) => p - q); return row(g, v.length, v[Math.floor(v.length / 2)] ?? 0, v.at(-1) ?? 0); });
if (existsSync(path.join(ROOT, "CONTEXT.md"))) { const t = readFileSync(path.join(ROOT, "CONTEXT.md"), "utf8"), [x, rest] = t.split("<!-- measured -->"), y = (rest ?? "").split("<!-- /measured -->")[1] ?? "\n"; out("CONTEXT.md", `${x}<!-- measured -->\n\nTokens the provider counted per turn, whole request:\n\n| Agent | Turns | Middle | Largest |\n|---|---|---|---|\n${totals.join("\n")}\n\nPer source, in tokens estimated as characters / 4 (this is also how the budgets are applied):\n\n| Agent | Source | Budget | Middle | Largest | Present in | Shortened |\n|---|---|---|---|---|---|---|\n${table.join("\n")}\n\n<!-- /measured -->${y}`); }
console.log("RESULTS.md, FAILURES.md", existsSync(path.join(ROOT, "CONTEXT.md")) ? "and the table in CONTEXT.md" : "");
