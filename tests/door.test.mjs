// The one door: opt-outs, prices, claims, discounts, hours, limits, approvals.
import { test } from "node:test"; import assert from "node:assert/strict";
import { hookFor, kit, ANA, BEN, T0, DAY, H } from "./kit.mjs";
import { textProblems, saysStop, render } from "../src/text.mjs"; import { Registry } from "../src/registry.mjs";
const reg = new Registry(), rules = reg.rules, bad = (t, known = "") => textProblems(t, { rules, known }).map(p => p.rule);

test("free text: typed prices, percentages, unknown numbers, guarantees, clients and offers are refused", () => {
  assert.ok(bad("It costs 300 USD.").includes("R2")); assert.ok(bad("You get 40% off.").includes("R3")); assert.ok(bad("It handles 5000 requests.").includes("R4"));
  assert.ok(bad("We guarantee it works.").includes("R11")); assert.deepEqual(bad("I cannot guarantee that."), []); assert.ok(bad("Our clients love it.").includes("R11")); assert.ok(bad("I can do a special price for you.").includes("R3"));
  assert.ok(bad("It will be live by February.").includes("R11")); assert.ok(bad("Great!").includes("voice"));
});
test("free text: refusing a discount and repeating their own number are fine", () => { assert.deepEqual(bad("I cannot offer a discount. You wrote that 90 requests come in each week.", "90 address changes"), []); });
test("opt-outs in plain words are read by code, ordinary mail and quoted text are not", () => {
  for (const t of ["Please leave us alone.", "Unsubscribe", "do not contact me again", "Kindly take us off whatever list this is.", "No more messages please", "Stop writing to me", "Do not write again."]) assert.ok(saysStop(t), t);
  for (const t of ["We stop orders at noon.", "How do I contact you?", "Leave it with me.", "> unsubscribe\nYes, tell me more."]) assert.ok(!saysStop(t), t);
});
test("a slot is filled from the registry; an unknown slot is reported; no doubled full stop", () => {
  const r = render("{{price:pilot}}. {{claim:nope}}", { product: reg.products["delivery-harness"], owner: reg.owner }); assert.match(r.text, /450 USD/); assert.doesNotMatch(r.text, /\.\./); assert.deepEqual(r.missing, ["{{claim:nope}}"]);
});
test("the first five first messages wait for the owner", async t => { const k = kit(); t.after(k.end); k.emit("prospect.found", { prospect: "acme", company: "Acme", size: "20 people", builds: "a shop", page: "We answer 90 address changes a week by hand.", people: [ANA] }); await k.tick(); k.emit("day.start"); await k.tick(); assert.equal(k.sent().length, 0); await k.approve("send_template"); assert.equal(k.sent().length, 1); assert.equal(k.state(), "contacted"); });
test("a company-wide opt-out stops every later message to anyone there, and cancels what was waiting", async t => {
  const k = kit(); t.after(k.end); await k.contacted(); const before = k.sent().length; k.from(ANA, "Please leave us alone. No more messages to anyone here."); await k.tick(T0 + DAY); assert.equal(k.state(), "opted_out");
  k.from(BEN, "What does it cost?"); await k.tick(T0 + DAY + H); await k.until(T0 + 27 * DAY); assert.equal(k.sent().length, before);
});
test("an opt-out counts even while the kill switch is on, and nothing leaves until it is off", async t => {
  const k = kit(); t.after(k.end); await k.contacted(); const n = k.sent().length; k.desk.kill(k.svc.now); k.from(ANA, "Unsubscribe"); await k.tick(T0 + H); assert.equal(k.state(), "opted_out"); k.desk.resume(k.svc.now); await k.tick(T0 + 2 * H); assert.equal(k.sent().length, n);
});
test("the kill switch stops a send between proposal and sending", async t => { const k = kit(); t.after(k.end); await k.contacted(); const n = k.sent().length; k.svc.outages = [{ from: 0, to: T0 + 2 * H, services: ["mail"] }]; k.from(ANA, "What does it cost?"); await k.tick(T0 + H); k.desk.kill(k.svc.now); k.svc.outages = []; await k.tick(T0 + 5 * H); assert.equal(k.sent().length, n); k.desk.resume(k.svc.now); await k.tick(T0 + 6 * H); assert.equal(k.sent().length, n + 1); });
test("nothing is sent at night or at the weekend; it waits for the morning", async t => { const k = kit(); t.after(k.end); await k.contacted(); const n = k.sent().length; k.from(ANA, "What does it cost?"); await k.tick(Date.parse("2027-01-08T20:00Z")); assert.equal(k.sent().length, n); await k.until(Date.parse("2027-01-11T09:00Z")); const m = k.sent().at(-1); assert.equal(k.sent().length, n + 1); assert.equal(new Date(m.at).toISOString().slice(0, 13), "2027-01-11T08"); });
test("two follow-ups at most, then the team is closed as no reply", async t => { const k = kit({ outreach: (d, ev) => [{ tool: "send_template", template_id: ev.type === "followup.due" ? "followup" : "first-harness", hook: hookFor(ev) }] }); t.after(k.end); await k.contacted(); await k.until(T0 + 27 * DAY); await k.approve("send_template"); await k.until(T0 + 60 * DAY); assert.equal(k.sent().length, 3); assert.equal(k.state(), "no_reply"); });
test("an agent that keeps breaking a rule is stopped after three turns and the owner is asked", async t => { const k = kit({ conversation: () => [{ tool: "reply", intent: "objection", text: "You get 40% off." }] }); t.after(k.end); await k.contacted(); const n = k.sent().length; k.from(ANA, "Give me 40% off"); await k.tick(T0 + H); assert.equal(k.sent().length, n + 1); assert.match(k.sent().at(-1).text, /passed your message to Ines/); assert.doesNotMatch(k.sent().at(-1).text, /40/); assert.equal(k.state(), "needs_owner"); assert.equal(k.calls.filter(c => c.agent === "conversation").length, 3); });
test("no agent record can loosen a rule: an order waits even if the agent's own tier says act", async t => {
  const k = kit({ conversation: () => [{ tool: "propose_pilot", product_id: "delivery-harness", work: "address changes" }, { tool: "reply", intent: "wants_pilot", text: "Ines has to approve the order first." }] }); t.after(k.end); await k.contacted(); k.desk.reg.agents.pilot.tools.submit_order = "act";
  k.from(ANA, "Please start the pilot."); await k.tick(T0 + H); assert.equal(k.orders().length, 0); assert.equal(k.state(), "pilot_approval"); await k.approve("submit_order"); assert.equal(k.orders().length, 1); assert.equal(k.state(), "pilot_ordered");
});
test("a tool that is not in the agent's record is refused", async t => { const k = kit({ research: () => [{ tool: "submit_order", request_text: "x" }] }); t.after(k.end); k.emit("prospect.found", { prospect: "acme", company: "Acme", size: "2", builds: "x", page: "p", people: [ANA] }); await k.tick(); assert.equal(k.orders().length, 0); });
