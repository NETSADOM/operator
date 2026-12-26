// When the desk stops answering, and whose no counts for whom.
import test from "node:test"; import assert from "node:assert/strict";
import { kit, ANA, BEN, T0, H, DAY } from "./kit.mjs"; import { onlyThanks, speaksForSelf } from "../src/text.mjs";
const asks = ["Which systems are involved?", "When does it matter to you?", "What went wrong last time?", "Who knows the rules best?", "How many people work on it?", "What would you change first?", "Where do the requests arrive?", "Which day is the busiest?"];
/** Answers by what the message says, as a model would; each reply has new words. */
const talk = more => { let n = 0; return (d, ev) => { const t = String(ev.body.text ?? ev.body.task ?? ""); return more?.(t, ev) ?? (/not interested/i.test(t) ? [{ tool: "close", outcome: "declined", why: "said no" }, { tool: "reply", intent: "declines", text: "Thank you for telling me." }]
  : /want to (buy|start)/i.test(t) ? [{ tool: "reply", intent: "wants_call", text: `Good to hear. ${asks[n++ % 8]}` }] : [{ tool: "reply", intent: "question", text: `Noted. ${asks[n++ % 8]}` }]); }; };
const start = async (t, more, o) => { const k = kit({ conversation: talk(more) }, o); t.after(k.end); await k.contacted(); let at = T0; k.hear = async (who, text) => { at += H; k.from(who, text); await k.tick(at); return k; }; k.to = who => k.sent().filter(m => m.to_ === who.email).length;
  k.asked = () => k.s.all("SELECT * FROM actions WHERE tool='hand_to_owner'"); k.ines = async (a, body) => { at += H; k.emit("approval.decided", { ref: a.key, decision: "approve", ...body }); await k.tick(at); at += H; await k.tick(at); }; k.at = () => at; k.skip = to => at = T0 + to; return k; };

test("what counts as only thanks", () => {
  for (const x of ["Thanks!", "Thank you so much for your help.", "You're welcome!", "You’re welcome, Ines. Have a great day!", "Hi Ines,\n\nThank you for the quick reply.\n\nBest regards,\nAna Ruiz", "My pleasure. Take care!", "Thanks 🙏", "Thanks and have a nice weekend.\n> What does it cost?"]) assert.ok(onlyThanks(x, { names: ["Ana Ruiz", "Ines Calder"] }), x);
  for (const x of ["No thanks.", "Thanks, but no.", "Thanks, yes please.", "Thanks. What does it cost?", "Thank you, Tuesday 14:00 works.", "Thanks, we will start then.", "Thank you. Stop writing to me.", "Thank you for the price, it is too high.", "Great, thanks.", "OK", "👍", "", "Hi Ines", "Clear, thanks. Then this is not for us."]) assert.ok(!onlyThanks(x, { names: ["Ana Ruiz", "Ines Calder"] }), x);
  for (const x of ["Great, thanks.", "OK, thank you!", "👍"]) assert.ok(onlyThanks(x, { open: false }), x); });
test("a wish for oneself is told from a wish for the company", () => {
  for (const x of ["Stop writing to me. We are happy with our tool.", "Please do not contact me again", "Leave me alone.", "Take me off your list."]) assert.ok(speaksForSelf(x), x);
  for (const x of ["Please leave us alone.", "Stop writing to me or anyone here.", "Do not contact me or my colleagues.", "Take us off your list.", "Stop writing to me and leave us alone."]) assert.ok(!speaksForSelf(x), x); });

test("two assistants that thank each other: no answer, no model call, and the conversation still closes", async t => {
  const k = await start(t); await k.hear(ANA, "We use a shared inbox."); const n = k.sent().length, calls = k.calls.length;
  for (let i = 0; i < 20; i++) await k.hear(ANA, i % 2 ? "You're welcome!" : "Thank you so much!");
  assert.equal(k.sent().length, n); assert.equal(k.calls.length, calls); assert.equal(k.s.get("SELECT count(*) n FROM messages WHERE kind='thanks'").n, 20); await k.until(T0 + 30 * DAY); assert.equal(k.state(), "no_reply"); });
test("without the protection the same thanks are answered each time", async t => {
  const k = await start(t, null, { version: "v1" }); await k.hear(ANA, "We use a shared inbox."); const n = k.sent().length; for (let i = 0; i < 4; i++) await k.hear(ANA, "Thank you so much!"); assert.equal(k.sent().length, n + 4); });
test("thanks do not open a closed conversation again", async t => { const k = await start(t); await k.hear(ANA, "Not interested."); assert.equal(k.state(), "declined"); await k.hear(ANA, "Thank you, have a nice day."); assert.equal(k.state(), "declined"); });
test("a question is still answered when a thank-you follows it before the desk has read it", async t => {
  const k = await start(t); await k.hear(ANA, "We use a shared inbox."); const n = k.sent().length; k.from(ANA, "What does it cost?"); k.svc.now += 60e3; k.from(ANA, "Thank you!"); await k.tick(k.at() + H); assert.equal(k.sent().length, n + 1); });
