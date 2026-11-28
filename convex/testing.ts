import { Id, TableNames } from './_generated/dataModel';
import { internal } from './_generated/api';
import {
  DatabaseReader,
  internalAction,
  internalMutation,
  mutation,
  query,
} from './_generated/server';
import { v } from 'convex/values';
import schema from './schema';
import { DELETE_BATCH_SIZE } from './constants';
import { kickEngine, startEngine, stopEngine } from './aiTown/main';
import { insertInput } from './aiTown/insertInput';
import { fetchEmbedding } from './util/llm';
import { chatCompletion } from './util/llm';
import { startConversationMessage } from './agent/conversation';
import { GameId } from './aiTown/ids';
import { ERA_IDS, isEraId } from '../data/techTree';

// Clear all of the tables except for the embeddings cache.
const excludedTables: Array<TableNames> = ['embeddingsCache'];

export const wipeAllTables = internalMutation({
  handler: async (ctx) => {
    for (const tableName of Object.keys(schema.tables)) {
      if (excludedTables.includes(tableName as TableNames)) {
        continue;
      }
      await ctx.scheduler.runAfter(0, internal.testing.deletePage, { tableName, cursor: null });
    }
  },
});

export const deletePage = internalMutation({
  args: {
    tableName: v.string(),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    const results = await ctx.db
      .query(args.tableName as TableNames)
      .paginate({ cursor: args.cursor, numItems: DELETE_BATCH_SIZE });
    for (const row of results.page) {
      await ctx.db.delete(row._id);
    }
    if (!results.isDone) {
      await ctx.scheduler.runAfter(0, internal.testing.deletePage, {
        tableName: args.tableName,
        cursor: results.continueCursor,
      });
    }
  },
});

export const kick = internalMutation({
  handler: async (ctx) => {
    const { worldStatus } = await getDefaultWorld(ctx.db);
    await kickEngine(ctx, worldStatus.worldId);
  },
});

export const stopAllowed = query({
  handler: async () => {
    return !process.env.STOP_NOT_ALLOWED;
  },
});

export const stop = mutation({
  handler: async (ctx) => {
    if (process.env.STOP_NOT_ALLOWED) throw new Error('Stop not allowed');
    const { worldStatus, engine } = await getDefaultWorld(ctx.db);
    if (worldStatus.status === 'inactive' || worldStatus.status === 'stoppedByDeveloper') {
      if (engine.running) {
        throw new Error(`Engine ${engine._id} isn't stopped?`);
      }
      console.debug(`World ${worldStatus.worldId} is already inactive`);
      return;
    }
    console.log(`Stopping engine ${engine._id}...`);
    await ctx.db.patch(worldStatus._id, { status: 'stoppedByDeveloper' });
    await stopEngine(ctx, worldStatus.worldId);
  },
});

export const resume = mutation({
  handler: async (ctx) => {
    const { worldStatus, engine } = await getDefaultWorld(ctx.db);
    if (worldStatus.status === 'running') {
      if (!engine.running) {
        throw new Error(`Engine ${engine._id} isn't running?`);
      }
      console.debug(`World ${worldStatus.worldId} is already running`);
      return;
    }
    console.log(
      `Resuming engine ${engine._id} for world ${worldStatus.worldId} (state: ${worldStatus.status})...`,
    );
    await ctx.db.patch(worldStatus._id, { status: 'running' });
    await startEngine(ctx, worldStatus.worldId);
  },
});

export const archive = internalMutation({
  handler: async (ctx) => {
    const { worldStatus, engine } = await getDefaultWorld(ctx.db);
    if (engine.running) {
      throw new Error(`Engine ${engine._id} is still running!`);
    }
    console.log(`Archiving world ${worldStatus.worldId}...`);
    await ctx.db.patch(worldStatus._id, { isDefault: false });
  },
});

async function getDefaultWorld(db: DatabaseReader) {
  const worldStatus = await db
    .query('worldStatus')
    .filter((q) => q.eq(q.field('isDefault'), true))
    .first();
  if (!worldStatus) {
    throw new Error(
      'No default world found. Initialize one with `npx convex run init` (or `npm run predev`).',
    );
  }
  const engine = await db.get(worldStatus.engineId);
  if (!engine) {
    throw new Error(`Engine ${worldStatus.engineId} not found`);
  }
  return { worldStatus, engine };
}

export const debugCreatePlayers = internalMutation({
  args: {
    numPlayers: v.number(),
  },
  handler: async (ctx, args) => {
    const { worldStatus } = await getDefaultWorld(ctx.db);
    for (let i = 0; i < args.numPlayers; i++) {
      const inputId = await insertInput(ctx, worldStatus.worldId, 'join', {
        name: `Robot${i}`,
        description: `This player is a robot.`,
        character: `f${1 + (i % 8)}`,
      });
    }
  },
});

export const randomPositions = internalMutation({
  handler: async (ctx) => {
    const { worldStatus } = await getDefaultWorld(ctx.db);
    const map = await ctx.db
      .query('maps')
      .withIndex('worldId', (q) => q.eq('worldId', worldStatus.worldId))
      .unique();
    if (!map) {
      throw new Error(`No map for world ${worldStatus.worldId}`);
    }
    const world = await ctx.db.get(worldStatus.worldId);
    if (!world) {
      throw new Error(`No world for world ${worldStatus.worldId}`);
    }
    for (const player of world.players) {
      await insertInput(ctx, world._id, 'moveTo', {
        playerId: player.id,
        destination: {
          x: 1 + Math.floor(Math.random() * (map.width - 2)),
          y: 1 + Math.floor(Math.random() * (map.height - 2)),
        },
      });
    }
  },
});

