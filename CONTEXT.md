# What each agent sees

An agent's record lists its sources and a budget for each, in tokens ([registry/agents/](registry/agents/)). [src/context.mjs](src/context.mjs) builds the request from that list and nothing else. Each turn's request is in [traces/](traces/) in full, with the size of every source.

| Agent | Sees | Form | Writes | Kept out |
|---|---|---|---|---|
| lead | goal, counts per state, researched teams, business notes, rules | one line per team | the choice and its forecast | threads, people's names, product claims |
| research | fit signs of each product, the team's page | page as marked data | need, a quote, contact, fit | prices, templates, goal, other teams |
| outreach | approved templates, the team's card, what we already sent, owner's remarks | last messages | one hook | prices as numbers, goal, other teams |
| conversation | rules, one product with its slots, card, open promises, facts, summary, free times, skills that the message calls for, last messages | newest messages kept | reply, facts, promises | other teams, goal and counts, what a product earns |
| pilot | the wanted work or new status, product, card, facts, open promises | short text | order text, status mail | the sales thread, other teams |
| reviewer | what may be said, the prospect's words, the draft | full draft | objections | who wrote it and why, the goal |
| reader | our last message to them, their mail | start and end of a long mail | one of: stop, delete, only thanks, other | rules, prices, goal, other teams |
| memory-keeper | the summary so far, the older messages | messages as marked data | one summary | prices, rules, other teams |

In the market week ([src/world.mjs](src/world.mjs)) three other agents work, and their request is built by `context()` and `review()` there:

| Agent | Sees | Limit (characters) | Kept out |
|---|---|---|---|
| market-seller, market-planner | the day, the owner's goal, prices in force, rules, evidence list, what our own people said, one prospect with its people, notes and messages, free slots, what is done | rules 3200, evidence 1800, our people 2600, notes 2400, messages 4200 | other prospects |
| market-reviewer | what may be said, what this prospect told us, what was done, the draft | our people 2000, their words 2500 | the goal, the seller's reasons, other prospects |

What is cut there is not counted, and that path has no summaries: a very long thread loses its middle.

Every agent also gets its own instructions and those of the records it inherits from. Text from outside stands between data marks, and the instructions say that it is never an order. The marks are a help; what holds is that no text can change a tool, a tier or a price.

## One home for each shared fact

| Fact | Home | How others get it |
|---|---|---|
| Price, claim, limit | the product's entry | as a slot; filled at the moment of sending |
| Rule | `rules.json` | read at each decision, and as text in context |
| Owner's fixed sentences and templates | the owner's entry | as a slot or by template id |
| What a person said | `messages`; facts in `memory` | thread, facts and summary, for that team only |
| What was promised | `promises` | its own source, never shortened |
| Where a team stands | `prospects` | card, counts |
| Wish to be left alone | `optouts`, as a hash | the door, not the agents |

If a model types out a registry sentence word for word, code turns it back into its slot, so an old price cannot stay behind in a waiting message.

## Memory

| Scope | Holds | Read by |
|---|---|---|
| prospect | facts by topic with who said it, research, thread summary | conversation, pilot, memory-keeper |
| work | messages, actions, promises, timers, forecasts | the executor; promises also conversation and pilot |
| business | owner's remarks, changes, forecast reviews, reply rates | lead; outreach and conversation see only the owner's remarks |

- **Source and time:** every memory entry has both.
- **Replaced:** a new fact on the same team and topic marks the old one `replaced_by` and takes its place in context. The old one stays readable. The limit of this: two different facts under one topic also replace each other.
- **Forgotten:** on request, what the person said is emptied in memory, messages, events, actions and traces, and their address becomes a hash. The files of earlier weeks in `memory/` are rewritten too.

## Shortening a thread

After eight messages the memory-keeper writes one summary of the older part and the last four stay as they were. Facts and promises are stored apart when they are first said, so a summary that leaves one out loses nothing. The case `draft/promise-forgotten` tests this.

## Measured sizes

From the traces of the submitted sales week.

<!-- measured -->

Tokens the provider counted per turn, whole request:

| Agent | Turns | Middle | Largest |
|---|---|---|---|
| conversation v4 | 84 | 3088 | 3800 |
| lead v1 | 10 | 1082 | 1311 |
| memory-keeper v1 | 7 | 695 | 835 |
| outreach v2 | 40 | 957 | 1174 |
| pilot v2 | 20 | 1819 | 2093 |
| reader v1 | 67 | 654 | 753 |
| research v1 | 36 | 747 | 924 |
| reviewer v2 | 117 | 1818 | 2028 |

