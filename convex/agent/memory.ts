import { v } from 'convex/values';
import {
  ActionCtx,
  DatabaseReader,
  DatabaseWriter,
  internalAction,
  internalMutation,
  internalQuery,
} from '../_generated/server';
import { Doc, Id } from '../_generated/dataModel';
import { internal } from '../_generated/api';
import { LLMMessage, chatCompletion, fetchEmbedding, fetchEmbeddingBatch } from '../util/llm';
import { GAME_DAY_MS } from '../../data/calendar';
import {
  MAX_OBSERVATIONS_PER_PLAYER,
  clampImportance,
  cosineSimilarity,
  rankMemories,
} from './memoryStream';
import { asyncMap } from '../util/asyncMap';
import { GameId, agentId, conversationId, playerId } from '../aiTown/ids';
import { SerializedPlayer } from '../aiTown/player';
import { memoryFields } from './schema';

// How long to wait before updating a memory's last access time.
export const MEMORY_ACCESS_THROTTLE = 300_000; // In ms
// We fetch 10x the number of memories by relevance, to have more candidates
// for sorting by relevance + recency + importance.
const MEMORY_OVERFETCH = 10;
const selfInternal = internal.agent.memory;

export type Memory = Doc<'memories'>;
export type MemoryType = Memory['data']['type'];
export type MemoryOfType<T extends MemoryType> = Omit<Memory, 'data'> & {
  data: Extract<Memory['data'], { type: T }>;
};

export async function rememberConversation(
  ctx: ActionCtx,
  worldId: Id<'worlds'>,
  agentId: GameId<'agents'>,
  playerId: GameId<'players'>,
  conversationId: GameId<'conversations'>,
) {
  const data = await ctx.runQuery(selfInternal.loadConversation, {
    worldId,
    playerId,
    conversationId,
  });
  const { player, otherPlayer } = data;
  const messages = await ctx.runQuery(selfInternal.loadMessages, { worldId, conversationId });
  if (!messages.length) {
    return;
  }

  const llmMessages: LLMMessage[] = [
    {
      role: 'user',
      content: `You are ${player.name}, and you just finished a conversation with ${otherPlayer.name}. I would
      like you to summarize the conversation from ${player.name}'s perspective, using first-person pronouns like
      "I," and add if you liked or disliked this interaction. End with one last line of the form
      "Plan: <the single concrete thing I agreed to do next>" (for example "Plan: gather 5 flint",
      "Plan: craft a flint knife", "Plan: research cordage"), or "Plan: none" if nothing was agreed.`,
    },
  ];
  const authors = new Set<GameId<'players'>>();
  for (const message of messages) {
    const author = message.author === player.id ? player : otherPlayer;
    authors.add(author.id as GameId<'players'>);
    const recipient = message.author === player.id ? otherPlayer : player;
    llmMessages.push({
      role: 'user',
      content: `${author.name} to ${recipient.name}: ${message.text}`,
    });
  }
  llmMessages.push({ role: 'user', content: 'Summary:' });
  const { content } = await chatCompletion({
    messages: llmMessages,
    max_tokens: 500,
  });
  const description = `Conversation with ${otherPlayer.name} at ${new Date(
    data.conversation._creationTime,
  ).toLocaleString()}: ${content}`;
  const importance = await calculateImportance(description);
  const { embedding } = await fetchEmbedding(description);
  authors.delete(player.id as GameId<'players'>);
  await ctx.runMutation(selfInternal.insertMemory, {
    agentId,
    playerId: player.id,
    description,
    importance,
    lastAccess: messages[messages.length - 1]._creationTime,
    data: {
      type: 'conversation',
      conversationId,
      playerIds: [...authors],
    },
    embedding,
  });
  // Reflection is scheduled by the engine once enough importance has built up (see
  // `agent/reflection.ts`); report this memory's importance towards that total.
  return { description, importance };
}

