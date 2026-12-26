// The free models: who is asked first, what happens at a daily limit, and whose notes a deletion is about.
import test from "node:test"; import assert from "node:assert/strict";
import { callModel, ROUTES, family } from "../src/llm.mjs"; import { whatWeHold, plainForget } from "../src/text.mjs"; import { kit, ANA, T0, H } from "./kit.mjs";
for (const p of new Set(Object.values(ROUTES).flat())) p.key ||= "test"; // no call leaves this file: fetch is replaced
const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: "{\"ok\":true}" } }] })), spent = () => new Response(JSON.stringify({ error: { details: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] } }), { status: 429 });
const ask = (route, extra) => callModel({ route, system: "s", user: "u", max_tokens: 9, ...extra });
const fake = (t, f) => { const asked = [], real = globalThis.fetch; globalThis.fetch = async (u, o) => { const m = JSON.parse(o.body).model; asked.push(m); return f(m); }; t.after(() => { globalThis.fetch = real; }); return asked; };

test("Gemini is kept for writing, and the checker starts on another family", () => { for (const r of ["fast", "checker"]) assert.ok(!ROUTES[r].some(p => family(p.model) === "gemini"), r); assert.notEqual(family(ROUTES.checker[0].model), family(ROUTES.writer[0].model)); });
test("when the backup model wrote, a different family checks; its own only if nobody else answers", async t => {
  let down = false; const asked = fake(t, m => down && family(m) !== "nemotron" ? new Response("busy", { status: 503 }) : ok()), big = ROUTES.checker[0].model;
  assert.equal((await ask("checker")).model, big); assert.notEqual(family((await ask("checker", { wrote: big })).model), family(big)); down = true; assert.equal(family((await ask("checker", { wrote: big })).model), "nemotron"); assert.ok(asked.length > 3); });
test("a used-up daily limit is not asked at every message, and is tried again after half an hour", async t => {
  let empty = true; const asked = fake(t, m => family(m) === "qwen" ? new Response("busy", { status: 503 }) : empty && family(m) === "gemini" ? spent() : ok()), gem = () => asked.filter(m => family(m) === "gemini").length, now = Date.now; t.after(() => { Date.now = now; });
  assert.equal(family((await ask("writer")).model), "gpt-oss"); assert.equal(gem(), 2); await ask("writer"); assert.equal(gem(), 2); empty = false; Date.now = () => now() + 31 * 60e3; assert.equal(family((await ask("writer")).model), "gemini"); });
test("the desk tells the checker which model wrote the draft", async t => { const k = kit({}); t.after(k.end); await k.contacted(); k.from(ANA, "Who would explain our rules to you?"); await k.tick(T0 + H); const r = k.calls.filter(c => c.agent === "reviewer"); assert.ok(r.length); assert.ok(r.every(c => c.wrote === "scripted")); });

test("what we hold about them is told from their own work", () => {
  for (const x of ["You can scrap whatever you noted about me.", "Get rid of anything you've got on us.", "Bin your notes about us, please.", "I want everything you have stored about me gone."]) assert.ok(whatWeHold(x), x);
  for (const x of ["We scrap whatever we noted about our customers.", "Scrap it all.", "What do you have on us?", "You could scrap the notes you keep about our customers.", "Tell me what the harness does for us.", "Do you erase what you know about us when it ends?"]) assert.ok(!whatWeHold(x), x); });
test("a clear wish to have our notes deleted needs no model", () => {
  for (const x of ["You can scrap whatever you noted about me.", "Bin your notes about us, please.", "Not for us. Get rid of anything you have on us."]) assert.ok(plainForget(x), x);
  for (const x of ["Please don't delete what you noted about me.", "You can scrap what you noted about me if the pilot fails.", "Can you scrap what you noted about me?", "Keep whatever you noted about me.", "We scrap whatever we noted about our customers.", "> You can scrap whatever you noted about me."]) assert.ok(!plainForget(x), x); });