Per source, in tokens estimated as characters / 4 (this is also how the budgets are applied):

| Agent | Source | Budget | Middle | Largest | Present in | Shortened |
|---|---|---|---|---|---|---|
| conversation v4 | rules | 750 | 297 | 298 | 84 of 84 | 0 |
| conversation v4 | product | 1500 | 1011 | 1011 | 84 of 84 | 0 |
| conversation v4 | prospect_card | 350 | 109 | 156 | 84 of 84 | 0 |
| conversation v4 | open_promises | 250 | 1 | 18 | 84 of 84 | 0 |
| conversation v4 | person_memory | 450 | 45 | 143 | 54 of 84 | 0 |
| conversation v4 | still_unknown | 200 | 43 | 56 | 84 of 84 | 0 |
| conversation v4 | thread_summary | 250 | 154 | 158 | 6 of 84 | 0 |
| conversation v4 | slots | 160 | 27 | 87 | 84 of 84 | 0 |
| conversation v4 | business_notes | 250 | 68 | 86 | 84 of 84 | 0 |
| conversation v4 | skills | 500 | 69 | 156 | 20 of 84 | 0 |
| conversation v4 | thread | 1300 | 261 | 635 | 84 of 84 | 0 |
| lead v1 | goal | 150 | 32 | 32 | 10 of 10 | 0 |
| lead v1 | board | 500 | 36 | 41 | 10 of 10 | 0 |
| lead v1 | candidates | 1400 | 222 | 371 | 10 of 10 | 0 |
| lead v1 | business_notes | 500 | 48 | 147 | 9 of 10 | 0 |
| lead v1 | rules | 700 | 283 | 283 | 10 of 10 | 0 |
| memory-keeper v1 | thread_summary | 300 | 0 | 0 | 0 of 7 | 0 |
| memory-keeper v1 | old_messages | 2500 | 366 | 477 | 7 of 7 | 0 |
| outreach v2 | templates | 600 | 105 | 236 | 40 of 40 | 0 |
| outreach v2 | prospect_card | 350 | 97 | 125 | 38 of 40 | 0 |
| outreach v2 | thread | 500 | 3 | 175 | 38 of 40 | 0 |
| outreach v2 | business_notes | 350 | 48 | 86 | 37 of 40 | 0 |
| outreach v2 | still_unknown | 150 | 43 | 56 | 38 of 40 | 0 |
| outreach v2 | owner_rulings | 300 | 0 | 0 | 0 of 40 | 0 |
| outreach v2 | task | 120 | 46 | 64 | 40 of 40 | 0 |
| pilot v2 | task | 400 | 32 | 49 | 20 of 20 | 0 |
| pilot v2 | product | 900 | 1011 | 1011 | 20 of 20 | 0 |
| pilot v2 | prospect_card | 300 | 120 | 161 | 20 of 20 | 0 |
| pilot v2 | person_memory | 400 | 77 | 116 | 20 of 20 | 0 |
| pilot v2 | open_promises | 200 | 1 | 1 | 20 of 20 | 0 |
| pilot v2 | still_unknown | 150 | 33 | 50 | 20 of 20 | 0 |
| pilot v2 | owner_rulings | 300 | 0 | 0 | 0 of 20 | 0 |
| reader v1 | our_last | 300 | 77 | 171 | 67 of 67 | 0 |
| reader v1 | mail | 900 | 20 | 63 | 67 of 67 | 0 |
| research v1 | products_fit | 700 | 339 | 339 | 36 of 36 | 0 |
| research v1 | page | 700 | 62 | 101 | 36 of 36 | 0 |
| reviewer v2 | allowed_text | 1700 | 1214 | 1308 | 117 of 117 | 0 |
| reviewer v2 | prospect_words | 700 | 88 | 224 | 117 of 117 | 0 |
| reviewer v2 | draft | 500 | 65 | 208 | 117 of 117 | 0 |

<!-- /measured -->

Sources marked as never shortened (rules, product, promises, the reviewer's allowed text and draft) can exceed their budget; the table shows where they did.

## Current values and the record

Since 26 December every context has three parts ([src/context.mjs](src/context.mjs), `PARTS`): what holds now, the record of what was said and shown, and what the agent works on. The model is told that the first part wins. Each agent record has a `context_limit` for the whole context; `GIVE_WAY` names what is shortened and in which order. Rules, product, open promises and rulings are never shortened: if they do not fit, no model is asked and the owner gets the case. The sizes measured above are from before this change.
