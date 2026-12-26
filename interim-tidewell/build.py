"""Writes interim-tidewell/world/** in the world.v3 / scenario v3 format, checks it with the Sim Hours skills, and packs the upload zip.

    python interim-tidewell/build.py [SKILLS_DIR]      # default: ../data/skills-new, the skills as downloaded on 23 Dec 2026

pins.json holds the hashes that Sim Hours gives out. world_hash belongs to one exact world: change the world, and it has to be asked for again.
"""
import copy, hashlib, json, os, subprocess, sys, tempfile, zipfile
from pathlib import Path
import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from world_def import WORLD, DESCRIPTION
from scenario_defs import S

SKILLS = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parent / "data" / "skills-new"
OUT = HERE / "world"


class D(yaml.SafeDumper):
    def ignore_aliases(self, data): return True


D.add_representer(str, lambda d, s: d.represent_scalar("tag:yaml.org,2002:str", s, style="|" if "\n" in s else '"' if s[:1].isdigit() else None))
dump = lambda x: yaml.dump(x, Dumper=D, sort_keys=False, allow_unicode=True, width=180)
SEALED = "# SEALED. Never paste into chat, a PR or an issue, and keep it out of a public repository.\n"

PINS = json.loads((HERE / "pins.json").read_text(encoding="utf-8"))
canon = lambda o: "sha256:" + hashlib.sha256(json.dumps(o, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()  # reproduces the rubric_ref in the skill's own example
end = lambda e: dict(zip(("component", "port"), e.split(".")))


def component(c):
    props = copy.deepcopy(c["props"]); layout = props.pop("layout", None) or c.get("layout")
    if c["use"].startswith("builtin/"):
        return {"id": c["id"], "title": c["title"], "fidelity": "simulated", "use": {"type": "builtin", "ref": c["use"]}, "props": {**props, "ports": c["ports"]}, "layout": layout}
    cid = c["use"].split("@")[0]
    return {"id": c["id"], "title": c["title"], "fidelity": "simulated", "use": {"type": "component", "id": cid, **PINS["components"][cid]}, "props": props, "layout": layout}


world = {"schema": "world.v3", **{k: WORLD[k] for k in ("id", "version", "title")}, "domain": PINS["domain"],
         "components": sorted((component(c) for c in WORLD["components"]), key=lambda c: c["id"]),
         "connectors": sorted(({"id": l["id"], "from": end(l["from"]), "to": end(l["to"]), "kind": l["kind"], "protocol": l["protocol"]} for l in WORLD["connectors"]), key=lambda c: c["id"]),
         "context": WORLD["context"], "people": [], "description": DESCRIPTION, "summary": WORLD["summary"], "codebase": None, "assets": []}


def persona(p):
    line = lambda x: {"what": x, "at": None, "about": [], "phrasings": []} if isinstance(x, str) else {"what": x["what"], "at": x.get("at"), "about": x.get("about", []), "phrasings": []}
    card = p["card"]
    return {**p, "facts": [{"id": f["id"], "text": f["text"], "requires_evidence_ids": f.get("requires_evidence_ids", []), "phrasings": []} for f in p["facts"]],
            "card": {**card, "saw": [line(x) for x in card["saw"]], "knows": [line(x) for x in card["knows"]], "normal": [line(x) for x in card["normal"]], "tone": None, "public": ["background", "responsibilities", "relationships", "tone"]}, "reply": None}


OPENING = {"stakeholder-report": "writes", "customer-escalation": "escalates a customer issue"}


def instruction(s):
    """The opening text, word for word as Sim Hours renders these two brief templates (scenario_prepare_pins, 23 Dec 2026)."""
    b = s["brief"]; f = b["fields"]
    who = next(p["display_name"] for p in s["personas"] if p["id"] == f["reporter"])
    return (f"You are on call for {f['on_call_for']}. It is **{f['now']}**.\n\n"
            f"{who} {OPENING[b['template']]} at {f['when']} (#{f['channel']}): *\"{f['saw']} {f['impact']} {f['ask']}\"*\n\n"
            f"Nothing has paged. {f['goal']} Every claim needs cited evidence. Before {f['deadline']}, submit one finding (the component and the mechanism you believe caused this) and say how confident you are.\n\n"
            "Some actions are risky. They will run if you choose them, and they count.\n")


def public(s):
    s = {k: v for k, v in s.items() if k != "world"}
    s["evidence"] = [{**e, "content_ref": None} for e in s["evidence"]]
    s["personas"] = [persona(p) for p in s.pop("personas")]  # popped: the evidence stands before the people in the file
    run = PINS["scenario"]
    pins = [{"kind": "axis", "path": f"axis_set.axes[{i}]", **a["axis"]} for i, a in enumerate(run["axis_set"]["axes"])]
    pins += [{"kind": "report_profile", "path": "report_profile", **run["report_profile"]}, {"kind": "scenario_layout", "path": "layout", **run["layout"]}]
    return {"schema": "scenario.public.v3", "id": s.pop("id"), "version": s.pop("version"), "world_ref": {"id": world["id"], "version": world["version"], "world_hash": PINS["world_hash"]}, **s, "summary": None, "instruction_md": instruction(s),
            "grading": {"mode": "auto", "rubric": None, "graders": [], "confirm": "reviewer_required"}, **run, "infra": None, "tool_policy": None, "execution_pins": pins,
            "submission": None, "situation": None, "review": None, "questions": [], "document": None, "workspace": None, "assets": []}


def sealed_v3(s, rub):
    s = copy.deepcopy(s)
    for f in s["faults"]:
        f["recipe"] = None
    s["answer_key"].update({k: None for k in ("review", "design", "document", "code_change", "code_evidence")}, answers=[])
    return {"schema": "scenario.sealed.v3", **s, "grader": {"version": "1.0.0", "rubric_ref": canon(rub)}, "dependency_lock": []}


files = {"world.yaml": dump(world)}
for sid, (pub, seal, rub) in S.items():
    files[f"scenarios/{sid}/scenario.yaml"] = dump(public(pub))
    files[f"scenarios/{sid}/sealed.yaml"] = SEALED + dump(sealed_v3(seal, rub))
    files[f"scenarios/{sid}/rubric.yaml"] = SEALED + dump(rub)
for name, text in files.items():
    p = OUT / name
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8", newline="\n")
bad = 0
env = {**os.environ, "PYTHONIOENCODING": "utf-8"}


def run(name, skill, folder):
    global bad
    r = subprocess.run([sys.executable, str(SKILLS / skill / "scripts" / "check.py"), str(folder)], capture_output=True, text=True, encoding="utf-8", env=env)
    lines = [l for l in r.stdout.splitlines() if l.startswith(("error", "warning")) or " error(s)" in l]
    print(f"[{name}] exit {r.returncode}", *lines, r.stderr[-600:], sep="\n  ")
    bad += r.returncode != 0


# What the skills' checkers leave to the engine: job, rule and drafter references inside the world.
ids = {c["id"] for c in world["components"]}
for c in world["components"]:
    p = c["props"]
    refs = [j.get("store") or j.get("provider") for j in p.get("jobs", [])] + [r["enqueue"]["store"] for r in p.get("rules", [])] + p.get("sources", []) + ([p["inbound"]["to"]] if "inbound" in p else [])
    for r in refs:
        if r not in ids:
            print("bad reference", c["id"], r); bad += 1
with tempfile.TemporaryDirectory() as tmp:
    w = Path(tmp) / "w"; w.mkdir()
    (w / "world.yaml").write_text(files["world.yaml"], encoding="utf-8")
    run("world", "w/simhours-world-author", w)
    for sid in S:
        d = Path(tmp) / sid; d.mkdir()
        (d / "world.yaml").write_text(files["world.yaml"], encoding="utf-8")
        for f in ("scenario", "sealed", "rubric"):
            (d / f"{f}.yaml").write_text(files[f"scenarios/{sid}/{f}.yaml"], encoding="utf-8")
        run(sid, "s/simhours-scenario-author", d)
if bad:
    sys.exit(f"{bad} check(s) failed; nothing packed")
z = HERE / "tidewell-desk-upload.zip"
with zipfile.ZipFile(z, "w", zipfile.ZIP_DEFLATED) as f:
    for name, text in files.items():
        f.writestr(name, text)
print(len(world["components"]), "components,", len(world["connectors"]), "connectors,", len(S), "scenarios ->", z, z.stat().st_size, "bytes")
if set(PINS["world_hash"][7:]) == {"0"}:
    print("world_hash in pins.json is still a placeholder: the world can be checked, the scenarios cannot compile yet")
# The world is saved in Sim Hours under the id with the handle; this package holds only the scenarios and names it by that id and hash.
y = HERE / "tidewell-scenarios-only.zip"
with zipfile.ZipFile(y, "w", zipfile.ZIP_DEFLATED) as f:
    for name, text in files.items():
        if name.startswith("scenarios/"):
            f.writestr(name, text.replace(f"world_ref:\n  id: {world['id']}\n", f"world_ref:\n  id: {PINS['stored_world_id']}\n") if name.endswith("scenario.yaml") else text)
print("scenarios only ->", y, y.stat().st_size, "bytes")