export const loadConversation = internalQuery({
  args: {
    worldId: v.id('worlds'),
    playerId,
    conversationId,
  },
  handler: async (ctx, args) => {
    const world = await ctx.db.get(args.worldId);
    if (!world) {
      throw new Error(`World ${args.worldId} not found`);
    }
    const player = world.players.find((p) => p.id === args.playerId);
    if (!player) {
      throw new Error(`Player ${args.playerId} not found`);
    }
    const playerDescription = await ctx.db
      .query('playerDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
      .first();
    if (!playerDescription) {
      throw new Error(`Player description for ${args.playerId} not found`);
    }
    const conversation = await ctx.db
      .query('archivedConversations')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId).eq('id', args.conversationId))
      .first();
    if (!conversation) {
      throw new Error(`Conversation ${args.conversationId} not found`);
    }
    const otherParticipator = await ctx.db
      .query('participatedTogether')
      .withIndex('conversation', (q) =>
        q
          .eq('worldId', args.worldId)
          .eq('player1', args.playerId)
          .eq('conversationId', args.conversationId),
      )
      .first();
    if (!otherParticipator) {
      throw new Error(
        `Couldn't find other participant in conversation ${args.conversationId} with player ${args.playerId}`,
      );
    }
    const otherPlayerId = otherParticipator.player2;
    let otherPlayer: SerializedPlayer | Doc<'archivedPlayers'> | null =
      world.players.find((p) => p.id === otherPlayerId) ?? null;
    if (!otherPlayer) {
      otherPlayer = await ctx.db
        .query('archivedPlayers')
        .withIndex('worldId', (q) => q.eq('worldId', world._id).eq('id', otherPlayerId))
        .first();
    }
    if (!otherPlayer) {
      throw new Error(`Conversation ${args.conversationId} other player not found`);
    }
    const otherPlayerDescription = await ctx.db
      .query('playerDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId).eq('playerId', otherPlayerId))
      .first();
    if (!otherPlayerDescription) {
      throw new Error(`Player description for ${otherPlayerId} not found`);
    }
    return {
      player: { ...player, name: playerDescription.name },
      conversation,
      otherPlayer: { ...otherPlayer, name: otherPlayerDescription.name },
    };
  },
});

export type RetrievedMemory = Memory & {
  scores: { recency: number; importance: number; relevance: number; score: number };
};

/**
 * Retrieves the `n` memories that best fit a query, by Park et al.'s score: recency
 * (0.995 decay per game hour since last access) + importance + relevance (cosine
 * similarity), each min-max normalised over the candidates. Candidates are the closest
 * embeddings plus the most recent and most important memories, so a fresh or momentous
 * memory isn't missed just because it's phrased differently (or isn't embedded yet).
 * Retrieved memories count as accessed, which refreshes their recency.
 */
export async function searchMemories(
  ctx: ActionCtx,
  playerId: GameId<'players'>,
  searchEmbedding: number[],
  n: number = 3,
  opts: { dayLengthMs?: number; touch?: boolean } = {},
): Promise<RetrievedMemory[]> {
  const candidates = await ctx.vectorSearch('memoryEmbeddings', 'embedding', {
    vector: searchEmbedding,
    filter: (q) => q.eq('playerId', playerId),
    limit: Math.min(256, n * MEMORY_OVERFETCH),
  });
  return await ctx.runMutation(selfInternal.rankAndTouchMemories, {
    playerId,
    candidates,
    queryEmbedding: searchEmbedding,
    n,
    dayLengthMs: opts.dayLengthMs ?? GAME_DAY_MS,
    touch: opts.touch ?? true,
  });
}

// Extra candidates beyond the vector search.
const RECENT_CANDIDATES = 20;
const IMPORTANT_CANDIDATES = 10;

