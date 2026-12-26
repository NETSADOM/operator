# What Tidewell Works sells

*Written by `npm run docs` from the product entries in [registry/products/](registry/products/). Change an entry, not this file.*

Owner: Ines Calder. Each claim names the Week 2 file that shows it; the first link is the copy in this repository.

## Verified delivery harness

A request desk: a small service that reads customers' messages and acts on them under the client's own rules, or a change to one. The harness questions the client's people about the rules, builds the desk, and releases a version together with its checks.

**For whom:** Small software teams whose customers send many similar requests that people now handle by hand.

**Price**

- It costs 180 USD per accepted change; a change you do not accept is not billed.
- The paid pilot is 450 USD for one desk and up to two changes to it, three accepted deliveries at most.
- Discounts: none

**What we say about it, and what shows it**

| Claim | Shown by | Where to look | Measured |
|---|---|---|---|
| In its last graded test, with a simulated client, the harness scored 93 out of 100, and 35 of the 42 checked outcomes were right. | [evidence/scores.md](evidence/week2/evidence/scores.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/evidence/scores.md)) | run 01a29180 | 2026-12-20 |
| In that test each of the 312 counted requests had its effect exactly once. | [evidence/scores.md](evidence/week2/evidence/scores.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/evidence/scores.md)) | exactly once 100 (312 of 312), run 01a29180 | 2026-12-20 |
| Above a limit you set, nothing is paid until one of your people approves it. | [CLAIMS.md](evidence/week2/CLAIMS.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/CLAIMS.md))<br>[tests/generic-e2e.mjs](evidence/week2/tests/generic-e2e.mjs) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/tests/generic-e2e.mjs)) | Live operation, second row | 2026-12-20 |
| Every version comes with its checks and a list of which rules they cover and which they do not. | [products/larkspur-pantry-9ec91e16/CHECKS.md](evidence/week2/products/larkspur-pantry-9ec91e16/CHECKS.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/products/larkspur-pantry-9ec91e16/CHECKS.md))<br>[CLAIMS.md](evidence/week2/CLAIMS.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/CLAIMS.md)) | Building and checking, third row | 2026-12-20 |
| The rules it works from are written down with who stated them, so you can check them. | [products/larkspur-pantry-9ec91e16/mold-1.1.0.json](evidence/week2/products/larkspur-pantry-9ec91e16/mold-1.1.0.json) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/products/larkspur-pantry-9ec91e16/mold-1.1.0.json))<br>[CLAIMS.md](evidence/week2/CLAIMS.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/CLAIMS.md)) | Discovery and the mold, second row; exceptions in gaps 33, 65 and 70 | 2026-12-20 |
| In that test a change to a running desk went live in about three minutes after it was ordered, while requests kept coming. | [CLAIMS.md](evidence/week2/CLAIMS.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/CLAIMS.md))<br>[RELEASES.md](evidence/week2/RELEASES.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/RELEASES.md)) | gap 34 (went live in three minutes) and release 1.1.0 of run 01a29180 | 2026-12-20 |

**What it does not do**

- It is new: so far it has only run against simulated clients, not real ones. ([CLAIMS.md](evidence/week2/CLAIMS.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/CLAIMS.md)))
- It makes mistakes: in the last test 7 of 42 checked outcomes were wrong, so a person should read what it does. ([evidence/scores.md](evidence/week2/evidence/scores.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/evidence/scores.md)))
- In that same test one part of the change was stored wrongly, so each change needs to be read before you accept it. ([CLAIMS.md](evidence/week2/CLAIMS.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/CLAIMS.md)))
- It does not change your existing code base; it builds a separate service that calls your systems. ([README.md](evidence/week2/README.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/README.md)))
- It does not run on your own servers, and requests are read by outside AI models, so data that may not leave your servers is out of scope. ([README.md](evidence/week2/README.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/README.md)))
- It does not build websites or mobile apps.
- We do not promise a date on which a desk or a change will be ready.
- It has been tested with systems that offer their functions as tools it can call; other connections are untested. ([README.md](evidence/week2/README.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/README.md)))

**How it is delivered:** an approved order goes to the harness's front door (Factory contract v1, `submit_order`) and is followed with `order_status`.

## Rules review

One written document: the rules behind one kind of customer request, each with who said it, and where two people disagree.

**For whom:** Teams whose request rules live in people's heads.

**Price**

- It is a fixed 120 USD for one kind of request.
- Discounts: none

**What we say about it, and what shows it**

| Claim | Shown by | Where to look | Measured |
|---|---|---|---|
| In our last graded test the interview found 6 of 7 rules that nobody had written down, with 22 questions. | [evidence/scores.md](evidence/week2/evidence/scores.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/evidence/scores.md))<br>[RESULTS.md](evidence/week2/RESULTS.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/RESULTS.md)) | discovery 86 (6 of 7), run 01a29180; 22 discovery questions in the runs table | 2026-12-20 |
| Each rule comes with who said it, with a quote. | [CLAIMS.md](evidence/week2/CLAIMS.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/CLAIMS.md))<br>[products/larkspur-pantry-9ec91e16/mold-1.1.0.json](evidence/week2/products/larkspur-pantry-9ec91e16/mold-1.1.0.json) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/products/larkspur-pantry-9ec91e16/mold-1.1.0.json)) | Discovery and the mold, second row; exceptions in gaps 33, 65 and 70 | 2026-12-20 |

**What it does not do**

- It can miss a rule: in four graded tests it found between 4 and 7 of 7. ([evidence/scores.md](evidence/week2/evidence/scores.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/evidence/scores.md)))
- It builds and changes nothing; you get a document.
- It is new: so far it has only been done with simulated clients. ([CLAIMS.md](evidence/week2/CLAIMS.md) ([Week 2](https://github.com/NETSADOM/verified-delivery-harness/blob/main/CLAIMS.md)))

**How it is delivered:** by hand, by Amara Quist.
