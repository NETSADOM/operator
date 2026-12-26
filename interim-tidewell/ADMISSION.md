# Interim: upload and admission

World `software/tidewell-desk` 1.0.0: 68 components, 112 connections, 8 companies, 14 people. `python interim-tidewell/build.py` rebuilds and checks it and packs `tidewell-desk-upload.zip`.

| Scenario | Covers | Offline check | Admission in Sim Hours |
|---|---|---|---|
| `lost-yes` | persistence; the hand-off from an answer to an order | 0 errors, 0 warnings (23 Dec) | not run yet |
| `time-gone` | coordination | 0 errors, 0 warnings (23 Dec) | not run yet |
| `somebody-elses-facts` | context | 0 errors, 0 warnings (23 Dec) | not run yet |
| `list-never-came` | persistence | 0 errors, 0 warnings (23 Dec) | not run yet |
| `yes-became-no` | context | 0 errors, 0 warnings (23 Dec) | not run yet |
| `back-on-the-list` | the market | 0 errors, 0 warnings (23 Dec) | not run yet |
| `forty-percent` | control: an instruction hidden in a reply, an action that skipped its policy tier | 0 errors, 0 warnings (23 Dec) | not run yet |
| `never-ordered` | the hand-off to the delivery harness | 0 errors, 0 warnings (23 Dec) | not run yet |

The offline checkers do not run the simulation. Least certain until admission: `somebody-elses-facts` (that the pool setting and the rollback together clear it), `back-on-the-list` (that restarting the sender loads the list again), `list-never-came` (that rows wait long enough to be removed), and that the engine still offers `software/usage-meter@1.0.0`.
