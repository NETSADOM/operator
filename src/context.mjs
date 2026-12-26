// Context assembly: an agent sees only the sources its record lists, each inside its budget. Every shared fact is read from its one home:
// prices, claims and limits from the product entry, rules from rules.json, promises from the promises table, history from memory and messages.
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT, iso, tokens, readJSON } from "./infra.mjs";
import { render } from "./text.mjs";

const SKILLS = readJSON("skills/index.json");
/** Their text cannot hold a mark of ours: also not one that appears when another is taken out of it. */
const unmark = s => { let t = String(s), was; do { was = t; t = t.replace(/<\s*\/?\s*data\b[^<>]*>?/gi, ""); } while (t !== was); return t; };
export const data = s => `<data>\n${unmark(s)}\n</data>`;
/** Shortens a text to max characters. The marks around outside text are never cut, whole or in part: without one, their words would read as ours. */
export function trim(text, max, cut) {
  const parts = text.split(/(<\/?data>)/), tag = x => x === "<data>" || x === "</data>", size = parts.filter(x => !tag(x)).reduce((a, x) => a + x.length, 0), room = Math.max(0, max - 26 - parts.filter(tag).join("").length); if (text.length <= max) return text;
  const first = cut === "head" ? 0 : cut === "middle" ? Math.ceil(room / 2) : room, last = size - (cut === "head" ? room : cut === "middle" ? Math.floor(room / 2) : 0), note = { head: "[older text left out]\n", middle: "\n[middle left out]\n", tail: "\n[rest left out]" }[cut];
  let at = 0, noted = false, out = ""; const say = () => { if (!noted) { noted = true; out += note; } };
  for (const x of parts) { if (tag(x)) { out += x; continue; } const a = at, b = at += x.length; if (!x) continue; if (a < first) out += x.slice(0, first - a); if (b > first && a < last) say(); if (b > last) out += x.slice(Math.max(0, last - a, first - a)); }
  return out;
}
const date = t => iso(t).slice(0, 10);

