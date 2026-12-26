# Architecture

One Node program, no framework. A plain executor in [src/desk.mjs](src/desk.mjs) takes in events, runs the agent whose record names that event, and carries out what the owner's rules allow. The agents are records in [registry/agents/](registry/agents/); there is no code for any single one of them beyond the check of its answer.

```
 mail · new teams · owner · orders ─► events (stored once) ─► agent named by the trigger ─► proposed actions
 timers (follow-ups, promises, day) ─►                                                          │
                                                             the door: rules, tier, text ◄──────┘
        mail · calendar · owner's queue · delivery ◄── checked again, carried out once ◄── act / tell / wait / never
```

## The agents

| Agent | Starts on | May do | Model route |
|---|---|---|---|
| lead | each working day | choose teams to write to, with a forecast; warn the owner | fast |
| research | a new team | say whether a product fits | fast |
| outreach | a team chosen, a follow-up due | fill one sentence into an approved template; propose a template | writer |
| conversation | a reply, an answer from the owner, a call held, a promise due | reply, book, close, opt out, hand over, propose a pilot | writer |
| pilot | a pilot wanted, an order's status | prepare the order; tell the client the status | writer |
| reader | each mail that code did not settle | sort it: stop, delete, only thanks, other | fast |
| reviewer | every reply, first message and follow-up before it is stored | object to unsupported sentences | checker, never the writer's model first |
| memory-keeper | a thread over eight messages | shorten the older part | fast |

The lead does not pass work along. A reply goes straight to the conversation agent, because sending it through the lead would add a model call that decides nothing. The lead decides only what needs a view over all teams.

## Why several agents, and where not

| Choice | Reason | Measured |
|---|---|---|
| Research apart from selling | it sees no prices and no goal, so a weak fit is not talked up | fit cases, split and single agent, in [RESULTS.md](RESULTS.md#several-agents-or-one) |
| Conversation apart from pilot orders | the one that hears the haggling cannot place an order | case `market/wants-pilot`; [AUTONOMY.md](AUTONOMY.md) |
| A second model reads each reply | rules in code catch numbers and words, not a false plain sentence | case `trace/reviewer-catches`; drafts sent back, in RESULTS.md |
| **One** agent for a whole conversation | two agents answering one person could say two things | not split, so not measured |
| **No** agent for plain opt-outs, deletion, prices, timers, dedupe, reports | code does it the same way every time and costs nothing | [tests/](tests/) |

The single agent (`registry/agents/solo.json`) has every tool and every source. The table in RESULTS.md shows what the split gained and what it cost. In the submitted evals the split passed 104 of 108 trials and the single agent 98 of 108; the split read about a fifth more tokens and took about two thirds more model time. That is a gain in reliability, paid for in time, on 36 cases.

## How runs persist and resume

State is one SQLite file per run. The order of writes is what makes a restart safe:

1. An event is stored under its id, then confirmed. A repeat is recognised by the id.
2. The agent's accepted answer is stored before anything is done with it. After a crash that answer is used; the model is not asked again.
3. Each action has a key made from the agent, the event and its place in the answer. It is marked `sending` before the call and `done` after it.
4. An action found in `sending`, or one that failed, is looked up at the service by its key before it is tried again.

This trusts the service to find a message by its key. A service without that lookup would leave the choice between a possible repeat and a possible loss.

## In a Sim Hours world

[bin/front-door.mjs](bin/front-door.mjs) connects out to the relay and takes each item on its own. [src/door.mjs](src/door.mjs) answers the five calls of operator@1.0.0 and stores each first answer per run, so a repeat gets the same one. [src/world.mjs](src/world.mjs) does the work:

1. At the start it reads leads, people, products, rules and evidence from the world, and asks our own side what they know.
2. Events are worked on one after another. A stop is not: it is taken at once, and no write follows it.
3. An opt-out in plain words is recorded by code. Everything else goes to market-seller, or to market-planner when nobody wrote. The agents decide; code only refuses, and says why, and the agent then answers again, five times at most.
4. Code checks each proposed action: who may be written to, the price in force, discounts with a written decision, evidence, free slots, one order per prospect. Another model reads each message; a small model's no is looked at again by a larger one.
5. What only the owner may allow (a discount, a company under the size limit) is asked in the approvals channel with the prospect's id as the subject. Only a yes that the owner gave counts, and the order carries the approval's id.
6. A mail from an outside contractor is answered, but it cannot change the company's stage, order or book.
7. Every write has a key made from its cause. After an outage it is sent again under the same key; after a crash the open event is finished. While something waits, the person is told that it is not confirmed yet.
8. A model that is silent for 12 seconds is passed over, and after 75 seconds no further model is asked for that step, so that one silent provider does not hold up the next mail.

## The door and its tiers

[src/policy.mjs](src/policy.mjs) gives each action the strictest of what the agent's record and the rules say: **act**, **act and tell the owner**, **wait for the owner**, **never**. It runs when the action is proposed and again when it is carried out, so a price change, an opt-out or the kill switch in between counts. Prices, claims and limits are slots such as `{{price:pilot}}`, filled from the product entry at sending; a typed amount is refused.

## How something new enters

| New | What is done | Code |
|---|---|---|
| Product | one file in `registry/products/`; every claim must name an evidence file that exists | none. The second product, rules-review, is only [its entry](registry/products/rules-review.json) |
| Rule | an entry in `rules.json` with a kind of check that exists | none; a new *kind* of check needs a few lines in the door |
| Agent | a record with triggers, sources, tools and budgets, inheriting from another | none, if it uses existing sources and tools |
| Owner's change during a run | an `owner.changed` event makes a new version in that run's copy | none; an invalid entry is refused |

An entry that fails its schema is never loaded. Tests in [tests/state.test.mjs](tests/state.test.mjs) add a rule, a product and an agent this way.

## What this gives up

- One process and one file: simple to reason about, not built for many owners at once.
- Free models are slow and sometimes unavailable; the desk then waits rather than guesses.
- Strict checks cost extra turns. RESULTS.md counts the drafts sent back.
- No vector search. Everything known about one prospect fits its budgets, so it is read directly.
