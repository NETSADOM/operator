// The registries: owner, rules, products, agents. Files are the source of truth. A run works on its own copy, so a change the owner makes in a
// run is a new version of an entry in that copy. An entry that fails its schema is never used.
import { readdirSync, existsSync, cpSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { ROOT, HARNESS_REPO } from "./infra.mjs";

/** The part of JSON Schema these schemas use. Returns a list of problems. */
export function validate(v, s, at = "entry") {
  const out = [], type = Array.isArray(v) ? "array" : v === null ? "null" : typeof v;
  if (s.enum && !s.enum.includes(v)) return [`${at}: ${JSON.stringify(v)} is not one of ${s.enum.join(", ")}`];
  if (s.type && !(s.type === type || s.type === "integer" && Number.isInteger(v))) return [`${at}: expected ${s.type}`];
  if (type === "string") { if (s.minLength > v.length) out.push(`${at}: too short`); if (s.pattern && !new RegExp(s.pattern).test(v)) out.push(`${at}: does not match ${s.pattern}`); }
  if (type === "number") { if (v < s.minimum) out.push(`${at}: below ${s.minimum}`); if (v > s.maximum) out.push(`${at}: above ${s.maximum}`); }
  if (type === "array") { if (v.length < s.minItems) out.push(`${at}: needs at least ${s.minItems}`); if (s.items) v.forEach((x, i) => out.push(...validate(x, s.items, `${at}[${i}]`))); }
  if (type === "object") {
    for (const k of s.required ?? []) if (!(k in v)) out.push(`${at}.${k}: missing`);
    if (Object.keys(v).length < s.minProperties) out.push(`${at}: is empty`);
    for (const [k, x] of Object.entries(v)) {
      if (s.properties?.[k]) out.push(...validate(x, s.properties[k], `${at}.${k}`));
      else if (s.additionalProperties === false) out.push(`${at}.${k}: unknown field`);
      else if (typeof s.additionalProperties === "object") out.push(...validate(x, s.additionalProperties, `${at}.${k}`));
    }
  }
  return out;
}
const json = f => JSON.parse(readFileSync(f, "utf8"));

export class Registry {
  /** dir: a run's folder. Its registry copy is made once, from the repository's registry. */
  constructor(dir = null, { source = path.join(ROOT, "registry"), evidenceRoot = HARNESS_REPO } = {}) {
    this.dir = dir ? path.join(dir, "registry") : source; this.evidenceRoot = evidenceRoot;
    if (dir && !existsSync(this.dir)) { mkdirSync(dir, { recursive: true }); cpSync(source, this.dir, { recursive: true }); }
    this.load();
  }
  load() {
    const f = (...p) => path.join(this.dir, ...p), list = d => readdirSync(f(d)).filter(x => x.endsWith(".json")).map(x => [f(d, x), json(f(d, x))]);
    const S = Object.fromEntries(["owner", "rules", "product", "agent"].map(k => [k, json(f("schemas", `${k}.schema.json`))]));
    this.schemas = S; this.problems = [];
    const ok = (file, entry, schema, extra = () => []) => { const bad = [...validate(entry, schema), ...extra(entry)]; if (bad.length) this.problems.push({ file: path.relative(this.dir, file), problems: bad }); return !bad.length; };
    this.pipeline = json(f("pipeline.json")); this.system = json(f("system.json"));
    this.owner = json(f("owner", "owner.json")); ok(f("owner", "owner.json"), this.owner, S.owner);
    const rules = json(f("rules.json")); ok(f("rules.json"), rules, S.rules); this.rulesEntry = rules; this.rules = rules.rules;
    this.products = {}; this.files = {};
    for (const [file, p] of list("products")) if (ok(file, p, S.product, p => this.#evidence(p))) { this.products[p.id] = p; this.files[p.id] = file; }
    const raw = Object.fromEntries(list("agents").map(([file, a]) => [a.id, { file, a }]));
    this.agents = {};
    for (const { file, a } of Object.values(raw)) {
      const chain = []; for (let x = a; x; x = x.extends ? raw[x.extends]?.a : null) { if (chain.includes(x)) break; chain.unshift(x); }
      if (a.extends && !raw[a.extends]) { this.problems.push({ file: path.relative(this.dir, file), problems: [`extends unknown agent ${a.extends}`] }); continue; }
      const m = chain.reduce((acc, x) => ({ ...acc, ...x, instructions: [...(acc.instructions ?? []), ...(x.instructions ?? [])], tools: { ...acc.tools, ...x.tools }, keep_out: [...(acc.keep_out ?? []), ...(x.keep_out ?? [])] }), {});
      if (ok(file, { ...m, model: m.model, context: m.context ?? [], memory: m.memory }, S.agent) && !a.abstract) this.agents[a.id] = { ...m, abstract: undefined };
    }
    return this;
  }
  /** A claim whose evidence file is not there cannot be made. */
  #evidence(p) { return Object.entries(p.claims ?? {}).flatMap(([id, c]) => (c.evidence ?? []).filter(e => !existsSync(path.join(this.evidenceRoot, e))).map(e => `claim ${id}: evidence file ${e} not found`)); }
  live() { return Object.values(this.products).filter(p => p.status === "live"); }
  agentsFor(type) { return Object.values(this.agents).filter(a => a.status === "live" && a.triggers.includes(type)); }
  rulesFor({ agent, product } = {}) { return this.rules.filter(r => r.scope === "business" || r.scope === `agent:${agent}` || r.scope === `product:${product}`); }
  versions(product) { return { owner: this.owner.version, rules: this.rulesEntry.version, ...(product && this.products[product] ? { [product]: this.products[product].version } : {}) }; }
  /** One change by the owner: a new version of an entry, checked before it counts. Throws and changes nothing when the result is not valid. */
  change({ registry, id, set = {}, rule, why, by = "owner", at }) {
    let entry, file, schema;
    if (registry === "product") { entry = structuredClone(this.products[id] ?? {}); file = this.files[id] ?? path.join(this.dir, "products", `${id}.json`); schema = this.schemas.product; }
    else if (registry === "rules") { entry = structuredClone(this.rulesEntry); file = path.join(this.dir, "rules.json"); schema = this.schemas.rules; }
    else if (registry === "owner") { entry = structuredClone(this.owner); file = path.join(this.dir, "owner", "owner.json"); schema = this.schemas.owner; }
    else throw new Error(`unknown registry ${registry}`);
    for (const [p, v] of Object.entries(set)) { const keys = p.split("."), last = keys.pop(); let o = entry; for (const k of keys) o = o[k] ??= {}; o[last] = v; }
    if (rule) { const i = entry.rules.findIndex(r => r.id === rule.id); if (i >= 0) entry.rules[i] = rule; else entry.rules.push(rule); }
    entry.version = (entry.version ?? 0) + 1; entry.lineage = [...(entry.lineage ?? []), { version: entry.version, at, by, why }];
    const bad = [...validate(entry, schema), ...(registry === "product" ? this.#evidence(entry) : [])];
    if (bad.length) throw new Error(`not a valid ${registry} entry: ${bad.slice(0, 3).join("; ")}`);
    writeFileSync(file, JSON.stringify(entry, null, 2) + "\n"); this.load();
    return entry.version;
  }
}
