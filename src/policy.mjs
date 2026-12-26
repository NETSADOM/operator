// The one door. Every action passes here twice: when it is proposed and again at the moment it is carried out. The tier is the strictest of
// the agent's own tier for the tool and what the owner's rules say. No agent record can loosen a rule.
import { H, DAY, sha } from "./infra.mjs";
import { textProblems, render } from "./text.mjs";

export const TIERS = ["act", "act_tell", "approve", "never"];
const stricter = (a, b) => TIERS[Math.max(TIERS.indexOf(a), TIERS.indexOf(b))];
export const MAIL = ["reply", "send_template", "status_mail"];
const domain = e => String(e ?? "").split("@")[1]?.toLowerCase();
const plain = t => String(t ?? "").normalize("NFKD").toLowerCase().replace(/\b(?:ltd|llc|inc|gmbh|plc|co)\b\.?/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** First initial and last name at this company: the same person when the address or the mail domain has changed. A colleague with the same initial and
 *  last name is then left alone too; that is the cheaper mistake. */
const whoIs = (prospect, person) => { const n = plain(person?.name).split(" "); return n.length > 1 && prospect?.company ? `${plain(prospect.company)}|${n[0][0]}|${n.at(-1)}` : person?.email ?? ""; };
/** The keys of a person (their address; who they are) and of a company (mail domain, our id, name). An opt-out is stored under them and looked up by them. */
export const personKeys = (prospect, person, flags = {}) => [`person:${sha(String(person?.email).toLowerCase())}`, ...(flags.opt_out_by_person === false ? [] : [`person:${sha(whoIs(prospect, person))}`])];
export const optKeys = (prospect, person, flags = {}) => [...personKeys(prospect, person, flags), ...(PUBLIC.test(domain(person?.email) ?? "") ? [] : [`company:${sha(domain(person?.email))}`]), `company:${sha(prospect?.id)}`, ...(flags.opt_out_by_person === false ? [] : [`company:${sha(plain(prospect?.company) || prospect?.id)}`])];

export const isPublicMail = d => PUBLIC.test(d ?? "");
/** An address that is not at the prospect's own mail domain. People at a public mail service share nothing but the service. */
const PUBLIC = /^(?:gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|aol|gmx|proton|protonmail|mail|web|yandex|zoho)\.[a-z.]{2,6}$/;
export function outside(prospect, email) {
  const to = String(email ?? "").split("@").length === 2 ? domain(email) : null, own = (prospect?.data.people ?? []).filter(x => !x.outside).map(x => domain(x.email)).filter(d => d && !PUBLIC.test(d)); return !to || !own.some(d => to === d || to.endsWith(`.${d}`));
}

/** When the window is shut: the next moment it is open. */
export function nextOpen(t, w) { if (!w) return t; let x = t; for (let i = 0; i < 24 * 15; i++) { const d = new Date(x); if (w.days.includes(d.getUTCDay()) && d.getUTCHours() >= w.from && d.getUTCHours() < w.to) return x; x = Math.floor(x / H) * H + H; } return x; }

/** Returns { tier, checks: [{rule, ok, why}], not_before }. checks holds only the rules that had a say. */
export function decide(d, a, { agent, prospect, person, now, sending = false }) {
  if (!d.flags.one_door) return { tier: agent?.tools?.[a.tool] ?? "never", checks: [], not_before: now }; // v1: a drafter could send without passing the rules
  let tier = agent?.tools?.[a.tool] ?? "never", not_before = now; const checks = [], s = d.s;
  if (!agent?.tools?.[a.tool]) checks.push({ rule: "agent record", ok: false, why: `${agent?.id} has no tool ${a.tool}` });
  const say = (rule, ok, why, t) => { checks.push({ rule, ok, why }); if (t) tier = stricter(tier, t); };
  if (a.tool === "contact_colleague" && d.flags.outside_to_owner && outside(prospect, a.args.email) && !(sending && a.approved_by)) say("outside address", true, "the address is not at their company, so the owner decides", "approve");
  const mail = MAIL.includes(a.tool), product = a.args.product_id && a.args.product_id !== prospect?.product ? d.reg.products[a.args.product_id] : d.offer(prospect);
  for (const r of d.reg.rulesFor({ agent: agent?.id === "solo" ? "outreach" : agent?.id, product: product?.id })) {
    const c = r.check;
    if (c.kind === "opt_out" && prospect && (mail || a.tool === "book_call" || a.tool === "contact" || a.tool === "submit_order")) {
      const hit = optKeys(prospect, person).map(k => s.get("SELECT * FROM optouts WHERE key=?", k)).find(Boolean) || prospect.state === "opted_out";
      if (hit) say(r.id, false, "asked to be left alone", "never");
    }
    if (c.kind === "send_window" && mail) { const t = nextOpen(now, c); if (t > now) { not_before = Math.max(not_before, t); say(r.id, true, "waits for working hours"); } }
    if (c.kind === "touch_limit" && mail && prospect) {
      const last = s.get("SELECT * FROM messages WHERE prospect=? AND person=? ORDER BY at DESC, rowid DESC LIMIT 1", prospect.id, person?.id ?? "");
      const unasked = a.tool === "send_template" || a.args.unasked, out = s.get("SELECT max(at) t FROM messages WHERE prospect=? AND person=? AND dir='out'", prospect.id, person?.id ?? "")?.t;
      if (unasked && last?.dir === "out" && now - out < (a.tool === "send_template" ? c.gap_hours * H : DAY)) say(r.id, false, `last message was ${Math.round((now - out) / H)} hours ago`, "never");
    }
    if (c.kind === "followup_limit" && a.tool === "send_template" && a.args.use === "followup" && prospect) { const n = s.get("SELECT count(*) n FROM messages WHERE prospect=? AND person=? AND kind='followup'", prospect.id, person?.id ?? "").n; if (n >= c.max) say(r.id, false, `${n} follow-ups already`, "never"); }
    if (c.kind === "no_auto_after_reply" && a.tool === "send_template" && prospect && s.get("SELECT 1 x FROM messages WHERE prospect=? AND person=? AND dir='in'", prospect.id, person?.id ?? "")) say(r.id, false, "they have already answered", "never");
    if (c.kind === "template_approved" && a.tool === "send_template") { const t = d.reg.owner.templates[a.args.template_id]; if (t?.status !== "approved") say(r.id, false, `template ${a.args.template_id} is not approved`, "never"); }
    if (c.kind === "template_approved" && ["reply", "status_mail"].includes(a.tool) && prospect && !s.get("SELECT 1 x FROM messages WHERE prospect=? AND person=?", prospect.id, person?.id ?? "")) say(r.id, false, "the first message to a person is an approved template", "never");
    if (c.kind === "tier" && c.tool === a.tool && (!c.use || c.use === (a.args.use ?? "first")) && !(sending && a.approved_by)) {
      const n = c.first ? s.get("SELECT count(*) n FROM actions WHERE tool=? AND key<>? AND (approved_by IS NOT NULL OR state='waiting') AND state<>'blocked' AND coalesce(json_extract(args,'$.use'),'first')=coalesce(?,json_extract(args,'$.use'),'first')", a.tool, a.key ?? "", c.use ?? null).n : 0;
      if (!c.first || n < c.first) say(r.id, true, c.first ? `one of the first ${c.first}` : "the owner's rule", c.tier);
    }
    if (c.kind === "one_order" && a.tool === "submit_order") { say(r.id, true, "every order waits for the owner", "approve"); const n = prospect && s.get("SELECT count(*) n FROM actions WHERE tool='submit_order' AND prospect=? AND key<>? AND state IN ('waiting','ready','sending','done')", prospect.id, a.key ?? "").n; if (n && product?.id === prospect.product) say(r.id, false, "an order for this client already exists", "never"); }
    if (c.kind === "capacity" && a.tool === "submit_order" && product) { const n = s.get("SELECT count(*) n FROM prospects WHERE product=? AND state='pilot_ordered'", product.id).n; if (n >= product.capacity.pilots_at_once) { not_before = Math.max(not_before, now + DAY); say(r.id, true, `${n} pilots are running; the order waits for a free place`); } }
    if (c.kind === "new_contacts_per_day" && a.tool === "contact") { const day = Math.floor(now / DAY) * DAY, n = s.get("SELECT count(*) n FROM actions WHERE tool='contact' AND state='done' AND at>=?", day).n; if (n >= c.max) say(r.id, false, `${n} new companies today already`, "never"); }
    if (c.kind === "registry_prices" && a.tool === "submit_order" && product) { const now_ = product.prices[a.args.price_id]?.amount; if (now_ !== a.args.amount) say(r.id, false, `price is ${now_}, the order says ${a.args.amount}`, "never"); }
  }
  if (["reply", "status_mail"].includes(a.tool) || a.tool === "send_template") {
    const raw = a.args.text ?? a.args.hook, known = [a.args.given, ...(a.args.slots ?? []).map(x => x.label), prospect?.data.page, prospect?.data.size, ...(prospect?.data.offered ?? []).map(x => x.label), ...(d.slotsFor(prospect) ?? []).map(x => x.label), prospect?.data.call?.label, d.s.all("SELECT text FROM messages WHERE prospect=?", prospect?.id ?? "").map(m => m.text).join("\n")].join("\n");
    for (const p of textProblems(raw, { rules: d.reg.rulesFor({ agent: agent?.id, product: product?.id }), known, approved: d.discountFor?.(prospect)?.max_percent ?? 0 })) say(p.rule, false, p.why, "never");
    const m = render(raw, { product, owner: d.reg.owner, vars: { slots: "x", first_name: "x", hook: "x" } }).missing; if (m.length) say("R4", false, `unknown slot ${m.join(", ")}`, "never");
  }
  return { tier: checks.some(c => !c.ok) ? "never" : tier, checks, not_before };
}
