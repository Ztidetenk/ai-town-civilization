export const ACTION_TIMEOUT = 120_000; // more time for local dev
// export const ACTION_TIMEOUT = 60_000;// normally fine

export const IDLE_WORLD_TIMEOUT = 5 * 60 * 1000;
export const WORLD_HEARTBEAT_INTERVAL = 60 * 1000;

export const MAX_STEP = 10 * 60 * 1000;
export const TICK = 16;
export const STEP_INTERVAL = 1000;

export const PATHFINDING_TIMEOUT = 60 * 1000;
export const PATHFINDING_BACKOFF = 1000;
export const CONVERSATION_DISTANCE = 1.3;
export const MIDPOINT_THRESHOLD = 4;
export const TYPING_TIMEOUT = 15 * 1000;
export const COLLISION_THRESHOLD = 0.75;

// How many human players can be in a world at once.
export const MAX_HUMAN_PLAYERS = 8;

// Don't talk to anyone for 15s after having a conversation.
export const CONVERSATION_COOLDOWN = 15000;

// Don't do another activity for 10s after doing one.
export const ACTIVITY_COOLDOWN = 10_000;

// Don't talk to a player within 60s of talking to them.
export const PLAYER_CONVERSATION_COOLDOWN = 60000;

// Invite 80% of invites that come from other agents.
export const INVITE_ACCEPT_PROBABILITY = 0.8;

// Wait for 1m for invites to be accepted.
export const INVITE_TIMEOUT = 60000;

// Wait for another player to say something before jumping in.
export const AWKWARD_CONVERSATION_TIMEOUT = 60_000; // more time locally
// export const AWKWARD_CONVERSATION_TIMEOUT = 20_000;

// Leave a conversation after participating too long.
export const MAX_CONVERSATION_DURATION = 10 * 60_000; // more time locally
// export const MAX_CONVERSATION_DURATION = 2 * 60_000;

// Leave a conversation if it has more than 8 messages;
export const MAX_CONVERSATION_MESSAGES = 8;

// Wait for 1s after sending an input to the engine. We can remove this
// once we can await on an input being processed.
export const INPUT_DELAY = 1000;

// How many memories to get from the agent's memory.
// This is over-fetched by 10x so we can prioritize memories by more than relevance.
export const NUM_MEMORIES_TO_SEARCH = 3;

// Wait for at least two seconds before sending another message.
export const MESSAGE_COOLDOWN = 2000;

// Don't run a turn of the agent more than once a second.
export const AGENT_WAKEUP_THRESHOLD = 1000;

// How old we let memories be before we vacuum them
export const VACUUM_MAX_AGE = 2 * 7 * 24 * 60 * 60 * 1000;
export const DELETE_BATCH_SIZE = 64;

export const HUMAN_IDLE_TOO_LONG = 5 * 60 * 1000;

export const ACTIVITIES = [
  { description: 'reading a book', emoji: '📖', duration: 60_000 },
  { description: 'daydreaming', emoji: '🤔', duration: 60_000 },
  { description: 'gardening', emoji: '🥕', duration: 60_000 },
];

export const ENGINE_ACTION_DURATION = 30000;

// Bound the number of pathfinding searches we do per game step.
export const MAX_PATHFINDS_PER_STEP = 16;

export const DEFAULT_NAME = 'Me';

// ---------------------------------------------------------------------------
// Civilization simulation
// ---------------------------------------------------------------------------

export const MAX_ENERGY = 100;
export const MAX_HUNGER = 100;
// Base max carry weight; carts and tech modifiers multiply it.
export const MAX_CARRY_WEIGHT = 25;
// Per minute of game time, before tech modifiers.
export const HUNGER_PER_MINUTE = 2;
export const ENERGY_DECAY_PER_MINUTE = 1;
// Extra energy drain per minute while hunger is at MAX_HUNGER.
export const STARVATION_ENERGY_PER_MINUTE = 4;
// Research gets this much faster while well fed (after cooked food).
export const WELL_FED_RESEARCH_MULTIPLIER = 1.5;

// Upper bounds that keep the `worlds` document small.
export const MAX_STRUCTURES = 48;
export const MAX_INVENTORY_STACKS = 16;
// Target size for the serialized world state; a test fails above this.
export const WORLD_STATE_BUDGET_BYTES = 50_000;

// Seed for deterministic resource-node placement on a fresh map.
export const RESOURCE_SEED = 1337;

