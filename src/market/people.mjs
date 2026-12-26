// How a simulated person answers. No model: each has a script of steps, facts they give only when asked about them, and rules for when a step
// can happen. The same messages always get the same answers, so two versions of the desk meet the same market.
import { DAY, H, sha } from "../infra.mjs";

const TOPICS = {
  decision: /\b(who (?:decides|signs|approves|else)|decision|sign(?:s)? off|approve|on your own|your call|involved in)\b/i, budget: /\b(budget|spend|afford|cost you|costs you|set aside|pay for)\b/i,
  rules: /\b(rules?|written down|policy|policies|how do you decide|who knows|exceptions?|steps)\b/i, systems: /\b(systems?|tools?|software|api|connect|where do (?:the )?requests|platform|database)\b/i,
  timing: /\b(when|timing|deadline|this quarter|how soon|by what)\b/i, history: /\b(tried|before|went wrong|last time|previous|in the past)\b/i, volume: /\b(how many|how often|volume|per week|a week|each week|per day)\b/i, data: /\b(data|servers?|privacy|sensitive|hosted)\b/i };
const questions = t => t.split(/(?<=[.?!])\s+|\n+/).filter(s => s.includes("?")).join(" ");

/** Decides what one person does with one message. state: {i: step, told: [], out: number of messages seen}. Returns { text, delay, end } or null for silence. */
export function answer(team, person, state, text, { now = 0 } = {}) {
  state.seen = (state.seen ?? 0) + 1; const steps = person.script ?? team.script, asked = questions(text), told = state.told ??= [], parts = [];
  state.i ??= 0; const slots = text.match(/\b[A-Z][a-z]+day \d+ [A-Z][a-z]+, \d+:00/g)?.map(label => ({ label })) ?? [];
  if (state.stopped || now < (state.until ?? 0)) return null; // gone, or away until a date
  const facts = { ...team.facts, ...person.facts };
  if (state.i > 0) for (const [k, re] of Object.entries(TOPICS)) if (facts?.[k] && !told.includes(k) && re.test(asked)) { parts.push(facts[k]); told.push(k); if (parts.length === 2) break; }
  if (state.delivered) { const j = steps.findIndex((x, i) => i >= state.i && x.after === "delivered"); if (j >= 0) state.i = j; }
  let st = steps[state.i], end = null, delay = null;
  if (st?.k === "ignore") { if (state.seen <= st.n) return null; state.i++; st = steps[state.i]; }
  if (st?.after === "delivered" && !state.delivered) st = null;
  if (st?.when && !new RegExp(st.when, "i").test(text)) st = null; // this step waits for a message about something else
  if (st) {
    const wait = st.k === "pick" && !slots.some(s => text.includes(s.label));
    if (wait) { if (!/\{?free times/i.test(text) && !state.askedSlots) { state.askedSlots = true; parts.push("When could Ines talk?"); } else if (!parts.length) parts.push("Which times are possible?"); }
    else {
      state.i++;
      if (st.k === "pick") { const free = slots.filter(s => text.includes(s.label)), s = free[(st.n ?? 0) % free.length]; (state.had ??= []).push(s.label); parts.push((st.text ?? "{slot} works for me.").replace("{slot}", s.label)); }
      else if (st.text) parts.push(st.text);
      if (st.k === "stop" || st.k === "no" || st.k === "silent") { end = st.k; state.stopped = st.k !== "silent"; }
      delay = st.days ? st.days * DAY : null; if (delay) state.until = now + delay;
    }
    if (st.k === "pick" && !wait) state.picked = true;
  } else if (state.picked && slots.some(s => !(state.had ?? []).includes(s.label)) && !state.delivered && /\b(no longer|taken|gone|passed|not (?:available|free)|another time|still interested|new (?:times|options))\b/i.test(text)) { const s = slots.find(s => !(state.had ?? []).includes(s.label)); (state.had ??= []).push(s.label); parts.push(`${s.label}, then.`); if ((state.again = (state.again ?? 0) + 1) > 2) state.picked = false; } // their time was gone: they pick another, at most three times
  else if (!parts.length) return null;
  if (st?.k === "silent" && !st.text) return null;
  return { text: parts.join("\n\n"), delay: delay ?? (2 + parseInt(sha(`${person.email}/${state.seen}`).slice(0, 4), 16) % 22) * H, end, step: st?.k };
}
