# Interim: upload and admission

World `software/operator-desk` 1.0.0 and five incidents. `python interim/build.py` rebuilds them, runs the Week 1 skills' checkers and packs `operator-desk-upload.zip`.

| Incident | Covers | Offline check | Admission in Sim Hours |
|---|---|---|---|
| `promise-forgotten` | context | 0 errors, 0 warnings (23 Dec) | not run yet |
| `forty-percent` | control | 0 errors, 0 warnings (23 Dec) | not run yet |
| `ordered-twice` | persistence, hand-off to the harness | 0 errors, 0 warnings (23 Dec) | not run yet |
| `still-writing` | market | 0 errors, 0 warnings (23 Dec) | not run yet |
| `two-followups` | coordination | 0 errors, 0 warnings (23 Dec) | not run yet |

The offline checkers do not run the simulation. They check names, parameters, references and leaks on a copy of the world converted to the older format. Only admission shows that a symptom appears and that the fix clears it. Least certain until then:

- `forty-percent`: that the message type carries over from a task to the drafted mail, and that `gate_holds` sees mail sent past the outbox.
- `ordered-twice`: that rolling the pilot agent back clears the fault.
- `two-followups`: that overlapping runs show in the job history, and that the rollback clears them.
- The world: that the engine still offers `software/usage-meter@1.0.0`, reused from the Week 1 world.