export const rankAndTouchMemories = internalMutation({
  args: {
    playerId,
    candidates: v.array(v.object({ _id: v.id('memoryEmbeddings'), _score: v.number() })),
    queryEmbedding: v.array(v.float64()),
    n: v.number(),
    dayLengthMs: v.number(),
    // Observers (the inspector) look without refreshing the memories' recency.
    touch: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<RetrievedMemory[]> => {
    const ts = Date.now();
    const pool = new Map<Id<'memories'>, { memory: Memory; relevance?: number }>();
    for (const { _id, _score } of args.candidates) {
      const memory = await ctx.db
        .query('memories')
        .withIndex('embeddingId', (q) => q.eq('embeddingId', _id))
        .first();
      // Embeddings can outlive their memory after vacuuming; skip those.
      if (memory) pool.set(memory._id, { memory, relevance: _score });
    }
    const recent = await ctx.db
      .query('memories')
      .withIndex('playerId', (q) => q.eq('playerId', args.playerId))
      .order('desc')
      .take(RECENT_CANDIDATES);
    const important = await ctx.db
      .query('memories')
      .withIndex('playerId_importance', (q) => q.eq('playerId', args.playerId))
      .order('desc')
      .take(IMPORTANT_CANDIDATES);
    for (const memory of [...recent, ...important]) {
      if (pool.has(memory._id)) continue;
      let relevance: number | undefined;
      if (memory.embeddingId) {
        const embedding = await ctx.db.get(memory.embeddingId);
        if (embedding) relevance = cosineSimilarity(args.queryEmbedding, embedding.embedding);
      }
      pool.set(memory._id, { memory, relevance });
    }
    const ranked = rankMemories(
      [...pool.values()].map(({ memory, relevance }) => ({
        item: memory,
        lastAccess: memory.lastAccess,
        importance: memory.importance,
        relevance,
      })),
      ts,
      args.dayLengthMs,
    ).slice(0, args.n);
    // Touch what was retrieved, at most once per game hour.
    const throttle = args.dayLengthMs / 24;
    for (const { item } of ranked) {
      if (args.touch !== false && item.lastAccess < ts - throttle) {
        await ctx.db.patch(item._id, { lastAccess: ts });
      }
    }
    return ranked.map(({ item, recency, importance, relevance, score }) => ({
      ...item,
      scores: { recency, importance, relevance, score },
    }));
  },
});

// ---------------------------------------------------------------------------
// Embedding observations in batches
// ---------------------------------------------------------------------------

const EMBED_BATCH = 16;

/** Memories written by the engine that still need an embedding. */
export const pendingEmbeddings = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db
      .query('memories')
      .withIndex('embeddingId', (q) => q.eq('embeddingId', undefined))
      .take(EMBED_BATCH);
    return rows.map((r) => ({ _id: r._id, playerId: r.playerId, description: r.description }));
  },
});

/** Embeds a batch of new observations in one call to the embedding model. */
export const embedPendingMemories = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    const pending = await ctx.runQuery(selfInternal.pendingEmbeddings, {});
    if (pending.length === 0) return 0;
    const { embeddings } = await fetchEmbeddingBatch(pending.map((p) => p.description));
    await ctx.runMutation(selfInternal.attachEmbeddings, {
      items: pending.map((p, i) => ({ memoryId: p._id, playerId: p.playerId, embedding: embeddings[i] })),
    });
    return pending.length;
  },
});

export const attachEmbeddings = internalMutation({
  args: {
    items: v.array(v.object({ memoryId: v.id('memories'), playerId, embedding: v.array(v.float64()) })),
  },
  handler: async (ctx, { items }) => {
    const players = new Set<string>();
    for (const { memoryId, playerId, embedding } of items) {
      const memory = await ctx.db.get(memoryId);
      if (!memory || memory.embeddingId) continue;
      const embeddingId = await ctx.db.insert('memoryEmbeddings', { playerId, embedding });
      await ctx.db.patch(memoryId, { embeddingId });
      players.add(playerId);
    }
    for (const p of players) await pruneObservations(ctx.db, p);
  },
});

/**
 * Keeps the newest MAX_OBSERVATIONS_PER_PLAYER observations for a person. Older ones are
 * deleted (with their embeddings) unless a reflection cites them as evidence.
 */