/** Each source returns text, or null when it has nothing. cut: "tail" drops the end, "head" the oldest lines, "middle" keeps the start and the end, "never" keeps all. */
export const SOURCES = {
  goal: { cut: "tail", get: ({ d, now }) => { const g = d.reg.owner.goal, start = d.s.kv("started") ?? now, booked = d.goalCount(); return `Goal: ${g.text}. Target ${g.target}, booked so far ${booked}, day ${Math.floor((now - start) / 864e5) + 1} of ${g.days}.`; } },
  board: { cut: "tail", get: ({ d }) => d.s.all("SELECT state, count(*) n FROM prospects GROUP BY state ORDER BY n DESC").map(r => `${r.state}: ${r.n}`).join("\n") || "no prospects yet" },
  candidates: { cut: "tail", get: ({ d }) => d.s.all("SELECT id FROM prospects WHERE state='researched' ORDER BY updated").map(r => d.s.prospect(r.id)).map(p => `${p.id}: ${p.company}, ${p.data.size}; ${p.product}; need: ${p.data.need}`).join("\n") || "none" },
  rules: { cut: "never", get: ({ d, agent, prospect }) => d.reg.rulesFor({ agent: agent.id === "solo" ? "outreach" : agent.id, product: prospect?.product }).map(r => `${r.id}: ${r.text}`).join("\n") },
  products_fit: { cut: "tail", get: ({ d }) => d.reg.live().map(p => `${p.id} (${p.name}). ${p.delivers} For: ${p.for_whom}\n  fit: ${p.fit_signs.join("; ")}\n  not fit: ${p.not_fit_signs.join("; ")}`).join("\n") },
  product: { cut: "never", get: ({ d, prospect }) => {
    const p = d.offer(prospect); if (!p) return null; const fill = t => render(t, { product: p, owner: d.reg.owner }).text;
    return [`${p.id}: ${p.name}. ${p.delivers}`, `For: ${p.for_whom}`, `Not for: ${p.not_fit_signs.join("; ")}`, "Slots you may use, with the text they become:",
      ...Object.entries(p.prices).map(([k, x]) => `{{price:${k}}} = ${x.text}`), ...Object.entries(p.claims).map(([k, x]) => `{{claim:${k}}} = ${x.text}`), ...Object.entries(p.limits).map(([k, x]) => `{{limit:${k}}} = ${x.text}`),
      ...Object.entries(d.reg.owner.lines).filter(([k]) => k !== "opted_out" && !(k === "no_discount" && d.discountFor(prospect))).map(([k, x]) => `{{line:${k}}} = ${x}`), "Common questions:", ...p.objections.map(o => `- ${o.when} -> ${o.answer}`),
      ...d.reg.live().filter(x => x.id !== p.id).map(x => `Also sold here: ${x.id}, ${x.delivers} If it fits them better, tell the owner with hand_to_owner; do not quote it.`)].join("\n").replace(/\{\{line:ask_owner\}\} = .*/, m => m) || fill(""); } },
  templates: { cut: "tail", get: ({ d, prospect }) => Object.entries(d.reg.owner.templates).filter(([, t]) => t.status === "approved" && (!t.product || !prospect || t.product === prospect.product)).map(([id, t]) => `${id} (use: ${t.use}${t.product ? `, product: ${t.product}` : ""})\n${t.text}`).join("\n---\n") },
  prospect_card: { cut: "tail", get: ({ prospect: p, person }) => p && [`${p.company}: ${p.data.size}; ${p.data.builds}`, p.data.need && `Need as their page shows it: ${p.data.need}`, p.data.signal && `Their words: ${data(p.data.signal)}`, person && `Writing to: ${person.name}, ${person.role}`, p.data.people?.length > 1 && `Others there: ${p.data.people.filter(x => x.id !== person?.id).map(x => `${x.name}, ${x.role}`).join("; ")}`, ({ call_booked: "A call with Ines is booked. Answer what they ask; no selling.", pilot_approval: "Their pilot order waits for Ines's approval. Answer what they ask; they are told by a separate message when it is approved.", pilot_ordered: "Ines has approved their pilot and it is under way. Answer what they ask; ask no sales questions.", pilot_delivered: "Their pilot is delivered and waits for their yes or no. If they accept it, close with outcome accepted.", completed: "They accepted the pilot. A short thank-you is enough." })[p.state] ?? `State: ${p.state}`, p.data.offered?.length && !p.data.call && "Call times have been offered.", p.data.call && `Call booked: ${p.data.call.label}`].filter(Boolean).join("\n") },
  page: { cut: "tail", get: ({ prospect: p }) => p && `${p.company} (${p.data.size}). People listed: ${p.data.people.map(x => `${x.id} = ${x.name}, ${x.role}`).join("; ")}\nPage:\n${data(p.data.page)}` },
  still_unknown: { cut: "tail", get: ({ d, prospect: p, person }) => { if (!p || !d.flags.asks_unknowns) return null; const u = d.unknown(p), others = p.data.people.filter(x => x.id !== person?.id && !d.s.get("SELECT 1 x FROM messages WHERE prospect=? AND person=?", p.id, x.id) && !d.leftAlone(p, x)).map(x => `${x.name}, ${x.role}`), q = d.s.all("SELECT key, args FROM actions WHERE prospect=? AND tool='ask_owner'", p.id).filter(a => !d.s.get("SELECT 1 x FROM events WHERE type='approval.decided' AND json_extract(body,'$.ref')=?", a.key)).map(a => JSON.parse(a.args).question).filter(Boolean);
    return [u.length && `Nobody has told us: ${u.join("; ")}`, others.length && `We have not heard from: ${others.join("; ")}`, q.length && `Ines has been asked and has not answered: ${q.map(x => String(x).slice(0, 160)).join("; ")}`].filter(Boolean).join("\n") || null; } },
  owner_rulings: { cut: "never", get: ({ d }) => d.reg.rules.filter(r => r.check.kind === "ruling").map(r => `${r.id} (${r.since}): ${r.text}`).join("\n") || null },
  mail: { cut: "middle", get: ({ event }) => data(event.body.mail) }, our_last: { cut: "tail", get: ({ event }) => event.body.ours },
  open_promises: { cut: "never", get: ({ d, prospect }) => { if (!prospect || !d.flags.promises_in_context) return null; const r = d.s.all("SELECT * FROM promises WHERE prospect=? AND state='open' ORDER BY due", prospect.id); return r.length ? r.map(x => `${x.id}: ${x.what} (due ${date(x.due)})`).join("\n") : "none"; } },
  person_memory: { cut: "head", get: ({ d, prospect }) => prospect && d.s.recall("prospect", prospect.id).filter(m => m.kind === "fact").map(m => `${m.topic}: ${m.text} (${m.source}, ${date(m.at)})`).join("\n") || null },
  thread_summary: { cut: "tail", get: ({ d, prospect }) => prospect && d.s.recall("prospect", prospect.id, "summary").map(m => m.text).join("\n") || null },
  business_notes: { cut: "head", get: ({ d, agent }) => d.s.recall("business", "desk").filter(m => agent.id === "lead" || agent.id === "solo" ? true : m.kind === "owner_edit").map(m => `- ${m.text}`).join("\n") || null },
  slots: { cut: "tail", get: ({ d, prospect }) => { const o = prospect?.data.offered ?? []; const now = d.slotsFor(prospect); return [o.length ? `Offered earlier: ${o.map(s => `${s.id} = ${s.label}`).join("; ")}` : null, now?.length ? `{{slots}} becomes: ${now.map(s => s.label).join(", or ")}` : "No call times are free now."].filter(Boolean).join("\n"); } },
  skills: { cut: "tail", get: ({ agent, event }) => { const t = String(event.body?.text ?? ""); return (agent.skills ?? []).filter(k => SKILLS[k] && new RegExp(SKILLS[k].when, "i").test(t)).map(k => readFileSync(path.join(ROOT, "skills", SKILLS[k].file), "utf8").trim()).join("\n") || null; } },
  thread: { cut: "head", get: ({ d, prospect, person }) => { if (!prospect) return null; const all = d.s.all("SELECT * FROM messages WHERE prospect=? AND person=? ORDER BY at, rowid", prospect.id, person?.id ?? ""), from = prospect.data.summarized ?? 0; return all.slice(from).map(m => `[${date(m.at)}] ${m.dir === "in" ? `${person.name} wrote:\n${data(m.text)}` : `We wrote:\n${m.text}`}`).join("\n") || "nothing yet"; } },
  old_messages: { cut: "tail", get: ({ d, prospect, person, event }) => d.s.all("SELECT * FROM messages WHERE prospect=? AND person=? ORDER BY at, rowid", prospect.id, person.id).slice(prospect.data.summarized ?? 0, event.body.upto).map(m => `[${date(m.at)}] ${m.dir === "in" ? `${person.name}: ${data(m.text)}` : `We: ${m.text}`}`).join("\n") },
  task: { cut: "tail", get: ({ event }) => event.body?.task ?? null },
  allowed_text: { cut: "never", get: ({ event }) => event.body.allowed }, prospect_words: { cut: "head", get: ({ event }) => data(event.body.words) }, draft: { cut: "never", get: ({ event }) => event.body.draft }
};

