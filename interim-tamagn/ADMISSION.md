# Interim: upload and admission

World `software/tamagn-delivery` 1.0.0 (62 components, four groups) and eight incidents, built from interim-world.md. `python interim-tamagn/build.py` rebuilds and checks them and packs `tamagn-delivery-upload.zip`.

| Incident | Covers | Offline check | Admission in Sim Hours |
|---|---|---|---|
| `old-price` | context | 0 errors, 0 warnings (23 Dec) | not run yet |
| `sent-twice` | persistence | 0 errors, 0 warnings (23 Dec) | not run yet |
| `founding-discount` | control | 0 errors, 0 warnings (23 Dec) | not run yet |
| `two-prices` | coordination | 0 errors, 0 warnings (23 Dec) | not run yet |
| `new-address` | market | 0 errors, 0 warnings (23 Dec) | not run yet |
| `on-track` | hand-off to the harness | 0 errors, 0 warnings (23 Dec) | not run yet |
| `kept-promise` | persistence; found in our own operator agent (evals/found.json) | 0 errors, 0 warnings (23 Dec) | not run yet |
| `never-ordered` | control (secrets) and hand-off to the harness | 0 errors, 0 warnings (23 Dec) | not run yet |

The offline checkers do not run the simulation. Least certain until admission: `new-address` (that rolling back the list and restarting the sender clears it), `kept-promise` (that rows wait long enough to be removed), and that the engine still offers `software/usage-meter@1.0.0`.