// ---------------------------------------------------------------------------
// LLM circuit breakers
// ---------------------------------------------------------------------------

// Minimum game time between an agent's LLM cognition calls.
// 20s keeps a band of ~8 under a free hosted API's limit (about 40 requests a minute).
export const MIN_LLM_COOLDOWN_MS = 20_000;
// Prompt context caps.
export const MAX_PROMPT_MEMORIES = 3;
export const MAX_PROMPT_ENTITIES = 5;
// Rolling short-term memory (failures/outcomes) kept per agent.
export const SCRATCHPAD_SIZE = 8;

// ---------------------------------------------------------------------------
// Civilization actions
// ---------------------------------------------------------------------------

// How close (in tiles) a player must be to a node/structure to work it.
export const REACH_DISTANCE = 1.5;
// Gathering stops after this many units unless asked for fewer.
export const MAX_GATHER_BATCH = 10;
// Extra energy burned per minute while gathering, crafting or building.
export const WORK_ENERGY_PER_MINUTE = 3;
// Below this energy, work, research and movement slow down.
export const EXHAUSTED_ENERGY = 15;
// Research: one deliberate "think" about a tech, before multipliers.
export const RESEARCH_POINTS_PER_ACTION = 15;
export const RESEARCH_COOLDOWN_MS = 10_000;
export const RESEARCH_ENERGY_COST = 3;
// Two agents reasoning together each gain this multiple of a solo attempt.
export const COLLABORATION_MULTIPLIER = 1.5;
// Points a learner gains from one teaching session, before the teacher's teachSpeed.
export const TEACH_POINTS_PER_SESSION = 60;
export const TEACH_ENERGY_COST = 1;
// Each wood added to a campfire buys this much burn time, up to the cap.
export const FIRE_FUEL_PER_WOOD_MS = 5 * 60_000;
export const MAX_FIRE_FUEL_MS = 20 * 60_000;
// Inputs that only internal (testing) mutations may send; `sendInput` rejects them.
export const DEBUG_INPUT_PREFIX = 'debug';

// ---------------------------------------------------------------------------
// Population growth
// ---------------------------------------------------------------------------

// Every person is an LLM agent, so growth is capped to keep thinking responsive.
export const MAX_POPULATION = 8;
// Chance that an eligible pair's finished conversation results in a child.
export const BIRTH_CHANCE = 0.5;
export const BIRTH_MIN_ENERGY = 45;
export const BIRTH_MAX_HUNGER = 40;
// Parents must be within this many tiles of a burning campfire.
export const FAMILY_FIRE_RADIUS = 8;
export const BIRTH_ENERGY_COST = 25;
export const BIRTH_HUNGER_COST = 15;
// While the band is smaller than this, a wanderer joins it every NEWCOMER_INTERVAL_DAYS.
export const BAND_FLOOR = 4;
export const NEWCOMER_INTERVAL_DAYS = 2;

// ---------------------------------------------------------------------------
// Ageing and death (all in game days; see data/calendar.ts)
// ---------------------------------------------------------------------------

// Founders arrive as young adults.
export const FOUNDER_AGE_DAYS = 16;
// Children become adults (and can start families) at this age.
export const ADULT_AGE_DAYS = 4;
// Elders teach more effectively but no longer have children.
export const ELDER_AGE_DAYS = 20_000;
export const ELDER_TEACH_MULTIPLIER = 1.5;
// Each person's natural lifespan is LIFESPAN_MIN_DAYS plus up to LIFESPAN_SPREAD_DAYS.
export const LIFESPAN_MIN_DAYS = 30_000;
export const LIFESPAN_SPREAD_DAYS = 0;
// Starving (no energy, maximum hunger) for this long is fatal.
export const STARVATION_DEATH_DAYS = 1;
// Nobody dies if it would leave fewer people than this, so the world never empties.
export const MIN_SURVIVORS = 2;

// ---------------------------------------------------------------------------
// Knowledge spreading and markets
// ---------------------------------------------------------------------------

// A real conversation (at least this many messages) passes some understanding of one idea
// each way, even if nobody explicitly teaches.
export const PASSIVE_LEARNING_MIN_MESSAGES = 4;
export const PASSIVE_LEARNING_POINTS = 30;
// Market limits keep the world document small.
export const MAX_MARKET_OFFERS = 12;
export const MAX_OFFERS_PER_SELLER = 3;
export const MAX_OFFER_PRICE = 999;
