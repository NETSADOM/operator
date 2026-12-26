// Shared basics: environment, ids, time. No dependencies.
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const ROOT = fileURLToPath(new URL("../", import.meta.url));
export const env = { ...process.env };
const load = file => { if (existsSync(file)) for (const l of readFileSync(file, "utf8").split(/\r?\n/)) { const i = l.indexOf("="); if (i > 0 && !l.startsWith("#")) env[l.slice(0, i).trim()] ??= l.slice(i + 1).trim(); } };
load(path.join(ROOT, ".env"));
if (env.ENV_FILE) load(path.resolve(ROOT, env.ENV_FILE));

export const HARNESS_REPO = path.resolve(ROOT, env.HARNESS_REPO ?? "evidence/week2");
export const sha = s => createHash("sha256").update(String(s)).digest("hex").slice(0, 16);
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const H = 3600e3, DAY = 24 * H;
export const iso = t => new Date(t).toISOString().slice(0, 16) + "Z";
export const ms = t => typeof t === "number" ? t : Date.parse(t);
export const tokens = s => Math.ceil(String(s ?? "").length / 4);
export const read = f => readFileSync(path.isAbsolute(f) ? f : path.join(ROOT, f), "utf8");
export const readJSON = f => JSON.parse(read(f));
