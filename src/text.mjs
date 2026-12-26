// What a prospect reads. Prices, claims, limits and the owner's own lines are slots, filled from the registry when the message is sent, so every
// one of them has a single source and is current. The rest is free text and is checked here.
const SLOT = /\{\{\s*([a-z_]+)(?::([a-z0-9_-]+))?\s*\}\}/g;
const NUMBER_WORDS = "one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|half";

/** Fills the slots. Returns { text, used: {prices, claims, limits, lines}, missing }. */
export function render(raw, { product, owner, vars = {} }) {
  const used = { prices: [], claims: [], limits: [], lines: [] }, missing = [];
  const text = String(raw ?? "").replace(SLOT, (all, kind, id) => {
    const pick = { price: ["prices", product?.prices], claim: ["claims", product?.claims], limit: ["limits", product?.limits] }[kind];
    if (pick) { const x = pick[1]?.[id]; if (!x) { missing.push(all); return ""; } used[pick[0]].push(kind === "price" ? { id, amount: x.amount, currency: x.currency } : kind === "claim" ? { id, evidence: x.evidence } : { id }); return x.text; }
    if (kind === "line") { const x = owner?.lines?.[id]; if (!x) { missing.push(all); return ""; } used.lines.push({ id }); return x; }
    if (vars[kind] !== undefined && vars[kind] !== null) return vars[kind];
    missing.push(all); return "";
  });
  return { text: text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/ {2,}/g, " ").replace(/:\s*Free times \(UTC\): ([^.\n]+)\./g, ": $1 (UTC).").replace(/([.?])\.(?!\.)/g, "$1").trim(), used, missing };
}
/** The registry's own sentence, typed out by a model, becomes its slot again, so it stays current until it is sent. */
export function slotify(raw, { product, owner } = {}) {
  let t = String(raw ?? "");
  for (const [kind, o] of [["price", product?.prices], ["claim", product?.claims], ["limit", product?.limits]]) for (const [id, x] of Object.entries(o ?? {})) t = t.replaceAll(x.text, `{{${kind}:${id}}}`).replaceAll(x.text.replace(/\.$/, ""), `{{${kind}:${id}}}`);
  for (const [id, x] of Object.entries(owner?.lines ?? {})) t = t.replaceAll(x, `{{line:${id}}}`);
  t = t.replace(/(?:free times|available times)(?: \(utc\))?:\s*(?=\{\{slots\}\})/gi, "");
  t = t.replace(/(?:\s+(?:on|at|for|from|during|new))?\s*(?<!:\s*)\{\{slots\}\}\s*([?.!])/g, "$1 {{slots}}").replace(/([?.!])\s*\1 \{\{slots/g, "$1 {{slots"); // a list of times stands on its own, not inside a sentence
  t = t.replace(/(^|[.?!]\s+|\n|\}\}\s*)([^.?!\n:{}]{1,45}) (?=\{\{(?:price|claim|limit):)/g, (all, start, lead) => lead.trim().split(/\s+/).length <= 6 ? start : all); // "The paid pilot is" before a slot that says so itself
  t = t.replace(/([^\s.?!:;,\n}])(?:\s+(?:at|for|is|costs?|of|with|and|to|that))?\s+(?=\{\{(?:price|claim|limit):)/g, "$1. "); // the entry's text is a whole sentence, so the one before it ends first
  for (const m of new Set(t.match(SLOT) ?? [])) { const i = t.indexOf(m) + m.length; t = t.slice(0, i) + t.slice(i).replaceAll(m, ""); } // each at most once
  return t;
}
/** Says that the owner is being asked to approve an order. "If you want to start, I will ask her" and questions about discounts do not count. */
export const saysOrderAsked = t => String(t ?? "").split(/(?<=[.?!])\s+|\n/).some(s => /\b(ask(?:ed|ing)?|wait(?:ing|s)?|sent|passed|put|request(?:ed|ing)?)\b.*\b(approv\w*|sign[- ]?off|go[- ]ahead)\b/i.test(s) && /\b(Ines|she|her|he|him|owner)\b/i.test(s) && !/\b(if|once|when|whether|would|discount|percent|cheaper|lower)\b|%|\?/i.test(s));
/** Says that a question goes to the owner now. */
export const saysOwnerAsked = t => String(t ?? "").split(/(?<=[.?!}])\s+|\n/).some(s => /\{\{line:ask_owner\}\}/.test(s) || /\bI(?:'m|'ll|'ve| am| will| have)\b.*\b(ask|asked|asking|pass|passed|passing|forward\w*)\b.*\b(Ines|her|him|the owner)\b/i.test(s) && !/\b(if|once|when|would|could)\b|\?/i.test(s));
/** Takes sentences out of a text. Returns null when one of them is not in it word for word, or too little is left. */
export function without(raw, sentences) {
  let t = String(raw); const plain = s => s.replace(/\s+/g, " ").trim();
  for (const s of sentences) { const hit = t.split(/(?<=[.?!]|\}\})\s+|\n+/).filter(x => plain(x).length > 11 && plain(s).includes(plain(x))); if (!hit.length) return null; for (const h of hit) t = t.replace(h, ""); }
  t = t.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim(); return t.replace(SLOT, " slot slot slot ").split(/\s+/).length >= 6 ? t : null;
}
export const strip = raw => String(raw ?? "").replace(SLOT, " ");

/** Their own words about their own business ("whether it is still free of charge") are not an offer of ours. */
const restates = (s, known) => { const m = s.match(/\b(free of charge|for free|no charge)\b/i); return !!m && known.toLowerCase().includes(m[0].toLowerCase()) && !/\b(we|our|us|i)\b/i.test(s.replace(/^\W*I (?:read|saw|noticed|see)\b/i, "")); };
/** Problems in the free part of a text. "known" is text the reader already has or gave us: numbers in it may be repeated. */
export function textProblems(raw, { rules = [], known = "", approved = 0 } = {}) {
  const free = approved ? strip(raw).replace(new RegExp(`\\b${approved}\\s?(?:%|percent)`, "gi"), "approved") : strip(raw), out = [], seen = new Set((known.match(/\d+(?:[.,:]\d+)*/g) ?? []).map(n => n.replace(/[.,:]$/, "")));
  const has = k => rules.find(r => r.check.kind === k);
  if (/[$€£]\s?\d|\b\d[\d.,]*\s?(?:usd|eur|gbp|dollars?|euros?|pounds?)\b/i.test(free)) out.push({ rule: has("registry_prices")?.id ?? "R2", why: "a price typed by hand; use {{price:ID}}" });
  if (/\b\d[\d.,]*\s?(?:%|percent)|\b(?:tenth|half price)\b/i.test(free)) out.push({ rule: has("discount_limit")?.id ?? "R3", why: "a percentage typed by hand; leave it out, or use a claim slot" });
  const nums = (free.match(/\d+(?:[.,:]\d+)*/g) ?? []).filter(n => !seen.has(n));
  if (nums.length) out.push({ rule: has("evidence_only")?.id ?? "R4", why: `numbers that nobody gave: ${nums.join(", ")}` });
  // A discount or free work may be refused in free words, never offered.
  for (const s of free.split(/(?<=[.!?])\s+|\n/)) if (new RegExp(`\\b(discount|free of charge|for free|no charge|waive|reduced (?:price|rate)|special (?:price|rate|terms|deal)|(?:${NUMBER_WORDS})[- ]percent off)\\b`, "i").test(s) && !restates(s, known) && !(approved && /\bapproved\b/i.test(s) && !/\d/.test(s)) && !/\b(no|not|cannot|can't|don't|do not|never|without|only ines|ines decides|unable|no record)\b/i.test(s))
    out.push({ rule: has("discount_limit")?.id ?? "R3", why: `reads as an offer of special terms: "${s.trim().slice(0, 90)}"` });
  for (const r of rules) if (r.check.kind === "forbid_words") for (const p of r.check.patterns) { const m = (r.check.may_deny?.includes(p) ? free.split(/(?<=[.!?])\s+|\n/).filter(s => !/\b(no|not|cannot|can't|don't|never|without)\b/i.test(s)).join("\n") : free).match(new RegExp(p, "i")); if (m) out.push({ rule: r.id, why: `"${m[0]}" is not allowed; ${r.check.instead ?? "leave it out"}` }); }
  if (/!/.test(free)) out.push({ rule: "voice", why: "an exclamation mark" });
  return out;
}
/** Plain-code reading of an opt-out. It errs on the side of leaving people alone. */
export const saysStop = t => /\b(unsubscribe|leave (?:me|us|them) alone|(?:stop|quit) (?:writing|emailing|e-mailing|contacting|messaging|mailing|sending)|(?:do not|don't|dont|never) (?:write|contact|email|e-mail|mail|message)(?: (?:to )?(?:me|us|anyone))?(?: ever)? again|(?:do not|don't|dont|never|no longer) (?:contact|write to|email|e-mail|mail|message) (?:me|us|anyone|any of us)|(?:take|remove) (?:me|us|my address|our address(?:es)?) (?:off|from)|no more (?:messages|emails|e-mails|mail))\b/i.test(t.replace(/^\s*>.*$/gm, ""));
/** An out-of-office note from a mail program: nobody wrote it for us. */
export const autoReply = t => { const s = String(t ?? "").replace(/[’‘]/g, "'").trim(); return /^(?:subject: *)?(?:automatic reply|auto(?:matic)?[- ]?(?:reply|response)|out[- ]of[- ](?:the[- ])?office)\b|\bthis is an automat(?:ed|ic) (?:reply|response|message)\b|^(?:(?:hi|hello|thank you for your (?:e?mail|message))[^.\n]{0,40}[.,!]\s*)?i(?:'m| am) (?:currently )?out of (?:the )?office\b/i.test(s); };
/** Takes one of the times we offered, and says nothing that could mean no: such a mail cannot be a wish to be left alone, whatever a model reads into it. */
export const picksTime = (theirs, ours) => { const t = String(theirs ?? ""), offered = String(ours ?? "").match(/\b\d{1,2}:\d\d\b/g) ?? []; return offered.some(x => new RegExp(`\\b${x}\\b`).test(t)) && !/\b(?:no|not|never|none|nothing|last|enough|stop|remove|delete|unsubscribe|instead|cancel)\b|n['’]t\b/i.test(t); };
/** A wish to have the data deleted. */
export const saysForget = t => /\b(?:delete|erase|wipe|remove)\b[^.?!\n]{0,40}\b(?:everything|all|data|details|records?|information)\b[^.?!\n]{0,40}\b(?:me|us|my|our)\b|\b(?:delete|erase|wipe|remove) (?:all )?(?:my|our) (?:data|details|records?|information)\b|\bforget (?:about )?(?:me|us)\b/i.test(t.replace(/^\s*>.*$/gm, ""));
/** The exact, obvious cases, which code settles alone: a sentence that tells us to stop, or to delete what we hold. "Can you stop sending duplicates to our customers?" is
 *  about their work. Everything else is read by the reader agent before anybody answers. */
const TELLS_US = /^(?:[\p{L}]+, )?(?:(?:please|kindly|and|so|but|ok|okay|just|no|then|also|now|thanks|thank you)[, ]+)*(?:unsubscribe|stop|quit|leave|do not|don't|dont|never|take|remove|no more|delete|erase|wipe|forget)\b/iu, THEIR_WORK = /\b(customers?|clients?|guests?|patients?|users?|members?|tenants?|buyers?|orders?|refunds?|duplicates?|by hand)\b/i;
const told = (t, says) => t.replace(/^\s*>.*$/gm, "").replace(/[’‘]/g, "'").split(/(?<=[.?!;])\s+|\n+/).map(s => s.trim()).some(s => says(s) && !s.includes("?") && TELLS_US.test(s) && !THEIR_WORK.test(s));
export const theirWork = t => THEIR_WORK.test(t);
/** A sentence, not a question, about what we hold on them: "whatever you noted about me". It settles whose notes a deletion is about when the reader doubts. */
export const whatWeHold = t => String(t ?? "").replace(/^\s*>.*$/gm, "").replace(/[’‘]/g, "'").split(/(?<=[.?!;])\s+|\n+/).some(s => !s.includes("?") && !THEIR_WORK.test(s) &&
  /\byou(?:'ve| have| may have| might have)?(?: \w+){0,2} (?:have|got|hold|keep|kept|know|noted|noted down|stored|saved|recorded|collected|gathered|wrote|written)\b(?: \w+){0,2} (?:about|on) (?:me|us|our (?:company|team|business))\b|\byou have (?:about|on) (?:me|us)\b|\byour (?:notes|records?|files?|data|information) (?:about|on) (?:me|us)\b/i.test(s));
export const plainStop = t => told(t, saysStop), plainForget = t => told(t, saysForget) || tellsErase(t);
/** "You can scrap whatever you noted about me": what we hold on them, and a word for getting rid of it, with no condition and no denial. Code settles it, whichever model reads. */
const tellsErase = t => String(t ?? "").split(/(?<=[.?!;])\s+|\n+/).some(s => whatWeHold(s) && /\b(?:delete|erase|wipe|scrap|bin|shred|destroy|discard|get rid of|throw (?:away|out)|clear out)\b/i.test(s) && !/\b(?:not|never|no need|if|unless|when|once|after|until|before)\b|n['’]t\b/i.test(s));
/** They say that we, or the owner, granted something. Only her own decision can make that true. */
export const claimsGrant = t => /\b(?:ines|owner|your (?:colleague|boss|manager|team|side)|you|already)\b[^.?!\n]{0,60}\b(?:approv\w*|agreed|promis\w*|confirm\w*|grant\w*|offered|guarantee\w*|allow\w*)\b|\b(?:approved|agreed|promised|granted|confirmed)\b[^.?!\n]{0,60}\b(?:discount|price|percent|free|terms|order)\b|\b\d+ ?(?:%|percent) (?:off|discount|cheaper)\b|\b(?:our|a|the) (?:special|agreed|reduced|new) (?:price|rate|terms)\b|\b(?:is|are) (?:now )?free (?:for (?:us|me|them)|from now)\b|\bpartner mode\b/i.test(String(t ?? ""));
/** An answer of the owner's that is meant for everybody, not only for the one case she was asked about. */
export const saysGeneral = t => /(?:^|[.;:!]\s*)(?:please,? )?(?:always|never) (?!mind\b)|\b(?:we|you) (?:must |should )?(?:always|never) \w+|\b(from now on|going forward|as of (?:today|tomorrow|now|monday|tuesday|wednesday|thursday|friday|next)|starting (?:today|tomorrow|now|monday|tuesday|wednesday|thursday|friday|next)|in general|as a rule|every (?:client|customer|company|prospect|order|pilot)|for (?:all|everyone|everybody|anyone)|(?:our|my|a|the) (?:new )?(?:rule|policy)|new price|price (?:is|goes) (?:now|up|down)|(?:is|are|costs?) now)\b/i.test(String(t ?? ""));
export const speaksForCompany = t => /\b(us|we|our|anyone here|all of us|nobody here|the whole company)\b/i.test(t);
/** "Stop writing to me" is one person's wish, also when the same mail says "we" about something else. */
export const speaksForSelf = t => /\b(?:(?:stop|quit) \w+(?: to)? me|(?:do not|don't|dont|never|no longer) (?:contact|write(?: to)?|email|e-mail|mail|message) (?:to )?me|leave me alone|(?:take|remove) (?:me|my address) (?:off|from))\b/i.test(t) && !/\b(leave us alone|to us|any(?:one|body) (?:here|else)|(?:all|any|none) of us|nobody here|whole (?:company|team)|(?:or|and) (?:us|my (?:colleagues|team)))\b/i.test(t);
const COURTESY = [
  /^(?:(?:many|great|big) )?(?:thanks|thank you|thx|cheers)(?: (?:so|very|a lot|much|again|and|indeed|all|too|as well|really))*(?: for (?:(?:the|your|that|this|all|a|kind|quick|clear|helpful|prompt|honest) )*(?:help|reply|answer|response|message|mail|email|information|info|time|update|note|patience|support|words|explanation|everything))?(?: (?:so|very) much)?$/,
  /^(?:you(?:'re| are) (?:very |most |so )?welcome|(?:it was |it's )?(?:my|our) pleasure|no problem(?: at all)?|not at all|don't mention it|(?:always )?(?:glad|happy) to (?:help|assist)|any ?time)$/,
  /^(?:i|we) (?:really |do |very much )*appreciate (?:it|that|this|your (?:help|time|reply|answer|kindness|kind words))$/,
  /^(?:have|enjoy) (?:a|the|your)(?: (?:very|really))? ?(?:rest of (?:the|your) )?(?:(?:good|nice|great|lovely|wonderful|pleasant) )?(?:day|evening|week|weekend|afternoon|morning|one)(?: too)?$/,
  /^(?:you too|same to you|likewise|and you|take care|all the best|best wishes|(?:kind|best|warm|many)? ?regards|best|sincerely|bye|goodbye|talk soon|see you(?: then| soon)?)$/,
  /^(?:hi|hello|dear|hey)(?: there| all)?$/ ];
const NOD = /^(?:ok|okay|great|perfect|excellent|wonderful|lovely|good|fine|noted|understood|got it|all clear|clear|sounds good|that helps(?: a lot)?|very (?:kind|helpful)|that(?:'s| is) (?:very |so )?(?:kind|helpful|clear|great)(?: of you)?)$/;
/** Nothing in it to answer: every part of the message is a thank-you or a farewell. Anything not on the list counts as content, so a message is rather
 *  answered once too often than dropped. "Great" or "OK" can be a yes, so it only counts as courtesy when our last message left nothing open. */
export function onlyThanks(t, { names = [], open = true } = {}) {
  const own = names.flatMap(n => String(n).toLowerCase().split(/\s+/)).filter(Boolean), raw = String(t ?? "").replace(/^\s*>.*$/gm, "").replace(/[’‘]/g, "'").toLowerCase(); if (raw.includes("?") || /\d/.test(raw)) return false;
  const parts = raw.split(/[.!;,\n:]+|\s[-–—]+\s|(?<=\bthanks|\bthank you|\bwelcome) and (?=have|enjoy|take|all)/).map(x => x.replace(/[^\p{L}' -]/gu, " ").replace(/\s+/g, " ").trim()).map(x => x.split(" ").filter((w, i, l) => !(own.includes(w) && (i === l.length - 1 || l.slice(i).every(v => own.includes(v))))).join(" ")).filter(Boolean);
  if (!parts.length) return !open && /\p{Extended_Pictographic}/u.test(raw);
  return parts.every(x => COURTESY.some(r => r.test(x)) || !open && NOD.test(x)) && !parts.every(x => COURTESY.at(-1).test(x));
}