test("the first answer to a first message is always read, and so is thanks for a delivery", async t => {
  const k = await start(t); const n = k.sent().length; await k.hear(ANA, "Thank you!"); assert.equal(k.sent().length, n + 1); const p = k.s.prospect("acme"); p.state = "pilot_delivered"; k.s.saveProspect(p, k.at()); const c = k.calls.length; await k.hear(ANA, "Great, thanks."); assert.ok(k.calls.length > c); });
test("the agent may leave an empty message unanswered, never one with a question", async t => {
  const k = await start(t, x => /kind words|what now/i.test(x) ? [{ tool: "no_reply", why: "nothing to answer" }] : null); await k.hear(ANA, "We use a shared inbox."); const n = k.sent().length;
  await k.hear(ANA, "It is always such a joy to read your kind words."); assert.equal(k.sent().length, n); assert.equal(k.state(), "in_conversation"); assert.ok(k.s.get("SELECT 1 x FROM timers WHERE type='close.quiet' AND state='set'"));
  await k.hear(ANA, "And what now?"); assert.equal(k.state(), "needs_owner"); });

test("after five answers that brought nothing the owner is asked once, and nothing is sent until she answers", async t => {
  const k = await start(t); const n = k.to(ANA); for (let i = 0; i < 5; i++) await k.hear(ANA, `How lovely of you, dear friend, truly number ${"i".repeat(i + 1)}.`); assert.equal(k.to(ANA), n + 5); assert.equal(k.asked().length, 0);
  for (let i = 0; i < 4; i++) await k.hear(ANA, "How lovely of you, once more."); assert.equal(k.to(ANA), n + 5); assert.equal(k.asked().length, 1); assert.match(JSON.parse(k.asked()[0].args).why, /brought nothing new/); assert.equal(k.state(), "needs_owner");
  assert.equal(k.svc.all("SELECT * FROM notes WHERE subject LIKE '%wrote again%'").length, 1); // told once that day, not each time
  k.make(); await k.hear(ANA, "Lovely."); assert.equal(k.to(ANA), n + 5); // also after a restart
  await k.tick(T0 + DAY); k.skip(DAY); await k.ines(k.asked()[0], { text: "Ask her which product she means." }); assert.equal(k.to(ANA), n + 6); await k.hear(ANA, "The desk for address changes."); assert.equal(k.to(ANA), n + 7); });
test("a conversation that brings new facts is never cut off", async t => {
  let f = 0; const k = await start(t, x => /fact/.test(x) ? [{ tool: "reply", intent: "question", text: `Noted. ${asks[f]}`, remember: [{ topic: ["rules", "systems", "timing", "budget"][f % 4], text: `fact number ${f++}` }] }] : null); for (let i = 0; i < 8; i++) await k.hear(ANA, "Here is a fact."); assert.equal(k.asked().length, 0); assert.equal(k.state(), "in_conversation"); });

test("one says no, the other wants to buy: nobody is answered and the owner is asked who decides", async t => {
  for (const [first, second] of [[[BEN, "We want to start."], [ANA, "Not interested, thank you."]], [[ANA, "Not interested, thank you."], [BEN, "We want to start."]]]) {
    const k = await start(t); await k.hear(...first); const n = k.sent().length; await k.hear(...second); assert.equal(k.sent().length, n); assert.equal(k.state(), "needs_owner"); assert.equal(k.asked().length, 1);
    const { why } = JSON.parse(k.asked()[0].args); assert.match(why, /Ana Ruiz \(support lead\) says no: "Not interested/); assert.match(why, /Ben Hale \(CTO\) wants to go on: "We want to start/); assert.match(why, /Who decides/);
    await k.hear(BEN, "Hello, any news on this?"); assert.equal(k.sent().length, n); assert.equal(k.state(), "needs_owner");
    const a = k.to(ANA), b = k.to(BEN); await k.ines(k.asked()[0], { text: "Ben decides. Go on with him." }); assert.equal(k.to(BEN), b + 1); assert.equal(k.to(ANA), a); assert.equal(k.state(), "in_conversation");
    await k.hear(BEN, "We want to start, as I said."); assert.equal(k.asked().length, 1); assert.equal(k.to(BEN), b + 2); } }); // settled: she is not asked again
