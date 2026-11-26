# Civilization mode

This fork turns AI Town into a civilization and technology progression simulation. A small
band of early humans starts with nothing. They gather, research, build, trade, teach one
another, raise children and grow old, working their way from foraging to metallurgy by
reasoning about cause and effect rather than by trial and error.

Everything below sits on top of upstream AI Town's single-threaded engine. Read
[ARCHITECTURE.md](./ARCHITECTURE.md) first if you want to change the engine itself.

## What the agents can do

| Area | What happens |
| --- | --- |
| **Survival** | Hunger rises and energy falls over time. Raw berries and grain help a little; cooked food helps a lot and makes people think faster. Starving people eat on reflex, without an LLM call. |
| **Gathering** | 11 kinds of resource node (trees, flint, berries, shell beds, ore veins…) with finite stock that regrows. Wild plants regrow fast in summer and barely in winter. |
| **Research** | 31 technologies across 6 eras, in a prerequisite graph ([data/techTree.ts](./data/techTree.ts)). Each needs research points and a prototype built from materials. |
| **Building and crafting** | Campfires, workshops, kilns, farms, granaries, markets, monuments, libraries and more. Recipes need the right structure nearby and sometimes a tool. |
| **Knowledge** | A discovery belongs to its inventor until they teach it, it rubs off in a long conversation, or a monument or library makes it public. Children inherit what both parents know. |
| **Money and trade** | Shells are the currency. People hand items over in conversation (`[[GIVE:item:qty]]`) or trade through a market, with fair prices shown to the agents. |
| **Life cycle** | A calendar with seasons and day/night. Well-fed adults near a fire may have children (up to 8 people). Everyone ages; elders teach better, and everyone eventually dies. |

## How an agent decides

When an agent is idle, it makes one LLM call, no more than once every 12 seconds of game
time. The prompt ([convex/agent/cognition.ts](./convex/agent/cognition.ts)) covers:

- its needs, inventory, money, age and the date;
- the town's biggest bottlenecks;
- the ideas it could research next, each with the causal insight behind it;
- the 5 nearest kinds of thing on the map, nearby people and what each could teach;
- what it can craft or build right now, with a ready-checked build site;
- a suggested next step (eat, keep the fire going, start a family, learn, research…);
- its last few outcomes, including why any action was rejected.

The model must reply with one JSON object naming one action. The reply is:

1. repaired if it uses a common wrong shape (plain-text actions, synonyms, display names
   instead of ids);
2. parsed with a strict Zod schema;
3. validated again by the engine against the live world before anything changes.

A rejected action never throws. Its reason goes to the agent's scratchpad, so the next
prompt can learn from it.

Conversations carry research context too. A message can end with `[[TEACH:tech_id]]`,
`[[COLLAB:tech_id]]` or `[[GIVE:item:qty]]`, and the engine turns the tag into a
validated action while the conversation still exists.

## Engine rules that keep things safe

- **Every input is validated at runtime** against its declared Convex validator. Upstream
  only used those for TypeScript types, so `sendInput` would accept anything.
- **The `worlds` document stays small.** It holds only ids, coordinates and numbers, and a
  test fails if a maxed-out late-game world serializes to 50 KB or more (it's about 27 KB).
  Text such as hypotheses, scratchpad entries, events and daily history lives in separate
  tables.
- **Building is collision-safe.** Blocking structures need a clear tile around them, can't
  be placed on nodes or people, and a flood fill rejects anything that would cut off a path.
- **Debug inputs** (`debugUnlockEra`, `debugGrantItems`) are refused by the public
  `sendInput` and can only be sent from internal testing mutations.

## Running it locally with Ollama (no accounts)

You need Node 18+, and [Ollama](https://ollama.com) running with a chat model and an
embedding model:

```sh
ollama pull llama3.1            # or qwen2.5:7b, see below
ollama pull mxbai-embed-large
npm install
```

Start a local Convex backend (no sign-up), deploy the functions, and keep it watching:

```sh
CONVEX_AGENT_MODE=anonymous npx convex dev --tail-logs
```

In a second terminal, point it at your model, create the world, and start the frontend:

```sh
npx convex env set OLLAMA_MODEL llama3.1
npx convex run init
npx vite
```

Then open http://localhost:5173/ai-town/. Click 🏛️ for the tech tree, history and timeline,
click a person to inspect them, and use **Interact** to join as a player yourself. You get
the same actions as the agents.

### Choosing a model

Agents send `response_format: json_object` to Ollama and OpenAI, which keeps replies
parseable. Set `LLM_JSON_MODE=false` for providers that reject it. Any model works, but
8B-class models sometimes ignore the plan and wander; better instruction-following
models make noticeably more progress.

## Debugging and testing

```sh
npx convex run testing:unlockEra '{"era": "transport"}'          # everyone knows every tech up to an era
npx convex run testing:grantItems '{"items": {"wood": 10, "flint": 5}}'
npx convex run testing:stop && npx convex run testing:wipeAllTables && npx convex run init   # fresh world
```

Game speed is set from the clock over the map ("Day lasts 2/4/8/16 min"). Changing it never
makes the date jump.

```sh
npx tsc --noEmit -p convex && npx tsc --noEmit
NODE_OPTIONS=--experimental-vm-modules npx jest
```

The tests drive a real `Game` in memory on the shipped map. [CI](./.github/workflows/ci.yml)
runs the typechecks, the tests and a frontend build on every push.

## Putting it online

The game needs a Convex backend that's reachable from the internet, and a hosted LLM,
because Ollama only runs on your machine:

1. `npx convex deploy` after `npx convex login` (free tier) gives a cloud deployment and
   prints its URL.
2. Set an LLM key there yourself, e.g. `npx convex env set OPENAI_API_KEY ...`. OpenAI
   embeddings are 1536-dimensional, so also set `EMBEDDING_DIMENSION` to
   `OPENAI_EMBEDDING_DIMENSION` in [convex/util/llm.ts](./convex/util/llm.ts) before
   deploying.
3. Deploy the frontend (Vercel or Netlify) with `VITE_CONVEX_URL` set to that deployment's
   URL, then run `npx convex run init --prod` once.

## Where things live

| Path | What's in it |
| --- | --- |
| `data/techTree.ts` | Eras, items, resources, structures, recipes, technologies, prices; validated by its test |
| `data/calendar.ts` | The game calendar, seasons, day/night and speed |
| `convex/aiTown/civilization.ts` | Engine state: resource nodes, structures, markets, town knowledge |
| `convex/aiTown/civActions.ts` | The game rules for every action, plus passive learning |
| `convex/aiTown/civInputs.ts` | Typed inputs, the agent completion input, debug inputs |
| `convex/aiTown/civTick.ts` | Needs, regrowth, tasks and daily history, every tick |
| `convex/aiTown/civFamily.ts` | Births, ageing, death and inheritance |
| `convex/agent/cognition.ts` | Prompt building, suggestions, parsing and repair of LLM decisions |
| `src/components/Civ*.tsx`, `GameClock.tsx`, `HistoryChart.tsx`, `HumanActions.tsx` | The map layer, panels and controls |
