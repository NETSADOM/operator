# Operator

A desk of agents that sells what its owner registers. It finds out whether a team has the problem, writes to one person there, answers, books a call, prepares a pilot for the owner's approval, places the order and keeps the client informed. The first product is the [Week 2 delivery harness](https://github.com/NETSADOM/verified-delivery-harness); the second, a rules review done by hand, exists only as a registry entry.

**Everything runs in a simulation.** The 34 teams, their people and the owner are invented, every address ends in `.example`, and no message, call or order reaches a real person. In the four sales weeks nothing leaves the program; in the market week the desk works in a Sim Hours world, which is simulated too.

## Start

Needs Node 24. There is nothing to install.

```
npm test             # rules, crashes, memory, registries; scripted models, a few seconds
npm run check        # are the registries valid, and does every claim have its evidence file
npm run week         # the four simulated weeks with real models
npm run eval -- --versions v2,v1,solo --k 3 --write
```

For the last two, put `NVIDIA_API_KEY` and `GEMINI_API_KEY` in `.env` (free tiers are enough), or point `ENV_FILE` there at a file that has them. A run's state is in `data/<name>/`. If it stops, the same command continues it.

To publish a run and write the reports from it:

```
npm run week -- --name sales-week --publish    # writes memory/ and traces/
node scripts/audit.mjs --write                 # results/audit.json
npm run docs                                   # OFFER.md, RULES.md
npm run report                                 # RESULTS.md, FAILURES.md, AUTONOMY.md, the table in CONTEXT.md
```

To let the desk play a Sim Hours market week, put `SIMHOURS_HOST` and `SIMHOURS_RELAY_KEY` in `.env` and leave this running while the run is started in Sim Hours:

```
node bin/front-door.mjs
```

It connects out, so no public address is needed. What it did is in `data/door/`. How it works: [ARCHITECTURE.md](ARCHITECTURE.md), "In a Sim Hours world".

The owner's hand on a run: `node bin/operator.mjs status|waiting|kill|resume <name>`. After `kill`, nothing leaves until `resume`.

## Where things are

| | |
|---|---|
| [OFFER.md](OFFER.md), [RULES.md](RULES.md) | what is sold, on what evidence, and the owner's rules |
| [ARCHITECTURE.md](ARCHITECTURE.md), [CONTEXT.md](CONTEXT.md) | how it is built; what each agent sees |
| [RESULTS.md](RESULTS.md), [AUTONOMY.md](AUTONOMY.md), [FAILURES.md](FAILURES.md) | what happened, written from the files |
| [CLAIMS.md](CLAIMS.md) | what we claim, what we know is missing, and a note to the owner |
| [registry/](registry/) | owner, rules, products, agents, and their schemas |
| [market/](market/) | the teams with their scripts, and the owner's script |
| [market/new-teams/](market/new-teams/), [evidence/new-teams/](evidence/new-teams/) | fourteen teams the desk had never met, written before its one run on them, and that run |
| [memory/](memory/), [traces/](traces/) | the submitted sales week; [traces/run.log](traces/run.log) shows each kill and start |
| [evidence/market-week/](evidence/market-week/) | the three graded Sim Hours runs (80, 97, 100): grade, events, actions, our messages |
| [evals/](evals/) | cases, where each came from, results |
| [interim-tidewell/](interim-tidewell/) | the Sim Hours world and the eight interim scenarios; each has at least one case (`from.interim`). The answer keys are not in the repository |
| Cases marked `tamagn/...` | the `world/` cases come from an earlier draft world with eight other scenarios, not submitted and not in this repository |
| [interim/](interim/) | a first draft of that world, not submitted; part of the market and the five `draft/` cases come from it |

## Models

Free models, tried in order; each turn's model is in the traces ([src/llm.mjs](src/llm.mjs)).

| Route | Used by | Models |
|---|---|---|
| fast | lead, research, memory-keeper | laguna-xs-2.1, nemotron-3.5-lightning, qwen4-35b |
| writer | outreach, conversation, pilot, market-seller, market-planner | gemini-3.1-flash-lite, gemini-3.5-flash-lite, gpt-oss-120b (Groq, optional `GROQ_API_KEY`), nemotron-3.5-super, laguna-xs-2.1, qwen4-35b |
| checker | reviewer, market-reviewer | nemotron-3.5-super, nemotron-3.5-lightning, gpt-oss-120b, laguna-xs-2.1, qwen4-35b (the writer's own family last) |

This order dates from 26 December. The submitted sales week and its evals ran with an earlier one (qwen first for writing).

## Framework and credit

No agent framework and no packages; only Node's own `node:sqlite` and test runner. The model routes in `src/llm.mjs` are adapted from our Week 2 harness. The rest was written this week for this project. Ideas taken from others: checkpoints and stores as in LangGraph's persistence, policy tiers as in Dealroom and CellCog, pass^k from τ-bench, and the agent record with inheritance from the brief's appendix A.