test("the owner can also end it", async t => { const k = await start(t); await k.hear(BEN, "We want to buy."); await k.hear(ANA, "Not interested."); const n = k.sent().length; await k.ines(k.asked()[0], { outcome: "declined" }); assert.equal(k.state(), "declined"); assert.equal(k.sent().length, n); });
test("while two disagree no approved order leaves", async t => {
  const k = await start(t); await k.hear(BEN, "We want to buy."); k.s.run("INSERT INTO actions(key,step,agent,tool,prospect,person,args,tier,state,at,not_before,approved_by) VALUES('o1','','pilot','submit_order','acme','ben',?,'approve','ready',?,?,'Ines Calder')", JSON.stringify({ product_id: "delivery-harness", price_id: "pilot", amount: 450, currency: "USD", request_text: "x", order_id: "ord-1" }), k.at(), k.at() + 2 * H);
  await k.hear(ANA, "Not interested."); await k.tick(k.at() + 5 * H); assert.equal(k.orders().length, 0); await k.ines(k.asked()[0], { outcome: "declined" }); assert.equal(k.s.get("SELECT state FROM actions WHERE key='o1'").state, "cancelled"); });
test("a no from one person does not end a colleague's open conversation, and nothing unasked goes to the one", async t => {
  const k = await start(t); await k.hear(BEN, "What does it do?"); await k.hear(ANA, "Not interested."); assert.equal(k.state(), "in_conversation"); assert.equal(k.asked().length, 0); const a = k.to(ANA), b = k.to(BEN); await k.hear(BEN, "And what does it cost?"); assert.equal(k.to(BEN), b + 1); await k.until(T0 + 40 * DAY); assert.equal(k.to(ANA), a); assert.equal(k.state(), "no_reply"); });
test("somebody who only passed us on keeps nothing open", async t => {
  const k = await start(t, x => /ask lena/i.test(x) ? [{ tool: "contact_colleague", name: "Lena Moritz", email: "lena@acme.example", why: "runs it" }] : null); await k.hear(ANA, "Ask Lena, lena@acme.example."); await k.approve("send_template"); await k.hear({ name: "Lena Moritz", email: "lena@acme.example" }, "Not interested."); assert.equal(k.state(), "declined"); assert.equal(k.asked().length, 0); });

test("one person's stop leaves the deal open for a colleague who is talking to us", async t => {
  const k = await start(t); await k.hear(BEN, "We want to buy."); const a = k.to(ANA), b = k.to(BEN); await k.hear(ANA, "Stop writing to me. We have enough mail."); assert.equal(k.state(), "in_conversation"); assert.equal(k.asked().length, 0);
  await k.hear(BEN, "What do you need from us?"); assert.equal(k.to(BEN), b + 1); await k.hear(ANA, "Hello?"); await k.until(T0 + 40 * DAY); assert.equal(k.to(ANA), a); });
test("a colleague who writes after one person's stop is answered; the person is not, and nobody else is approached", async t => {
  const k = await start(t); await k.hear(ANA, "Stop writing to me."); assert.equal(k.state(), "opted_out"); const a = k.to(ANA), n = k.sent().length; await k.until(k.at() + 10 * DAY); assert.equal(k.sent().length, n); assert.equal(k.state(), "opted_out");
  k.from(BEN, "Ana told me about you. We want to buy."); await k.tick(T0 + 14 * DAY); assert.equal(k.state(), "in_conversation"); assert.equal(k.to(BEN), 1); assert.equal(k.to(ANA), a); });
test("two mails that arrive together: a stop from one does not swallow the other's", async t => { for (const l of [[BEN, ANA], [ANA, BEN]]) { const k = await start(t); for (const x of l) k.from(x, x === ANA ? "Stop writing to me." : "We want to buy."); await k.tick(T0 + H); assert.equal(k.to(BEN), 1); assert.equal(k.to(ANA), 1); } });
test("a stop for the whole company holds for everybody, and the owner hears that a colleague had wanted it", async t => {
  const k = await start(t); await k.hear(BEN, "We want to buy."); const n = k.sent().length; await k.hear(ANA, "Please leave us alone. No more messages to anyone here."); assert.equal(k.state(), "opted_out"); await k.hear(BEN, "But we want to buy!"); assert.equal(k.sent().length, n); assert.equal(k.state(), "opted_out"); assert.equal(k.svc.all("SELECT * FROM notes WHERE subject LIKE '%left alone%'").length, 1); });
test("a wish for deletion leaves no name behind, also when a colleague was talking to us", async t => { const k = await start(t); await k.hear(BEN, "We want to buy."); await k.hear(ANA, "Delete everything you have about me."); assert.equal(k.state(), "opted_out"); assert.doesNotMatch(["memory", "messages", "events", "actions", "prospects", "trace", "steps", "timers", "promises"].map(x => JSON.stringify(k.s.all(`SELECT * FROM ${x}`))).join(""), /ana@acme|Ana Ruiz/); });
test("a stop by one person while a call is booked: the owner is asked whether it goes on with the colleague", async t => { const k = await start(t); await k.hear(BEN, "We want to buy."); const p = k.s.prospect("acme"); p.state = "call_booked"; k.s.saveProspect(p, k.at()); await k.hear(ANA, "Stop writing to me."); assert.equal(k.state(), "call_booked"); assert.match(JSON.parse(k.asked()[0].args).why, /Does it go on with Ben Hale/); });
