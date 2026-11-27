// Read-only views into an agent's mind for the observer UI: the memory stream, reflection
// trees, today's plan, and the latest thought. Searching uses the same retrieval score as
// the agents themselves (recency + importance + relevance), but never refreshes recency, so
// looking doesn't change what an agent remembers.

import { v } from 'convex/values';
import { action, internalQuery, query } from './_generated/server';
import { Doc, Id } from './_generated/dataModel';
import { internal } from './_generated/api';
import { GameId, playerId } from './aiTown/ids';
import { GAME_DAY_MS } from '../data/calendar';
import { fetchEmbedding } from './util/llm';
import { searchMemories } from './agent/memory';

const RECENT_MEMORIES = 40;
const REFLECTIONS = 12;
const MAX_QUERY_CHARS = 200;

export type InspectedMemory = {
  id: Id<'memories'>;
  type: string;
  kind?: string;
  description: string;
  importance: number;
  createdAt: number;
  lastAccess: number;
  embedded: boolean;
  evidence?: Id<'memories'>[];
};

function inspect(m: Doc<'memories'>): InspectedMemory {
  return {
    id: m._id,
    type: m.data.type,
    kind: m.data.type === 'observation' ? m.data.kind : undefined,
    description: m.description,
    importance: m.importance,
    createdAt: m._creationTime,
    lastAccess: m.lastAccess,
    embedded: !!m.embeddingId,
    evidence: m.data.type === 'reflection' ? m.data.relatedMemoryIds : undefined,
  };
}

export const mind = query({
  args: { worldId: v.id('worlds'), playerId },
  handler: async (ctx, args) => {
    const world = await ctx.db.get(args.worldId);
    if (!world) return null;
    const agent = world.agents.find((a) => a.playerId === args.playerId);
    const recent = await ctx.db
      .query('memories')
      .withIndex('playerId', (q) => q.eq('playerId', args.playerId))
      .order('desc')
      .take(RECENT_MEMORIES);
    const reflections = await ctx.db
      .query('memories')
      .withIndex('playerId_type', (q) => q.eq('playerId', args.playerId).eq('data.type', 'reflection'))
      .order('desc')
      .take(REFLECTIONS);
    // Evidence two levels deep, so reflections built on reflections can be unfolded.
    const evidence: Record<string, InspectedMemory> = {};
    let frontier = reflections.flatMap((r) => (r.data.type === 'reflection' ? r.data.relatedMemoryIds : []));
    for (let depth = 0; depth < 2 && frontier.length > 0; depth++) {
      const next: Id<'memories'>[] = [];
      for (const id of frontier) {
        if (evidence[id]) continue;
        const m = await ctx.db.get(id);
        if (!m) continue;
        evidence[id] = inspect(m);
        if (m.data.type === 'reflection') next.push(...m.data.relatedMemoryIds);
      }
      frontier = next;
    }
    const plan = await ctx.db
      .query('agentPlans')
      .withIndex('player_day', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
      .order('desc')
      .first();
    const thought = await ctx.db
      .query('agentThoughts')
      .withIndex('player', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
      .first();
    const places = await ctx.db
      .query('knownPlaces')
      .withIndex('player_object', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
      .collect();
    return {
      dayLengthMs: world.civ?.dayLengthMs ?? GAME_DAY_MS,
      memories: recent.map(inspect),
      reflections: reflections.map(inspect),
      evidence,
      plan: plan && { day: plan.day, summary: plan.summary, blocks: plan.blocks, reason: plan.reason, made: plan._creationTime },
      thought: thought && { thought: thought.thought, action: thought.action, time: thought.time },
      bookkeeping: {
        importanceSinceReflection: agent?.importanceSinceReflection ?? 0,
        lastReflectionAt: agent?.lastReflectionAt,
        planDay: agent?.planDay,
        reactPending: !!agent?.reactPending,
        placesKnown: places.length,
      },
    };
  },
});

/** The latest thought of every agent in the world, for thought bubbles on the map. */
export const thoughts = query({
  args: { worldId: v.id('worlds') },
  handler: async (ctx, args) => {
    const world = await ctx.db.get(args.worldId);
    if (!world) return [];
    const rows = [];
    for (const agent of world.agents) {
      const t = await ctx.db
        .query('agentThoughts')
        .withIndex('player', (q) => q.eq('worldId', args.worldId).eq('playerId', agent.playerId))
        .first();
      if (t) rows.push({ playerId: t.playerId, thought: t.thought, time: t.time });
    }
    return rows;
  },
});

export const dayLengthOf = internalQuery({
  args: { worldId: v.id('worlds') },
  handler: async (ctx, args) => (await ctx.db.get(args.worldId))?.civ?.dayLengthMs ?? GAME_DAY_MS,
});

/** "What comes to mind when they think of …": the agent's own retrieval, without touching. */
export const searchMind = action({
  args: { worldId: v.id('worlds'), playerId, query: v.string() },
  handler: async (ctx, args) => {
    const text = args.query.trim().slice(0, MAX_QUERY_CHARS);
    if (text.length < 2) return [];
    const dayLengthMs = await ctx.runQuery(internal.inspector.dayLengthOf, { worldId: args.worldId });
    const { embedding } = await fetchEmbedding(text);
    const found = await searchMemories(ctx, args.playerId as GameId<'players'>, embedding, 8, {
      dayLengthMs,
      touch: false,
    });
    return found.map((m) => ({ ...inspect(m), scores: m.scores }));
  },
});
