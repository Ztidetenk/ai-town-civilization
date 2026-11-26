import { v } from 'convex/values';
import { playerId, conversationId } from '../aiTown/ids';
import { defineTable } from 'convex/server';
import { EMBEDDING_DIMENSION } from '../util/llm';
import { scratchpadEntryFields } from '../aiTown/civilization';

export const memoryFields = {
  playerId,
  description: v.string(),
  embeddingId: v.id('memoryEmbeddings'),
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
  ),
};
export const memoryTables = {
  memories: defineTable(memoryFields)
    .index('embeddingId', ['embeddingId'])
    .index('playerId_type', ['playerId', 'data.type'])
    .index('playerId', ['playerId']),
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

export const civilizationAgentTables = {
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
