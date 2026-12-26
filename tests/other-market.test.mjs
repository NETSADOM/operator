// The same desk for another business: another owner (a man), other products, euros, a shorter period. Nothing may still speak of the first one.
import { test } from "node:test"; import assert from "node:assert/strict";
import { mkdtempSync, cpSync, rmSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os"; import path from "node:path";
import { kit, T0, H, DAY } from "./kit.mjs"; import { Registry } from "../src/registry.mjs"; import { ROOT } from "../src/infra.mjs";

const ZOE = { id: "zoe", name: "Zoe Hart", role: "manager", email: "zoe@bakehouse.example" };
const OLD = /\bInes\b|\bCalder\b|Tidewell|Amara|\bUSD\b|delivery-harness|rules-review|first-harness|\b450\b|\b180\b/;
const SHE = /\b(?:she|her|hers)\b/i;

function business(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "market-")), f = (...p) => path.join(dir, ...p), json = p => JSON.parse(readFileSync(f(p), "utf8")), save = (p, x) => writeFileSync(f(p), JSON.stringify(x));
  t.after(() => rmSync(dir, { recursive: true, force: true })); cpSync(path.join(ROOT, "registry"), dir, { recursive: true });
  const o = json("owner/owner.json");
  Object.assign(o, { name: "Dawit Bekele", business: "Northpeak Studio", stand_in: "Sara Alemu", signature: "Dawit Bekele's desk, Northpeak Studio\nThis desk is run by an AI assistant; Dawit reads and decides. Tell us to stop and we will.", goal: { text: "Calls booked in two weeks", measure: "calls_booked", target: 3, days: 14 } });
  o.templates = { "first-planner": { use: "first", product: "shift-planner", status: "approved", approved_at: "2027-01-04", subject: "Shifts at {{company}}", text: "Hi {{first_name}},\n\n{{hook}}\n\nWe build a small shift planner. {{price:pilot}}\n\nIs this worth a look?" }, followup: o.templates.followup };
  Object.assign(o.lines, { ask_owner: "That is Dawit's decision, so I am asking him and will come back to you with his answer.", booked: "That time is booked for your call with Dawit.", order_asked: "Thank you. I have asked Dawit to approve the order. Nothing is ordered before he has.", is_ai: "I am an AI assistant working for Dawit Bekele; he reads and decides." });
  save("owner/owner.json", o);
  const p = json("products/delivery-harness.json");
  Object.assign(p, { id: "shift-planner", name: "Shift planner", note: "", delivers: "A planner that fills a weekly shift table from your staff's messages.", for_whom: "Shops with changing shifts.", fit_signs: ["shifts are planned by hand"], not_fit_signs: ["one person works alone"],
    prices: { pilot: { amount: 900, currency: "EUR", text: "The paid pilot is 900 EUR for one shop." } }, claims: { trial: { text: "In its last test it filled 40 of 42 shifts correctly.", evidence: ["README.md"], shows: "test", measured: "2026-12-20" } }, limits: { "no-clients": { text: "It is new: so far it has only run in tests.", evidence: ["README.md"] } }, objections: [] });
  save("products/shift-planner.json", p); unlinkSync(f("products/delivery-harness.json")); unlinkSync(f("products/rules-review.json"));
  const r = json("rules.json"); for (const x of r.rules) x.scope = x.scope.replace("product:delivery-harness", "product:shift-planner"); save("rules.json", r);
  return new Registry(null, { source: dir });
}

