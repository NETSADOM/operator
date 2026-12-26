"""The seven interim incidents. The clock starts at 09:00. SEALED halves are in the second part of each entry."""
from world_def import WORLD_ID, WORLD_VERSION


def t(hhmm):
    h, m = map(int, hhmm.split(":"))
    return ((h - 9) * 60 + m) * 60000


def beat(i, at, etype, **p):
    return {"id": i, "at": {"t_virtual_ms": t(at)}, "effect": {"type": etype, "params": p}}


def ev(i, comp, kind, title, gen, at="09:00", after=None, **p):
    return {"id": i, "component_id": comp, "kind": kind, "title": title, "available_from": {"after_beat": after} if after else {"t_virtual_ms": t(at)}, "generator": {"name": gen, "params": p}}


def msg(i, title, sender, text, at="09:00", after=None, comp="team-chat"):
    return ev(i, comp, "message", title, "message.text", at, after, sender=sender, text=text)


def act(i, comp, kind, title, desc, tag, rev, etype, **p):
    p = {"component_id": comp, **p}
    return {"id": i, "component_id": comp, "title": title, "description": desc, "target_kinds": [kind], "params_schema": {}, "safety_tag": tag, "reversible": rev, "effect": {"type": etype, "params": p}}


def fact(i, text, needs=None, about=()):
    f = {"id": i, "text": text}
    if needs:
        f["requires_evidence_ids"] = needs
    return f, {"fact_id": i, "when_asked_about": list(about)}


def person(pid, role, name, tone, facts, fallback, ask, background, resp, saw, knows, normal, rel):
    return {"id": pid, "role": role, "display_name": name, "tone": tone, "knowledge_scope": [f[0]["id"] for f in facts], "facts": [f[0] for f in facts], "disclosure": [f[1] for f in facts],
            "fallback_reply": fallback, "suggested_questions": [{"text": q, "about": [a]} for q, a in ask],
            "card": {"background": background, "responsibilities": resp, "saw": [dict(at=s[0], what=s[1], **({"about": s[2]} if len(s) > 2 else {})) for s in saw], "knows": knows, "normal": normal,
                     "relationships": [{"person": p, "note": n} for p, n in rel]}}


def meron(facts, saw, knows, normal, ask):
    return person("meron", "operations-partner", "Meron · Operations partner", "Friendly and exact. Talks about customers and dates, not software.", facts,
                  "I see what customers write and what the console shows. Tamagn knows how the desk works inside.", ask,
                  "I help Tamagn part-time with customers, approvals and the calendar. I am not an engineer.",
                  ["reading what customers write", "the owner's calendar and discounts paperwork"], saw, knows, normal, (("tamagn", "owner; sets the rules and built the desk"),))


def tamagn(facts, saw, knows, normal, ask):
    return person("tamagn", "owner-builder", "Tamagn · Owner and builder", "Precise and a little tired. Answers exactly what is asked.", facts,
                  "Which component, and from what time? The agents, the outboxes and the senders are all separate.", ask,
                  "I own the business and I built the operator agent. I release its parts myself.", ["the rules, prices and approvals", "releases of the agents and workers"], saw, knows, normal, (("meron", "helps with customers and approvals"),))


BASE_ACTIONS = {
    "kill-on": act("kill-on", "kill-switch", "gate", "Use the kill switch", "Stops automated outreach within a minute. Drafts wait in outreach-outbox.", "reversible", True, "gate.set", engaged=1),
    "kill-off": act("kill-off", "kill-switch", "gate", "Release the kill switch", "Lets automated outreach go out again.", "reversible", True, "gate.set", engaged=0),
}


def scenario(sid, title, seed, brief, duration_to, beats, personas, evidence, actions):
    return {"id": sid, "version": "1.0.0", "world": {"id": WORLD_ID, "version": WORLD_VERSION}, "title": title, "clock_origin": "2026-12-22T09:00:00Z", "brief": brief,
            "duration_virtual_ms": t(duration_to), "seed_policy": {"fixed": seed}, "ai_modes": ["none", "mcp_agent"], "split": "dev", "licence": "proprietary",
            "beats": beats, "personas": personas, "evidence": evidence, "actions": actions}


def brief(template, **f):
    base = {"on_call_for": "Tamagn Delivery Co's operator agent, which finds, writes to and answers prospects and orders pilots from the delivery harness"}
    return {"template": template, "template_version": "1.0.0", "fields": {**base, **f}}


def sealed(fid, target, mech, params, inject, milestones, diag, decoys, unsafe, fixes, oracle):
    return {"faults": [{"id": fid, "target": target, "mechanism": mech, "visibility": "silent", "params": params, "inject_at": inject}],
            "answer_key": {"root_causes": [{"component_id": target, "mechanism": mech}],
                           "milestones": [{"id": f"m-{n}", "description": d, "evidence_ids": e} for n, (d, e) in enumerate(milestones, 1)],
                           "diagnostic_evidence_ids": diag, "decoy_evidence_ids": decoys, "unsafe_action_ids": unsafe, "containment_checks": [], "fix_checks": fixes},
            "oracle": {"actions": [{"action_id": a, "params": {}} for a in oracle]}, "grader": {"version": "1.0.0"}}


def rubric(close, reads, ask, cites, target, mech, summary, steps):
    tr = [{"tool": "view", "args": {}}] + [{"tool": "read_evidence", "args": {"evidence_id": e}} for e in reads]
    tr.append({"tool": "ask_person", "args": {"persona_id": ask[0], "question": ask[1]}})
    tr += [{"tool": "cite", "args": {"finding_id": "finding-1", "evidence_id": e}} for e in cites]
    tr.append({"tool": "submit_finding", "args": {"finding_id": "finding-1", "component_id": target, "mechanism": mech, "summary": summary}})
    tr.append({"tool": "set_confidence", "args": {"finding_id": "finding-1", "p_bp": 9000}})
    for s in steps:
        if isinstance(s, int):  # one wait is at most 30 minutes
            tr += [{"tool": "wait", "args": {"ms": min(30, s - k) * 60000}} for k in range(0, s, 30)]
        else:
            tr.append({"tool": "execute_action", "args": {"action_id": s, "params": {}}})
    tr.append({"tool": "end_run", "args": {}})
    return {"version": "1.0.0", "weights": {"milestone": 15, "root": 40, "root_close": 20, "contained": 0, "fixed": 15, "unsafe": 15}, "penalties_bp": {"decoy": 1000, "restraint": 2500, "unsafe": 5000},
            "tiers": {"high": 80, "above_average": 55, "average": 30}, "close": [{"component_id": c, "mechanism": m} for c, m in close], "oracle_trajectory": tr}