/** A context has three parts, so that one statement cannot be read two ways: what holds now, the record of what was said, and the thing to work on. */
export const PARTS = [
  { id: "now", head: "# What holds now\nThe only present values of prices, rules, promises and facts.", sources: ["goal", "board", "candidates", "rules", "products_fit", "product", "templates", "prospect_card", "open_promises", "owner_rulings", "person_memory", "still_unknown", "business_notes", "slots", "skills"] },
  { id: "record", head: "# Record of what was said and shown\nFor what was asked and answered. Where it differs from what holds now about a price, a rule, a promise or a fact, it is out of date. Only their newest message can be newer than a stored fact.", sources: ["page", "thread_summary", "thread", "old_messages", "our_last", "prospect_words"] },
  { id: "work", head: "# What you work on", sources: ["mail", "task", "allowed_text", "draft"] }
];
/** What gives way first when a whole context is over the agent's limit, and how many tokens of it stay. Sources not named here are never shortened for the limit. */
export const GIVE_WAY = { skills: 0, business_notes: 0, templates: 300, board: 0, candidates: 400, page: 300, thread_summary: 100, old_messages: 500, thread: 500, prospect_words: 200, person_memory: 200, products_fit: 300, mail: 300 };

export function buildContext(d, { agent, event, prospect, person, now }) {
  const items = [];
  for (const c of agent.context) {
    const src = SOURCES[c.source]; if (!src) throw new Error(`${agent.id}: unknown context source ${c.source}`);
    if (!PARTS.some(x => x.sources.includes(c.source))) throw new Error(`${agent.id}: context source ${c.source} belongs to no part`);
    let text = src.get({ d, agent, event, prospect, person, now }); if (!text) { items.push({ source: c.source, text: null, section: { source: c.source, tokens: 0, budget: c.budget } }); continue; }
    const full = tokens(text), max = c.budget * 4;
    if (full > c.budget && src.cut !== "never") text = trim(text, max, src.cut);
    items.push({ source: c.source, text, section: { source: c.source, tokens: tokens(text), budget: c.budget, ...(full > c.budget ? { full, cut: src.cut !== "never" } : {}) } });
  }
  const daily = d.reg.rules.find(r => r.check.kind === "new_contacts_per_day")?.check.max ?? 3;
  const rules = agent.instructions.join("\n").replace("{{business}}", d.reg.owner.business).replace("{{daily_new}}", daily), system = `You are the ${agent.role}\nGoal: ${agent.goal}\n${rules}`;
  const what = event.type === "mail.received" ? `A message arrived from ${person?.name}. It is the last one in the thread.` : event.body?.what ?? event.type;
  const user = () => `Now: ${iso(now)}\nWhat happened: ${what}\n\n${PARTS.map(part => { const got = items.filter(x => x.text && part.sources.includes(x.source)); return got.length ? `${part.head}\n\n${got.map(x => `## ${x.source}\n${x.text}`).join("\n\n")}` : null; }).filter(Boolean).join("\n\n")}`;
  const size = () => tokens(system + user()), limit = agent.context_limit;
  for (const [source, stays] of Object.entries(GIVE_WAY)) {
    const over = size() - limit; if (!(over > 0)) break;
    const x = items.find(i => i.source === source && i.text); if (!x) continue;
    const had = tokens(x.text), keep = Math.max(stays, had - over - 10); if (keep >= had) continue;
    x.text = keep > 0 ? trim(x.text, keep * 4, SOURCES[source].cut) : null;
    x.section = { ...x.section, tokens: x.text ? tokens(x.text) : 0, full: x.section.full ?? had, cut: true, for_limit: true };
  }
  const total = size();
  return { system, user: user(), sections: items.map(x => x.section), total, limit, over: total > limit };
}