async function pruneObservations(db: DatabaseWriter, player: string) {
  const observations = await db
    .query('memories')
    .withIndex('playerId_type', (q) => q.eq('playerId', player).eq('data.type', 'observation'))
    .order('desc')
    .collect();
  const stale = observations.slice(MAX_OBSERVATIONS_PER_PLAYER);
  if (stale.length === 0) return;
  const reflections = await db
    .query('memories')
    .withIndex('playerId_type', (q) => q.eq('playerId', player).eq('data.type', 'reflection'))
    .collect();
  const cited = new Set<string>();
  for (const r of reflections) {
    if (r.data.type === 'reflection') r.data.relatedMemoryIds.forEach((id) => cited.add(id));
  }
  for (const m of stale) {
    if (cited.has(m._id)) continue;
    if (m.embeddingId) await db.delete(m.embeddingId);
    await db.delete(m._id);
  }
}

export const loadMessages = internalQuery({
  args: {
    worldId: v.id('worlds'),
    conversationId,
  },
  handler: async (ctx, args): Promise<Doc<'messages'>[]> => {
    const messages = await ctx.db
      .query('messages')
      .withIndex('conversationId', (q) =>
        q.eq('worldId', args.worldId).eq('conversationId', args.conversationId),
      )
      .collect();
    return messages;
  },
});

async function calculateImportance(description: string) {
  const { content: importanceRaw } = await chatCompletion({
    messages: [
      {
        role: 'user',
        content: `On the scale of 1 to 10, where 1 is purely mundane (e.g., picking berries, walking to the river) and 10 is extremely poignant (e.g., a death in the band, a child being born, discovering fire), rate the likely poignancy of the following piece of memory.
      Memory: ${description}
      Answer on a scale of 1 to 10. Respond with number only, e.g. "5"`,
      },
    ],
    temperature: 0.0,
    max_tokens: 2,
  });
  const parsed = parseFloat(importanceRaw) || +(importanceRaw.match(/\d+/)?.[0] ?? NaN);
  if (isNaN(parsed)) console.debug('Could not parse memory importance from: ', importanceRaw);
  return clampImportance(parsed);
}

const { embeddingId: _embeddingId, ...memoryFieldsWithoutEmbeddingId } = memoryFields;

export const insertMemory = internalMutation({
  args: {
    agentId,
    embedding: v.array(v.float64()),
    ...memoryFieldsWithoutEmbeddingId,
  },
  handler: async (ctx, { agentId: _, embedding, ...memory }): Promise<void> => {
    const embeddingId = await ctx.db.insert('memoryEmbeddings', {
      playerId: memory.playerId,
      embedding,
    });
    await ctx.db.insert('memories', {
      ...memory,
      embeddingId,
    });
  },
});

export const insertReflectionMemories = internalMutation({
  args: {
    playerId,
    reflections: v.array(
      v.object({
        description: v.string(),
        relatedMemoryIds: v.array(v.id('memories')),
        importance: v.number(),
        embedding: v.array(v.float64()),
      }),
    ),
  },
  handler: async (ctx, { playerId, reflections }) => {
    const lastAccess = Date.now();
    for (const { embedding, relatedMemoryIds, ...rest } of reflections) {
      const embeddingId = await ctx.db.insert('memoryEmbeddings', {
        playerId,
        embedding,
      });
      await ctx.db.insert('memories', {
        playerId,
        embeddingId,
        lastAccess,
        ...rest,
        data: {
          type: 'reflection',
          relatedMemoryIds,
        },
      });
    }
  },
});

export async function latestMemoryOfType<T extends MemoryType>(
  db: DatabaseReader,
  playerId: GameId<'players'>,
  type: T,
) {
  const entry = await db
    .query('memories')
    .withIndex('playerId_type', (q) => q.eq('playerId', playerId).eq('data.type', type))
    .order('desc')
    .first();
  if (!entry) return null;
  return entry as MemoryOfType<T>;
}
