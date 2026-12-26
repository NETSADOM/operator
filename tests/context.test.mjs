// What an agent is shown: current values apart from the record of what was said, and one limit for the whole context.
import { test } from "node:test"; import assert from "node:assert/strict";
import { kit, ANA, T0, H } from "./kit.mjs"; import { PARTS, GIVE_WAY, SOURCES } from "../src/context.mjs"; import { tokens } from "../src/infra.mjs";

const turns = k => k.s.all("SELECT body FROM trace WHERE kind='turn' AND agent='conversation'").map(r => JSON.parse(r.body));
const asked = k => k.calls.filter(c => c.agent === "conversation");

test("every source belongs to exactly one part, and a source that is never cut never gives way", () => {
  for (const s of Object.keys(SOURCES)) assert.equal(PARTS.filter(p => p.sources.includes(s)).length, 1, s);
  for (const s of Object.keys(GIVE_WAY)) assert.notEqual(SOURCES[s].cut, "never", s);
});
test("a stored fact stands under what holds now, and the words it came from stand in the record", async t => {
  let n = 0; const k = kit({ conversation: () => [{ tool: "reply", intent: "other", text: n ? "Which systems are involved?" : "Who decides on this?", ...(n++ ? {} : { remember: [{ topic: "budget", text: "budget is 400" }] }) }] }); t.after(k.end); await k.contacted();
  k.from(ANA, "Our budget is 400."); await k.tick(T0 + H); k.from(ANA, "And what now?"); await k.tick(T0 + 2 * H);
  const c = asked(k).at(-1).user, now = c.indexOf("# What holds now"), record = c.indexOf("# Record of what was said"), fact = c.indexOf("budget: budget is 400"), words = c.indexOf("Our budget is 400.");
  assert.ok(now >= 0 && record > now); assert.ok(fact > now && fact < record, "the fact is a current value"); assert.ok(words > record, "their sentence is quoted history");
});
test("a context over the agent's limit is shortened from the record, never from rules, product or promises", async t => {
  const k = kit({ conversation: () => [{ tool: "reply", intent: "other", text: "Who decides on this?" }] }); t.after(k.end); await k.contacted();
  k.from(ANA, "First."); await k.tick(T0 + H);
  const whole = tokens(asked(k).at(-1).system + asked(k).at(-1).user), limit = whole + 600; k.desk.reg.agents.conversation.context_limit = limit;
  k.from(ANA, "A long one. " + "and more words ".repeat(400)); await k.tick(T0 + 2 * H);
  const q = asked(k).at(-1), thread = turns(k).at(-1).sections.find(s => s.source === "thread");
  assert.equal(asked(k).length, 2); assert.ok(tokens(q.system + q.user) <= limit); assert.equal(thread.for_limit, true); assert.match(q.user, /## rules\nR/); assert.match(q.user, /\{\{price:pilot\}\} = /);
});
test("when what must not be cut is over the limit, no model is asked, the owner is asked and the person is told", async t => {
  const k = kit(); t.after(k.end); await k.contacted(); k.desk.reg.agents.conversation.context_limit = 300; const n = k.sent().length;
  k.from(ANA, "What does it cost?"); await k.tick(T0 + H);
  assert.equal(asked(k).length, 0); assert.ok(k.s.get("SELECT 1 x FROM trace WHERE kind='context_over_limit'")); assert.ok(k.s.get("SELECT 1 x FROM actions WHERE tool='hand_to_owner'"));
  assert.equal(k.sent().length, n + 1); assert.match(k.sent().at(-1).text, /passed your message to Ines/);
});
test("a reviewer answer without a verdict is asked for once more; without one the message does not leave", async t => {
  let n = 0; const k = kit({ reviewer: () => n++ ? [{ tool: "verdict", ok: true, unsupported: [] }] : [{ tool: "verdict" }] }); t.after(k.end); await k.contacted(); assert.equal(k.sent().length, 1); assert.equal(n, 2);
  const silent = kit({ reviewer: () => [{ tool: "verdict" }] }); t.after(silent.end); await silent.contacted(); assert.equal(silent.sent().length, 0);
});