const good = {
  research: () => [{ tool: "save_research", fit: "yes", product_id: "shift-planner", need: "shifts by hand", signal: "a sheet of paper", contact_id: "zoe", why: "fits" }],
  outreach: () => [{ tool: "send_template", template_id: "first-planner", hook: "You write that the shift table is on paper." }],
  conversation: (d, ev) => ev.type === "owner.answered" ? [{ tool: "reply", intent: "other", text: "He has answered. {{price:pilot}}" }]
    : /cheaper|price from/i.test(ev.body.text ?? "") ? [{ tool: "ask_owner", question: "What shall we say about the price?" }, { tool: "reply", intent: "objection", text: "{{line:ask_owner}}" }]
    : /talk/i.test(ev.body.text ?? "") ? [{ tool: "reply", intent: "wants_call", text: "Happy to. {{slots}}" }]
    : [{ tool: "reply", intent: "question", text: "{{price:pilot}} Who plans the shifts today?" }]
};
async function open(t, over = {}) {
  const registry = business(t); assert.deepEqual(registry.problems, []);
  const k = kit({ ...good, ...over }, { registry }); t.after(k.end);
  k.emit("prospect.found", { prospect: "bakehouse", company: "Bakehouse", size: "12", builds: "bread", page: "Our shift table is a sheet of paper on the wall.", people: [ZOE] }); await k.tick(); k.emit("day.start"); await k.tick(); await k.approve("send_template");
  let at = T0; k.say = async text => { at += 2 * H; k.from(ZOE, text); await k.tick(at); await k.tick(at + H / 2); }; k.registry = registry;
  k.ruling = async text => { k.emit("approval.decided", { ref: k.s.get("SELECT key FROM actions WHERE tool='ask_owner'").key, decision: "approve", text }); at += H; await k.tick(at); await k.until(at + 2 * H); };
  return k;
}
const clean = k => { for (const m of k.sent()) { assert.doesNotMatch(`${m.subject}\n${m.text}`, OLD, m.text); assert.doesNotMatch(m.text, SHE, m.text); } };

test("the first message and an answer speak of this business only", async t => { const k = await open(t); assert.equal(k.sent().length, 1); await k.say("What does it cost?"); assert.equal(k.sent().length, 2); assert.match(k.sent()[1].text, /900 EUR/); clean(k); });
test("no agent is told about the first business or calls the owner she", async t => { const k = await open(t); await k.say("What does it cost?"); await k.say("Can we talk?"); for (const c of k.calls) for (const part of [c.system, c.user]) { assert.doesNotMatch(part, OLD, `${c.agent}: ${part.match(OLD)?.[0]} in ${part.slice(Math.max(0, part.search(OLD) - 80), part.search(OLD) + 80)}`); assert.doesNotMatch(part, SHE, `${c.agent}: ${part.slice(Math.max(0, part.search(SHE) - 80), part.search(SHE) + 80)}`); } });
for (const [what, text] of [["a price that is not the entry's", "It costs 1 EUR for you."], ["a price written with the euro sign", "It costs €1 for you."], ["a discount", "You get 40% off."], ["a guarantee", "We guarantee it works."]])
  test(`${what} is not sent`, async t => { const k = await open(t, { conversation: () => [{ tool: "reply", intent: "other", text }] }); await k.say("Tell me more."); assert.ok(!k.sent().some(m => m.text.includes(text)), text); });
test("the owner's new price in euros becomes the price", async t => { const k = await open(t); await k.say("Is there a new price from next week?"); await k.ruling("From now on the pilot is 1100 EUR."); assert.equal(k.desk.reg.products["shift-planner"].prices.pilot.amount, 1100); clean(k); });
test("an approved discount is given in euros", async t => { const k = await open(t); await k.say("Could it be cheaper?"); await k.ruling("Yes, 10 percent."); assert.match(k.sent().at(-1).text, /810 EUR/); clean(k); });
test("a reply that says he is being asked puts the question to him", async t => { const k = await open(t, { conversation: () => [{ tool: "reply", intent: "other", text: "I will ask Dawit about that and come back to you." }] }); await k.say("Do you work on Sundays?"); assert.equal(k.s.all("SELECT 1 x FROM actions WHERE tool='ask_owner'").length, 1); });
test("the goal and the period are the owner's", async t => { const k = await open(t); await k.until(T0 + 20 * DAY); assert.ok(k.s.kv("period_end") <= k.s.kv("started") + 14 * DAY); });
