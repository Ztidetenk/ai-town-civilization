import { v } from 'convex/values';
import { playerId, conversationId } from '../aiTown/ids';
import { defineTable } from 'convex/server';
import { EMBEDDING_DIMENSION } from '../util/llm';
import { scratchpadEntryFields } from '../aiTown/civilization';

export const memoryFields = {
  playerId,
  description: v.string(),
  // Observations are written by the engine without an embedding; a cron embeds them in
  // batches. Until then they can still be retrieved as recent or important memories.
  embeddingId: v.optional(v.id('memoryEmbeddings')),
  importance: v.number(),
  lastAccess: v.number(),
  data: v.union(
    // Setting up dynamics between players
    v.object({
      type: v.literal('relationship'),
      // The player this memory is about, from the perspective of the player
      // whose memory this is.
      playerId,
    }),
    v.object({
      type: v.literal('conversation'),
      conversationId,
      // The other player(s) in the conversation.
      playerIds: v.array(playerId),
    }),
    v.object({
      type: v.literal('reflection'),
      relatedMemoryIds: v.array(v.id('memories')),
    }),
    // Something the person did or saw happen (Park et al.'s base memory type).
    v.object({
      type: v.literal('observation'),
      source: v.union(v.literal('action'), v.literal('event')),
      kind: v.string(),
    }),
    // A plan the person made (written by the planner in a later milestone).
    v.object({
      type: v.literal('plan'),
      day: v.number(),
    }),
  ),
};
export const memoryTables = {
  memories: defineTable(memoryFields)
    .index('embeddingId', ['embeddingId'])
    .index('playerId_type', ['playerId', 'data.type'])
    .index('playerId', ['playerId'])
    .index('playerId_importance', ['playerId', 'importance']),
  memoryEmbeddings: defineTable({
    playerId,
    embedding: v.array(v.float64()),
  }).vectorIndex('embedding', {
    vectorField: 'embedding',
    filterFields: ['playerId'],
    dimensions: EMBEDDING_DIMENSION,
  }),
};

// Free-form research text, kept out of the engine's `worlds` document. The engine only
// stores the tech ID an agent is working on (`Agent.goalTechId`) and numeric progress.
export const researchLogFields = {
  worldId: v.id('worlds'),
  playerId,
  // A tech ID from `data/techTree.ts`. Stored as a string so removed techs don't break rows.
  techId: v.string(),
  kind: v.union(
    v.literal('hypothesis'),
    v.literal('experiment'),
    v.literal('breakthrough'),
    v.literal('collaboration'),
    v.literal('teaching'),
  ),
  text: v.string(),
  // The other agent for collaboration / teaching entries.
  partnerId: v.optional(playerId),
  // Research points this entry contributed, if any.
  points: v.optional(v.number()),
};

// Short-term memory: the most recent outcomes of an agent's actions, especially rejected
// ones, so the next prompt can learn from mistakes. Pruned to SCRATCHPAD_SIZE per player.
export const scratchpadFields = {
  worldId: v.id('worlds'),
  ...scratchpadEntryFields,
};

// Daily plans (Park et al.'s planning): broad hour blocks for one game day. The engine only
// stores which day an agent has planned (`Agent.planDay`); the text lives here.
export const planFields = {
  worldId: v.id('worlds'),
  playerId,
  // 1-based game day (data/calendar.ts `gameDate().day`).
  day: v.number(),
  summary: v.string(),
  blocks: v.array(v.object({ from: v.number(), to: v.number(), activity: v.string() })),
  // Why this plan was made: the morning plan, or a reaction to something that happened.
  reason: v.optional(v.string()),
};

// Messages carved on message stones. The engine only stores each stone's mark count and
// latest mark time; people who pass by read the texts from here into their memories.
export const stoneMarkFields = {
  worldId: v.id('worlds'),
  structureId: v.string(),
  playerId,
  text: v.string(),
  time: v.number(),
};

// What each person knows of the world's places (Park et al.'s per-agent environment
// subtree): where things are and what state they were in when last seen, which may be stale.
export const knownPlaceFields = {
  worldId: v.id('worlds'),
  playerId,
  objectId: v.string(),
  label: v.string(),
  area: v.string(),
  x: v.number(),
  y: v.number(),
  state: v.string(),
  seenAt: v.number(),
};

// Each agent's latest thought and chosen action, for the inspector's thought bubble.
export const thoughtFields = {
  worldId: v.id('worlds'),
  playerId,
  thought: v.string(),
  action: v.string(),
  time: v.number(),
};

export const civilizationAgentTables = {
  agentThoughts: defineTable(thoughtFields).index('player', ['worldId', 'playerId']),
  stoneMarks: defineTable(stoneMarkFields).index('structure', ['worldId', 'structureId', 'time']),
  knownPlaces: defineTable(knownPlaceFields).index('player_object', ['worldId', 'playerId', 'objectId']),
  agentPlans: defineTable(planFields).index('player_day', ['worldId', 'playerId', 'day']),
  researchLogs: defineTable(researchLogFields)
    .index('player', ['worldId', 'playerId'])
    .index('tech', ['worldId', 'techId']),
  agentScratchpad: defineTable(scratchpadFields).index('player', ['worldId', 'playerId']),
};

export const agentTables = {
  ...memoryTables,
  ...civilizationAgentTables,
  embeddingsCache: defineTable({
    textHash: v.bytes(),
    embedding: v.array(v.float64()),
  }).index('text', ['textHash']),
};