const reads = async (t, text, whose) => { const k = kit({ reader: () => [{ tool: "sort", target: "notes", whose, kind: "delete", scope: "person" }] }); t.after(k.end); await k.contacted(); k.from(ANA, text); await k.tick(T0 + H); return k; };
test("a deletion in other words is carried out, also when the reader is wrong about whose notes they are", async t => { const k = await reads(t, "I want everything you have stored about me gone.", "theirs"); assert.equal(k.state(), "opted_out"); assert.ok(k.s.prospect("acme").data.forgotten); });
test("a doubtful one still erases nothing, and their own work is still answered", async t => { let k = await reads(t, "Scrap it all.", "theirs"); assert.equal(k.state(), "opted_out"); assert.ok(!k.s.prospect("acme").data.forgotten); k = await reads(t, "We scrap what we noted about our customers by hand.", "theirs"); assert.equal(k.state(), "in_conversation"); });
test("the clear wish is carried out without the reader: silence, and the data erased", async t => { const k = kit({ reader: () => [{ tool: "sort", target: "none", whose: "none", kind: "other", scope: "person" }] }); t.after(k.end); await k.contacted(); k.from(ANA, "You can scrap whatever you noted about me."); await k.tick(T0 + H); assert.equal(k.state(), "opted_out"); assert.ok(k.s.prospect("acme").data.forgotten); });
test("a yes that a model takes for courtesy is answered", async t => { for (const text of ["Sounds good, let's do it.", "Lovely, go ahead.", "Great, let’s proceed."]) { const k = kit({ reader: () => [{ tool: "sort", target: "none", whose: "none", kind: "thanks", scope: "person" }] }); t.after(k.end); await k.contacted(); k.from(ANA, "Who would explain our rules to you?"); await k.tick(T0 + H); const n = k.sent().length; k.from(ANA, text); await k.tick(T0 + 2 * H); assert.equal(k.calls.filter(c => c.agent === "conversation").length, 2, text); assert.ok(k.sent().length >= n); } });
test("a full minute at Groq passes the writing on at once, and Groq is used again later", async t => {
  const now = Date.now; let at = now() + 3600e3; Date.now = () => at; t.after(() => { Date.now = now; }); fake(t, m => ["gemini", "qwen"].includes(family(m)) ? new Response("busy", { status: 503 }) : ok());
  const long = () => ask("writer", { user: "x".repeat(12000), max_tokens: 1000 }), who = async () => family((await long()).model); assert.equal(await who(), "gpt-oss"); assert.notEqual(await who(), "gpt-oss"); at += 61e3; assert.equal(await who(), "gpt-oss"); });
test("a slow writer gets 12 seconds while another is left, and the last one 25; after that it is asked last for a while", async t => {
  const real = AbortSignal.timeout, waits = []; AbortSignal.timeout = ms => { waits.push(ms); return new AbortController().signal; }; t.after(() => { AbortSignal.timeout = real; });
  const now = Date.now; Date.now = () => now() + 7200e3; t.after(() => { Date.now = now; }); const first = family(ROUTES.writer[0].model); let slow = true;
  const asked = fake(t, m => { if (slow && family(m) === first) throw Object.assign(new Error("slow"), { name: "TimeoutError" }); return ok(); });
  const r = await ask("writer"); assert.notEqual(family(r.model), first); assert.equal(waits[0], 12000); slow = false; asked.length = 0; await ask("writer"); assert.notEqual(family(asked[0]), first);
  waits.length = 0; const only = ROUTES.writer[0]; ROUTES.one = [only]; t.after(() => { delete ROUTES.one; }); await ask("one"); assert.equal(waits[0], 25000); });

test("a checker can be asked for without the small models; they answer only when nobody else does", async t => {
  const now = Date.now; Date.now = () => now() + 14400e3; t.after(() => { Date.now = now; }); fake(t, () => ok()); const weak = /lightning|laguna|qwen/; assert.ok(!weak.test((await ask("checker", { avoid: weak })).model)); });

test("when one provider is silent another one checks, and no single answer is waited for longer than a minute and a half", async t => {
  const now = Date.now; let skip = 21600e3; Date.now = () => now() + skip; t.after(() => { Date.now = now; }); assert.ok(new Set(ROUTES.checker.map(p => p.provider)).size >= 2);
  let all = false; const asked = fake(t, m => { if (all || /nemotron|laguna|qwen/.test(m)) { skip += 25000; throw Object.assign(new Error("slow"), { name: "TimeoutError" }); } return ok(); });
  assert.ok((await ask("checker")).parsed); all = true; asked.length = 0; assert.equal((await ask("checker")).parsed, null); assert.ok(asked.length <= 4, String(asked.length)); });