export const testEmbedding = internalAction({
  args: { input: v.string() },
  handler: async (_ctx, args) => {
    return await fetchEmbedding(args.input);
  },
});

export const testCompletion = internalAction({
  args: {},
  handler: async (ctx, args) => {
    return await chatCompletion({
      messages: [
        { content: 'You are helpful', role: 'system' },
        { content: 'Where is pizza?', role: 'user' },
      ],
    });
  },
});

export const testConvo = internalAction({
  args: {},
  handler: async (ctx, args) => {
    const a: any = (await startConversationMessage(
      ctx,
      'm1707m46wmefpejw1k50rqz7856qw3ew' as Id<'worlds'>,
      'c:115' as GameId<'conversations'>,
      'p:0' as GameId<'players'>,
      'p:6' as GameId<'players'>,
    )) as any;
    return await a.readAll();
  },
});

// --- Civilization debugging -------------------------------------------------------------
// e.g. npx convex run testing:unlockEra '{"era": "transport"}'
export const unlockEra = internalMutation({
  args: { era: v.string() },
  handler: async (ctx, args) => {
    if (!isEraId(args.era)) {
      throw new Error(`Unknown era "${args.era}". Eras: ${ERA_IDS.join(', ')}`);
    }
    const { worldStatus } = await getDefaultWorld(ctx.db);
    return await insertInput(ctx, worldStatus.worldId, 'debugUnlockEra', { era: args.era });
  },
});

// e.g. npx convex run testing:grantItems '{"items": {"wood": 10, "flint": 5}}'
export const grantItems = internalMutation({
  args: { playerId: v.optional(v.string()), items: v.record(v.string(), v.number()) },
  handler: async (ctx, args) => {
    const { worldStatus } = await getDefaultWorld(ctx.db);
    return await insertInput(ctx, worldStatus.worldId, 'debugGrantItems', args);
  },
});

// Brings back someone who died, exactly as they were archived (knowledge, research, age,
// needs and belongings). e.g. npx convex run testing:restorePlayer '{"playerId": "p:63"}'
export const restorePlayer = internalMutation({
  args: { playerId: v.string() },
  handler: async (ctx, args) => {
    const { worldStatus } = await getDefaultWorld(ctx.db);
    const worldId = worldStatus.worldId;
    const strip = <T extends { _id: unknown; _creationTime: unknown; worldId: unknown }>(doc: T) => {
      const { _id, _creationTime, worldId: _w, ...rest } = doc;
      return rest;
    };
    const player = await ctx.db
      .query('archivedPlayers')
      .withIndex('worldId', (q) => q.eq('worldId', worldId).eq('id', args.playerId))
      .order('desc')
      .first();
    if (!player) throw new Error(`No archived player ${args.playerId}.`);
    const agent = (await ctx.db
      .query('archivedAgents')
      .withIndex('worldId', (q) => q.eq('worldId', worldId))
      .collect()).filter((a) => a.playerId === args.playerId).pop();
    if (!agent) throw new Error(`No archived agent for ${args.playerId}.`);
    const playerDescription = await ctx.db
      .query('playerDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', worldId).eq('playerId', args.playerId))
      .first();
    const agentDescription = await ctx.db
      .query('agentDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', worldId).eq('agentId', agent.id))
      .first();
    if (!playerDescription || !agentDescription) throw new Error(`Descriptions for ${args.playerId} are gone.`);
    return await insertInput(ctx, worldId, 'debugRestorePlayer', {
      player: strip(player),
      agent: strip(agent),
      playerDescription: strip(playerDescription),
      agentDescription: strip(agentDescription),
    });
  },
});

// Removes someone from the band as a death. e.g.
// npx convex run testing:killPlayer '{"playerId": "p:61", "cause": "a fever"}'
export const killPlayer = internalMutation({
  args: { playerId: v.string(), cause: v.string() },
  handler: async (ctx, args) => {
    const { worldStatus } = await getDefaultWorld(ctx.db);
    return await insertInput(ctx, worldStatus.worldId, 'debugKillPlayer', args);
  },
});

// After switching embedding models, old vectors don't match new ones: drop them (and the
// cache) so the embedding cron re-indexes every memory with the new model, a batch at a time.
// npx convex run testing:reindexMemories '{}'
export const reindexMemories = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args): Promise<string> => {
    const page = await ctx.db.query('memories').paginate({ cursor: args.cursor ?? null, numItems: 200 });
    for (const m of page.page) {
      if (!m.embeddingId) continue;
      const e = await ctx.db.get(m.embeddingId);
      if (e) await ctx.db.delete(m.embeddingId);
      await ctx.db.patch(m._id, { embeddingId: undefined });
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.testing.reindexMemories, { cursor: page.continueCursor });
      return 'continuing';
    }
    for (const c of await ctx.db.query('embeddingsCache').take(4000)) await ctx.db.delete(c._id);
    return 'done';
  },
});

// Starts the engine whatever state the world says it's in (e.g. after importing a world
// into a new deployment). npx convex run testing:restart '{}'
export const restart = internalMutation({
  handler: async (ctx) => {
    const { worldStatus, engine } = await getDefaultWorld(ctx.db);
    if (engine.running) return 'already running';
    await ctx.db.patch(worldStatus._id, { status: 'running' });
    await startEngine(ctx, worldStatus.worldId);
    return 'started';
  },
});

