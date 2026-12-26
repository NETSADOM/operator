"""Writes interim-tamagn/world/**, checks it with the Sim Hours skills, and packs the upload zip.

    python interim-tamagn/build.py [SKILLS_DIR]      # default: ../../Agent

The skills' checkers read the older world format (kind/params), so each check runs on a converted copy.
"""
import json, os, subprocess, sys, tempfile, zipfile
from pathlib import Path
import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from world_def import WORLD, DESCRIPTION
from scenario_defs import S

SKILLS = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parent.parent / "Agent"
OUT = HERE / "world"


class D(yaml.SafeDumper):
    def ignore_aliases(self, data): return True


D.add_representer(str, lambda d, s: d.represent_scalar("tag:yaml.org,2002:str", s, style="|" if "\n" in s else '"' if s[:1].isdigit() else None))
dump = lambda x: yaml.dump(x, Dumper=D, sort_keys=False, allow_unicode=True, width=180)
SEALED = "# SEALED. Never paste into chat, a PR or an issue, and keep it out of a public repository.\n"

world = {**{k: WORLD[k] for k in ("id", "version", "domain", "title")}, "description": DESCRIPTION, "components": WORLD["components"], "connectors": WORLD["connectors"]}
files = {"world.yaml": dump(world)}
for sid, (pub, seal, rub) in S.items():
    files[f"scenarios/{sid}/scenario.yaml"] = dump(pub)
    files[f"scenarios/{sid}/sealed.yaml"] = SEALED + dump(seal)
    files[f"scenarios/{sid}/rubric.yaml"] = SEALED + dump(rub)
for name, text in files.items():
    p = OUT / name
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8", newline="\n")

# The same world in the older format, for the offline checkers only.
kinds = {}
comps = []
for c in WORLD["components"]:
    if c["use"].startswith("builtin/"):
        comps.append({"id": c["id"], "kind": c["use"].split("/")[1].split("@")[0], "title": c["title"], "fidelity": "simulated", "ports": c["ports"], "params": c["props"]})
    else:  # a published component: stand in with a plain service that has its port
        comps.append({"id": c["id"], "kind": "service", "title": c["title"], "fidelity": "simulated", "ports": [{"id": "usage_in", "direction": "in"}], "params": {"card": {"purpose": c["title"]}}})
end = lambda s: dict(zip(("component_id", "port_id"), s.split(".")))
old = {"id": WORLD["id"].split("/")[1], "version": WORLD["version"], "title": WORLD["title"], "components": comps, "connectors": [{**l, "from": end(l["from"]), "to": end(l["to"])} for l in WORLD["connectors"]]}
bad = 0
env = {**os.environ, "PYTHONIOENCODING": "utf-8"}


def run(name, script, folder):
    global bad
    r = subprocess.run([sys.executable, str(SKILLS / script), str(folder)], capture_output=True, text=True, encoding="utf-8", env=env)
    lines = [l for l in r.stdout.splitlines() if l.startswith(("error", "warning")) or " error(s)" in l]
    print(f"[{name}] exit {r.returncode}", *lines, r.stderr[-600:], sep="\n  ")
    bad += r.returncode != 0


# What the skills' checkers leave to the engine: job, rule and drafter references inside the world.
ids = {c["id"] for c in comps}
for c in comps:
    p = c["params"]
    refs = [j.get("store") or j.get("provider") for j in p.get("jobs", [])] + [r["enqueue"]["store"] for r in p.get("rules", [])] + p.get("sources", []) + ([p["inbound"]["to"]] if "inbound" in p else [])
    for r in refs:
        if r not in ids:
            print("bad reference", c["id"], r); bad += 1
with tempfile.TemporaryDirectory() as tmp:
    w = Path(tmp) / "w"; w.mkdir()
    (w / "world.yaml").write_text(dump(old), encoding="utf-8")
    run("world", "simhours-world-author/scripts/check.py", w)
    for sid, (pub, seal, rub) in S.items():
        d = Path(tmp) / sid; d.mkdir()
        (d / "world.yaml").write_text(dump(old), encoding="utf-8")
        (d / "scenario.yaml").write_text(dump({**pub, "world": {"id": old["id"], "version": old["version"]}}), encoding="utf-8")
        (d / "sealed.yaml").write_text(dump(seal), encoding="utf-8")
        (d / "rubric.yaml").write_text(dump(rub), encoding="utf-8")
        run(sid, "simhours-scenario-author/scripts/check.py", d)
if bad:
    sys.exit(f"{bad} check(s) failed; nothing packed")
z = HERE / "tamagn-delivery-upload.zip"
with zipfile.ZipFile(z, "w", zipfile.ZIP_DEFLATED) as f:
    for name, text in files.items():
        f.writestr(name, text)
print(len(comps), "components,", len(WORLD["connectors"]), "connectors,", len(S), "scenarios ->", z, z.stat().st_size, "bytes")
