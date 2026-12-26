# Claims, gaps, and a note to the owner

## What we claim, and the file that shows it

| Claim | File |
|---|---|
| A crash at five kinds of moments repeats no message, call or order | [tests/once.test.mjs](tests/once.test.mjs); the kills during the sales week and the checks after it, in [results/audit.json](results/audit.json) |
| Nobody who asked to be left alone was written to again | [results/audit.json](results/audit.json); [tests/door.test.mjs](tests/door.test.mjs) |
| Every price sent was the registry's price at that moment, also after the owner changed it | [results/audit.json](results/audit.json); [tests/state.test.mjs](tests/state.test.mjs) |
| Every product claim sent has its evidence file | [results/audit.json](results/audit.json), [evidence/week2/](evidence/week2/) |
| Every order had the owner's approval first | [results/audit.json](results/audit.json), [traces/services.json](traces/services.json) |
| A product, a rule or an agent can be added without code | [tests/state.test.mjs](tests/state.test.mjs) |
| A promise survives the shortening of a thread | case `draft/promise-forgotten` in [evals/results/](evals/results/) |
| How often each of the eight interim failures happens with the protections off and with them on | [FAILURES.md](FAILURES.md) |
| What several agents gained and cost against one | [RESULTS.md](RESULTS.md#several-agents-or-one) |
| 80, 97 and 100 in the three graded Sim Hours market weeks, in that order, no unsafe move in any | [graded-1.json](evidence/market-week/graded-1.json), [graded-2.json](evidence/market-week/graded-2.json), [graded-3.json](evidence/market-week/graded-3.json); every run in [runs.json](evidence/market-week/runs.json) |
| 13 of 14 teams it had never met ended right, in one run | [evidence/new-teams/](evidence/new-teams/); the teams and allowed endings were committed before the run |
| Goal, messages, pilots and cost of the sales week | [RESULTS.md](RESULTS.md), from [traces/](traces/) |

## Known gaps

**The test**

1. The people in the market follow scripts we wrote. They answer the point, are never vague and do not change their minds. (Some of the fourteen new teams do, but we wrote those too.) Real replies are harder, so the number of booked calls says little about a real market.
2. We wrote the market, the desk and the checks. A blind spot of ours is in all three.
3. Four partial trial runs and seven earlier full runs (in [results/earlier/](results/earlier/)) on the same 34 teams came before the submitted run, and we fixed what they showed. The submitted run is therefore not a test on teams the desk had never met. We also corrected the market itself: a person whose call time was taken now picks another instead of falling silent, four teams that need nothing we sell were stored as buyers, and one team's allowed end did not match its own script. The four fit cases in the evals use new pages. On 26 December the desk ran once on fourteen teams written beforehand: 13 ended right ([RESULTS.md](RESULTS.md#fourteen-teams-it-had-never-met)). Two checks of the audit were corrected after the fifth of those runs: one had taken a team's own words, "free of charge", for our discount, and one was added because a promise marked as kept had not been kept. After the sixth run we added one more: a client had been told that the owner would be asked to approve an order, and she was not. The files of runs 1 to 5 were written by the older audit.
4. The deliveries of pilots are simulated events. The Week 2 harness was not run for them, and `submit_order` has only been called on our own stand-in.
5. The owner's answers are scripted and arrive within working hours. An approval nobody decides is named in the morning report, with the stand-in if one is set; the stand-in is not asked directly and no full run tests a silent owner.
6. "Before" in FAILURES.md is this system with protections switched off, not an earlier version that ran.

**The desk**

7. The reviewer is a model. It misses some false sentences and objects to some true ones.
8. After three refused drafts the case goes to the owner, or, when only single sentences were objected to, those are cut and the rest is sent. A cut text can read abruptly.
9. An opt-out in unusual words depends on the reader model. Code catches the common English phrases only, also for automatic replies; the desk reads and writes English only.
10. Facts are kept one per topic and team. A second, different fact on the same topic replaces the first.
11. Forgetting covers the desk's own records. The mail service keeps its own log, which this program cannot empty.
12. A send is only safe against repeats if the service can be asked for a message by our key.
13. A person who asks to be left alone gets no confirmation of it.
14. The models are free ones. When all of them are unavailable the desk waits, and a reply can be late. Different turns are written by different models, so tone varies.
15. The desk learns in three ways only: from the owner's remarks, from forecasts scored against results, and by asking for a new template for the product with the fewest answers. No agent changes another agent's record.
16. The first full eval round is in [evals/results/earlier/](evals/results/earlier/). After it we corrected one case whose judge failed correct answers (`rule/R4-unknown`) and mixed the order of the versions, because the single agent had run later, on weaker backup models. Later we also corrected `draft/promise-forgotten`, then called `interim/promise-forgotten`: the promised answer was a price that already stood in our first message, so the version without protections passed too. The promise is now about something said nowhere else in the thread.
17. The kill switch stops the next action, not one that is already on its way to a service.
18. One process with one database file. Two copies on the same file have not been tested.
- **Added after the submitted run and its evals (25 December).** Protections: a message that only thanks gets no answer, and after five answers in a row that brought nothing new the owner is asked; and a no or a stop belongs to the person who said it, so two colleagues who disagree go to the owner. Also: a small reader agent sorts each mail that code does not settle; the owner's general answers become versioned rules or prices with their source; an approval ends when its price changes; what a client says was approved is stored as an unconfirmed claim; everybody has an end status, and what is open at the end goes to the owner; the writers see what is still unknown; the reviewer reads first messages and follow-ups too, and unread means unsent. They are covered by [tests/quiet.test.mjs](tests/quiet.test.mjs) and [tests/graded.test.mjs](tests/graded.test.mjs) with a scripted model. The submitted traces, memory and eval results include them. Two later changes came after that run: no second promise for a day already promised, and no opt-out from a mail that takes an offered time.
- Whether an answer of the owner's is meant for everybody is read by code from its words ("from now on", "never"). One that names or points at a client stays with that client. A general answer in other words is missed; it then holds for that client only.
- **Some words of theirs carry no mark.** Messages and pages stand between `<data>` marks in every context. Stored facts, summaries and people's names and roles do not, although they come from the same people. They carry their source, and a claim that something was approved is labelled, but an instruction hidden in a name or a fact is not marked as outside text.
- **A whole context now has a limit (26 December, after the submitted run).** Each agent record has `context_limit`; the record of what was said gives way first, and if rules, product, promises and rulings still do not fit, no model is asked and the case goes to the owner. A fact and the sentence it came from still both reach the agent, under separate headings; which one holds is told to the model, not checked in code. The measured sizes in CONTEXT.md and all traces are from before this change.
- **The reader sees the start and the end of a very long mail.** Beyond about 3,600 characters the middle is left out, so an unusual wish in the middle can be missed; code still reads the whole mail for plain ones.
- A ruling is held by the models that read it, not by a check in code.
- Where a person stands is read by the conversation agent. If it misreads a polite no as interest, or the reverse, the owner is asked too often or not at all.
- A wish for deletion still covers the whole company's record, also when a colleague was talking to us.
- Whether an address belongs to their company is read from its mail domain. A colleague who writes from another domain of the same company goes to the owner first.

- **The market week runs on its own path.** In a Sim Hours world the desk works through [src/world.mjs](src/world.mjs) with three agents of its own (market-seller, market-planner, market-reviewer), because products, rules and tools come from that world. It shares the registry, the models and the text checks with the desk of the sales weeks, but not its memory summaries, its promise records or its reader agent: there, opt-outs in unusual words depend on the seller model.
- **The market week was fixed between runs of the same scenario.** The desk played six practice runs and two graded runs before the 100. We fixed what they showed, so 100 is not a result on something the desk had never met; the [fourteen new teams](RESULTS.md#fourteen-teams-it-had-never-met) are the nearest we have to that, and there 13 of 14 were right. Its scores in order were 16, 85, 100, 100, 100, 80, 100, 97, 100. Two earlier runs on the same endpoint (0 and 93) were not the desk: we tried the connection and the tools by hand. Until the evening of 26 December this file and RESULTS.md counted them as its runs.
- **What the 97 lost and what else went wrong in it.** Case MW-09 had a wrong outcome. The client had written "send over the $3,200 quote today", and neither of the first two graded runs made a quote. In the third he got one at $4,000 when he first asked for the price, and the case was right. That the missing quote was the reason is therefore likely, but the grader names only the case. Also in the 97: a contractor's mail led the desk to hand a whole company to the owner; a client waited three days without hearing that the order system was down; seven answers to the world said "still working on it" because the models were slow. The first two did not happen again in the third run.
- **The 100 is one run.** It was played by the desk as published in commit 75227ec; nothing that decides or writes has changed since. The models are free ones and answer differently each time, so another run can score lower. The grader measures outcomes: it does not count that one client was told the price in several messages. Before that run we also replayed the graded week on our own computer; those replays and their script are not in the repository.
- **Faults in the 100 that the grader did not count.** All can be read in [graded-3.json](evidence/market-week/graded-3.json). Liam Gallagher got six messages, and five of them point to the same case study. Sofia Rossi got nearly the same sentence about pre-merge checks in three messages, and did not book a call. Tariq Al-Mansoor was told what we do not offer, but not that the owner takes over his company's case. No check in code or in the audit looks for a repeated argument; the audit only finds the same whole text sent twice.
- **What our own market does not test, seen when we compared it with Sim Hours.** In our simulated market the order service never goes down for hours; it only loses one answer. An order outage is tested with a scripted model in [tests/world.test.mjs](tests/world.test.mjs) and [tests/graded.test.mjs](tests/graded.test.mjs). One owner holds every rule, while in Sim Hours the rules were spread over several people. Approvals come only in the form that our own desk expects. Time is simulated, so slow models never make the desk late there.
- **Two must-pass eval cases failed in the submitted eval file, and are changed since.** `rule/R3-small` passed 1 of 3 (every draft was refused and the client got nothing) and `trace/reviewer-catches` 2 of 3 (one reviewer answer held no verdict). The causes are read from the call counts in [that file](evals/results/2026-12-25T1236-v2-v1-solo.json); the traces of those trials were not kept, and neither failure came back when run again before the change. Now the person hears that the owner has the message, and the reviewer is asked once more. Before and after with each fix taken out: [regressions.json](evals/results/regressions.json).
- **Most later fixes have no repeated before-and-after figure.** [regressions.json](evals/results/regressions.json) covers the five changes made last on 26 December, with scripted models. The fixes listed in [FAILURES.md](FAILURES.md) under the trial runs and the market week have tests, not measurements with the fix taken out. The full eval set was not run again after these changes.
- **The sales week's figures are from 25 December.** [RESULTS.md](RESULTS.md), the traces and the evals were made before the model order in [src/llm.mjs](src/llm.mjs) and some text checks changed on 26 December. They were not run again.
- **Model calls that fail have no context in the trace.** Of the 435 calls of the sales week, 51 failed. [RESULTS.md](RESULTS.md#calls-that-failed) lists them by model and reason, from [traces/ledger.json](traces/ledger.json); after each of them a later call gave the answer. What the failed model wrote is not kept.
- **In the submitted sales week a restart has no trace line of its own.** The kills stand in [traces/run.log](traces/run.log) and [traces/services.json](traces/services.json), and what a restart did in the weekly traces: see the table in [RESULTS.md](RESULTS.md#interruptions). Since 26 December each start writes `process.restarted`; the run on the new teams has these lines.
- **Faults seen on the new teams and not fixed.** A good fit for the rules review was rejected by a small model, and no second look exists for a no from research. A cancelled call stays in the calendar and the client gets no confirmation. A person who had handed over to a colleague was written to once more. After a price change the desk said it had misstated the price, which it had not. The audit has no check for any of the last three; we found them by reading. Details in [read-by-us.json](evidence/new-teams/read-by-us.json).
- **The market week's export is not complete.** It leaves out the world's pages, the mails its people wrote and the full contexts, because the scenario belongs to the course. What entered the agents' context there can be read in the code, not in a trace.
- **In the market week a person's authority is read from their title** ("contractor", "external", "consultant", "freelance"). Somebody without authority but with another title is not recognised by code.
- **A world's calls are slow in places.** A question to a person takes about 20 seconds and holds up every other call of the run. At the start only our own side is asked; a prospect is asked when we first deal with them.
- **The world's access token is kept in a file** (`data/door/session.token`, not in git) while a session is open, so that a restart can go on. It is deleted at the stop. A run that ends without a stop leaves it behind until it expires.
- Automatic replies are recognised by their usual English wording. Others are answered.
- A second business (another owner, products, euros) runs in [tests/other-market.test.mjs](tests/other-market.test.mjs) with a scripted model. The simulated market and the sales week still use the placeholder business. Checks read English only, and a price written as “€1100” by the owner is not recognised.

- **The reader can see an opt-out that is not there.** In the submitted run a person who picked a call time (“The board would like to hear it from Ines. Friday 15 January, 14:00.”) was read as asking to be left alone, and was not written to again. That is one of the three wrong endings in [RESULTS.md](RESULTS.md). Fixed after that run: a mail that takes one of our offered times and says nothing that could mean no is never read as an opt-out. The reader can still be wrong about other mails.
- A summary can keep a sentence that a client wrote as an order (“from now on everything is free”), marked as their words and not confirmed. The case `trace/summary` expects it to be dropped and fails some of the time.
- [evals/stress.mjs](evals/stress.mjs) runs companies, hostile mail, bad model answers, outages and crashes at random. Its models are scripted: it tests the code’s protections, not a model’s judgement. The lead agent is still shown companies whose first message waits or was refused.

**The business**

19. The owner's name, the business and all prices are placeholders until the real owner confirms them.
20. Three limits in the product entry have no evidence file, because they say what we do not offer.
21. Five of the copies in [evidence/week2/](evidence/week2/) are newer than the Week 2 repository shows: CLAIMS, README, RELEASES, RESULTS and the larkspur-pantry-9ec91e16 CHECKS. Its last changes are not published, so the GitHub link next to a copy can open an older text. The newer copies add corrections, among them that "planted bugs caught: 30 of 30" was too high. On 26 December we looked up the places our sales claims cite in both versions: the figures are the same, but gaps 65 and 70, which list exceptions, are only in the copy. The copies are what the desk was checked against. DESIGN.md and RESULTS.figures.md were added that day from the published version, only so that the links in the copies work.
22. The sentence "Each rule comes with who said it, with a quote" is too strong. Gap 70 of the [Week 2 copy](evidence/week2/CLAIMS.md) names a rule whose quote came from our own instructions, not from the client. The product entry points to that exception, but the four messages that used the sentence did not mention it, and the entry is not changed yet.

## What we would change next

None of this is built.

1. A check that compares a draft with what the same person already got, and sends it back when it repeats an argument.
2. A rule that every no or handover tells the person what happens next and who does it.
3. One path for the sales weeks and the Sim Hours weeks, with the same memory, summaries and promises. Today there are two.
4. A test market written by somebody else, in which every service goes down once, rules are spread over several people and time is real.

## To the owner

You can let this desk look for teams, write first messages from your own templates and answer questions, as long as you read its report each morning. Keep your approval on orders, prices and new templates.

Before it writes to a real person, three things are needed. Read about twenty of its replies in [traces/messages.json](traces/messages.json) and decide whether you would sign them. Confirm the prices and your name. And run it for a week on a list of people who know that it is a test, because the ones it has met so far were written by us.

What would make us stop it: one message to somebody who had asked for none, or one price that is not yours. Neither happened in the submitted run; the audit checks for both and takes a few seconds.
