import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery } from '../_generated/server';
import { WorldMap, serializedWorldMap } from './worldMap';
import { rememberConversation } from '../agent/memory';
import { GameId, agentId, conversationId, playerId } from './ids';
import {
  continueConversationMessage,
  leaveConversationMessage,
  startConversationMessage,
} from '../agent/conversation';
import { assertNever } from '../util/assertNever';
import { serializedAgent } from './agent';
import {
  ACTIVITIES,
  ACTIVITY_COOLDOWN,
  CONVERSATION_COOLDOWN,
  PLAYER_CONVERSATION_COOLDOWN,
} from '../constants';
import { distance } from '../util/geometry';
import { insertInput } from './insertInput';
import { api, internal } from '../_generated/api';
import { sleep } from '../util/sleep';
import { serializedPlayer } from './player';
import { CivAction } from './civInputs';
import { conversationGift, conversationResearch } from './agentInputs';
import {
  buildCognitionContext,
  buildCognitionMessages,
  extractResearchTag,
  isFarewell,
  isHoarding,
  parseDecision,
  roomMakingDrop,
} from '../agent/cognition';
import * as embeddingsCache from '../agent/embeddingsCache';
import * as memory from '../agent/memory';
import { runReflection } from '../agent/reflection';
import { runPlanning } from '../agent/planning';
import { chatCompletion, getLLMConfig } from '../util/llm';

// A plan agreed in conversation guides the next decisions for this long (real time).
const AGREED_PLAN_TTL_MS = 5 * 60_000;

function jsonModeEnabled() {
  if (process.env.LLM_JSON_MODE === 'false') return false;
  return ['ollama', 'openai'].includes(getLLMConfig().provider);
}
import { MAX_PROMPT_MEMORIES, SCRATCHPAD_SIZE } from '../constants';

/** Plans the day, or reconsiders the plan after something important (see `agent/planning.ts`). */
export const agentPlan = internalAction({
  args: {
    worldId: v.id('worlds'),
    playerId,
    agentId,
    operationId: v.string(),
    mode: v.union(v.literal('day'), v.literal('react')),
  },
  handler: async (ctx, args) => {
    await runPlanning(ctx, args);
  },
});

/** Steps back and reflects on recent memories (see `agent/reflection.ts`). */
export const agentReflect = internalAction({
  args: { worldId: v.id('worlds'), playerId, agentId, operationId: v.string() },
  handler: async (ctx, args) => {
    await runReflection(ctx, args);
  },
});

export const agentRememberConversation = internalAction({
  args: {
    worldId: v.id('worlds'),
    playerId,
    agentId,
    conversationId,
    operationId: v.string(),
  },
  handler: async (ctx, args) => {
    let importance: number | undefined;
    try {
      const remembered = await rememberConversation(
        ctx,
        args.worldId,
        args.agentId as GameId<'agents'>,
        args.playerId as GameId<'players'>,
        args.conversationId as GameId<'conversations'>,
      );
      importance = remembered?.importance;
    } catch (e: any) {
      // A conversation that started and ended within one engine step is never archived,
      // so there's nothing to remember. Still finish the operation below; otherwise the
      // agent sits idle until ACTION_TIMEOUT.
      console.warn(`Skipping memory of ${args.conversationId}: ${e.message}`);
    }
    await sleep(Math.random() * 1000);
    await ctx.runMutation(api.aiTown.main.sendInput, {
      worldId: args.worldId,
      name: 'finishRememberConversation',
      args: {
        agentId: args.agentId,
        operationId: args.operationId,
        importance,
      },
    });
  },
});

export const agentGenerateMessage = internalAction({
  args: {
    worldId: v.id('worlds'),
    playerId,
    agentId,
    conversationId,
    otherPlayerId: playerId,
    operationId: v.string(),
    type: v.union(v.literal('start'), v.literal('continue'), v.literal('leave')),
    messageUuid: v.string(),
  },
  handler: async (ctx, args) => {
    let completionFn;
    switch (args.type) {
      case 'start':
        completionFn = startConversationMessage;
        break;
      case 'continue':
        completionFn = continueConversationMessage;
        break;
      case 'leave':
        completionFn = leaveConversationMessage;
        break;
      default:
        assertNever(args.type);
    }
    const rawText = await completionFn(
      ctx,
      args.worldId,
      args.conversationId as GameId<'conversations'>,
      args.playerId as GameId<'players'>,
      args.otherPlayerId as GameId<'players'>,
    );

    // Agents can mark a message as teaching or joint research with a trailing tag. The
    // tag is stripped from what people see and becomes an engine action, which validates
    // it (both in this conversation, prerequisites known, etc.).
    const { text: cleaned, research, gift } = extractResearchTag(rawText);
    const text = cleaned || rawText;

    // Once both sides have said goodbye, this message ends the conversation instead of
    // starting another round of "see you there".
    let leaving = args.type === 'leave';
    if (args.type === 'continue' && isFarewell(text)) {
      const previous = await ctx.runQuery(api.messages.listMessages, {
        worldId: args.worldId,
        conversationId: args.conversationId,
      });
      const last = previous[previous.length - 1];
      if (last && last.author !== args.playerId && isFarewell(last.text)) leaving = true;
    }

    await ctx.runMutation(internal.aiTown.agentOperations.agentSendMessage, {
      worldId: args.worldId,
      conversationId: args.conversationId,
      agentId: args.agentId,
      playerId: args.playerId,
      otherPlayerId: args.otherPlayerId,
      research,
      gift,
      text,
      messageUuid: args.messageUuid,
      leaveConversation: leaving,
      operationId: args.operationId,
    });
  },
});

export const agentDoSomething = internalAction({
  args: {
    worldId: v.id('worlds'),
    player: v.object(serializedPlayer),
    agent: v.object(serializedAgent),
    map: v.object(serializedWorldMap),
    otherFreePlayers: v.array(v.object(serializedPlayer)),
    operationId: v.string(),
  },
  handler: async (ctx, args) => {
    const { player, agent } = args;
    const map = new WorldMap(args.map);
    const now = Date.now();
    // Don't try to start a new conversation if we were just in one.
    const justLeftConversation =
      agent.lastConversation && now < agent.lastConversation + CONVERSATION_COOLDOWN;
    // Don't try again if we recently tried to find someone to invite.
    const recentlyAttemptedInvite =
      agent.lastInviteAttempt && now < agent.lastInviteAttempt + CONVERSATION_COOLDOWN;
    const recentActivity = player.activity && now < player.activity.until + ACTIVITY_COOLDOWN;
    // Decide whether to do an activity or wander somewhere.
    if (!player.pathfinding) {
      if (recentActivity || justLeftConversation) {
        await sleep(Math.random() * 1000);
        await ctx.runMutation(api.aiTown.main.sendInput, {
          worldId: args.worldId,
          name: 'finishDoSomething',
          args: {
            operationId: args.operationId,
            agentId: agent.id,
            destination: wanderDestination(map),
          },
        });
        return;
      } else {
        // TODO: have LLM choose the activity & emoji
        const activity = ACTIVITIES[Math.floor(Math.random() * ACTIVITIES.length)];
        await sleep(Math.random() * 1000);
        await ctx.runMutation(api.aiTown.main.sendInput, {
          worldId: args.worldId,
          name: 'finishDoSomething',
          args: {
            operationId: args.operationId,
            agentId: agent.id,
            activity: {
              description: activity.description,
              emoji: activity.emoji,
              until: Date.now() + activity.duration,
            },
          },
        });
        return;
      }
    }
    const invitee =
      justLeftConversation || recentlyAttemptedInvite
        ? undefined
        : await ctx.runQuery(internal.aiTown.agentOperations.findConversationCandidate, {
            now,
            worldId: args.worldId,
            player: args.player,
            otherFreePlayers: args.otherFreePlayers,
          });

    // TODO: We hit a lot of OCC errors on sending inputs in this file. It's
    // easy for them to get scheduled at the same time and line up in time.
    await sleep(Math.random() * 1000);
    await ctx.runMutation(api.aiTown.main.sendInput, {
      worldId: args.worldId,
      name: 'finishDoSomething',
      args: {
        operationId: args.operationId,
        agentId: args.agent.id,
        invitee,
      },
    });
  },
});

function wanderDestination(worldMap: WorldMap) {
  // Wander someonewhere at least one tile away from the edge.
  return {
    x: 1 + Math.floor(Math.random() * (worldMap.width - 2)),
    y: 1 + Math.floor(Math.random() * (worldMap.height - 2)),
  };
}

// These live here rather than in agent.ts so the browser can import the
// Agent class (through world.ts) without pulling in convex/_generated/server.
export const agentSendMessage = internalMutation({
  args: {
    worldId: v.id('worlds'),
    conversationId,
    agentId,
    playerId,
    otherPlayerId: v.optional(playerId),
    research: v.optional(conversationResearch),
    gift: v.optional(conversationGift),
    text: v.string(),
    messageUuid: v.string(),
    leaveConversation: v.boolean(),
    operationId: v.string(),
  },
  handler: async (ctx, args) => {
    if (args.research) {
      await ctx.db.insert('researchLogs', {
        worldId: args.worldId,
        playerId: args.playerId,
        techId: args.research.techId,
        kind: args.research.kind === 'teach' ? 'teaching' : 'collaboration',
        partnerId: args.otherPlayerId,
        text: args.text.slice(0, 400),
      });
    }
    await ctx.db.insert('messages', {
      conversationId: args.conversationId,
      author: args.playerId,
      text: args.text,
      messageUuid: args.messageUuid,
      worldId: args.worldId,
    });
    await insertInput(ctx, args.worldId, 'agentFinishSendingMessage', {
      conversationId: args.conversationId,
      agentId: args.agentId,
      timestamp: Date.now(),
      leaveConversation: args.leaveConversation,
      operationId: args.operationId,
      research: args.research,
      gift: args.gift,
    });
  },
});

export const findConversationCandidate = internalQuery({
  args: {
    now: v.number(),
    worldId: v.id('worlds'),
    player: v.object(serializedPlayer),
    otherFreePlayers: v.array(v.object(serializedPlayer)),
  },
  handler: async (ctx, { now, worldId, player, otherFreePlayers }) => {
    const { position } = player;
    const candidates = [];

    for (const otherPlayer of otherFreePlayers) {
      // Find the latest conversation we're both members of.
      const lastMember = await ctx.db
        .query('participatedTogether')
        .withIndex('edge', (q) =>
          q.eq('worldId', worldId).eq('player1', player.id).eq('player2', otherPlayer.id),
        )
        .order('desc')
        .first();
      if (lastMember) {
        if (now < lastMember.ended + PLAYER_CONVERSATION_COOLDOWN) {
          continue;
        }
      }
      candidates.push({ id: otherPlayer.id, position });
    }

    // Sort by distance and take the nearest candidate.
    candidates.sort((a, b) => distance(a.position, position) - distance(b.position, position));
    return candidates[0]?.id;
  },
});

// ---------------------------------------------------------------------------
// Civilization cognition
// ---------------------------------------------------------------------------

/** Everything `agentThink` needs, read in one query. */
export const cognitionData = internalQuery({
  args: { worldId: v.id('worlds'), agentId, playerId },
  handler: async (ctx, args) => {
    const worldDoc = await ctx.db.get(args.worldId);
    if (!worldDoc) throw new Error(`World ${args.worldId} not found`);
    const { _id, _creationTime, historicalLocations: _h, ...world } = worldDoc;
    const mapDoc = await ctx.db
      .query('maps')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId))
      .unique();
    if (!mapDoc) throw new Error(`No map for world ${args.worldId}`);
    const { _id: _m, _creationTime: _mc, worldId: _w, ...map } = mapDoc;
    const descriptions = await ctx.db
      .query('playerDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId))
      .collect();
    const agentDescription = await ctx.db
      .query('agentDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId).eq('agentId', args.agentId))
      .first();
    const scratchpad = await ctx.db
      .query('agentScratchpad')
      .withIndex('player', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
      .order('desc')
      .take(SCRATCHPAD_SIZE);
    const lastHypothesis = await ctx.db
      .query('researchLogs')
      .withIndex('player', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
      .order('desc')
      .filter((q) => q.eq(q.field('kind'), 'hypothesis'))
      .first();
    const agent = world.agents.find((a) => a.id === args.agentId);
    // The plan agreed in the latest conversation, if it's still fresh and not yet acted on.
    const lastTalk = await ctx.db
      .query('memories')
      .withIndex('playerId_type', (q) => q.eq('playerId', args.playerId).eq('data.type', 'conversation'))
      .order('desc')
      .first();
    const planMatch = lastTalk?.description.match(/plan:\s*(.+?)\s*$/i);
    const agreedPlan =
      planMatch &&
      !/^none\b/i.test(planMatch[1]) &&
      Date.now() - lastTalk!._creationTime < AGREED_PLAN_TTL_MS &&
      !scratchpad.some((s) => s.kind === 'success' && s._creationTime > lastTalk!._creationTime && !['talk', 'eat', 'forage'].includes(s.action))
        ? {
            text: planMatch[1].slice(0, 160),
            with: lastTalk!.data.type === 'conversation' ? lastTalk!.data.playerIds : [],
          }
        : undefined;
    // The latest daily plan; the context only uses it if it's for today.
    const latestPlan = await ctx.db
      .query('agentPlans')
      .withIndex('player_day', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
      .order('desc')
      .first();
    // What this agent has seen of the world, and when (may be out of date).
    const places = await ctx.db
      .query('knownPlaces')
      .withIndex('player_object', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
      .collect();
    return {
      knownPlaces: places.map(({ objectId, state, seenAt }) => ({ objectId, state, seenAt })),
      agreedPlan,
      dayPlan: latestPlan ? { day: latestPlan.day, summary: latestPlan.summary, blocks: latestPlan.blocks } : undefined,
      world,
      map,
      names: Object.fromEntries(descriptions.map((d) => [d.playerId, d.name])),
      identity: agentDescription?.identity ?? '',
      plan: agentDescription?.plan ?? '',
      goalTechId: agent?.goalTechId,
      scratchpad: scratchpad.map(({ kind, action, text }) => ({ kind, action, text })),
      lastHypothesis: lastHypothesis?.text,
    };
  },
});

/** Keeps the agent's latest thought (one row per agent) for the inspector. */
export const recordThought = internalMutation({
  args: { worldId: v.id('worlds'), playerId, thought: v.string(), action: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query('agentThoughts')
      .withIndex('player', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
      .first();
    const row = { ...args, thought: args.thought.slice(0, 300), action: args.action.slice(0, 200), time: Date.now() };
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert('agentThoughts', row);
  },
});

/** Records the agent's reasoning (non-engine text) and any parse failure. */
export const recordCognition = internalMutation({
  args: {
    worldId: v.id('worlds'),
    playerId,
    techId: v.optional(v.string()),
    hypothesis: v.optional(v.string()),
    failure: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (args.hypothesis && args.techId) {
      const previous = await ctx.db
        .query('researchLogs')
        .withIndex('player', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
        .order('desc')
        .first();
      if (previous?.text !== args.hypothesis.slice(0, 400)) {
        await ctx.db.insert('researchLogs', {
          worldId: args.worldId,
          playerId: args.playerId,
          techId: args.techId,
          kind: 'hypothesis',
          text: args.hypothesis.slice(0, 400),
        });
      }
    }
    if (args.failure) {
      await ctx.db.insert('agentScratchpad', {
        worldId: args.worldId,
        playerId: args.playerId,
        kind: 'failure',
        action: 'think',
        text: args.failure.slice(0, 300),
      });
      const rows = await ctx.db
        .query('agentScratchpad')
        .withIndex('player', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
        .order('desc')
        .collect();
      for (const row of rows.slice(SCRATCHPAD_SIZE)) {
        await ctx.db.delete(row._id);
      }
    }
  },
});

export const agentThink = internalAction({
  args: {
    worldId: v.id('worlds'),
    agentId,
    playerId,
    operationId: v.string(),
  },
  handler: async (ctx, args) => {
    // Whatever happens below, the operation must be completed so the agent isn't stuck
    // until ACTION_TIMEOUT. Default to waiting; the engine's cooldown spaces out retries.
    let action: CivAction = { kind: 'wait' };
    let goalTechId: string | undefined;
    let failure: string | undefined;
    let hypothesis: string | undefined;
    let thought: string | undefined;
    try {
      const raw = await ctx.runQuery(internal.aiTown.agentOperations.cognitionData, {
        worldId: args.worldId,
        agentId: args.agentId,
        playerId: args.playerId,
      });
      const context = buildCognitionContext(
        { ...raw, map: new WorldMap(raw.map), playerId: args.playerId },
        Date.now(),
      );
      let memories: string[] = [];
      try {
        const topic = context.goal ? `working toward ${context.goal.name}` : 'surviving and making progress';
        const embedding = await embeddingsCache.fetch(ctx, `${context.name} is ${topic}`);
        const found = await memory.searchMemories(
          ctx,
          args.playerId as GameId<'players'>,
          embedding,
          MAX_PROMPT_MEMORIES,
          { dayLengthMs: raw.world.civ?.dayLengthMs },
        );
        memories = found.slice(0, MAX_PROMPT_MEMORIES).map((m) => m.description);
      } catch (e: any) {
        // Memories are a nice-to-have; never let an embedding outage stop the agent.
        console.warn(`Skipping memories for ${args.playerId}: ${e.message}`);
      }
      const { content } = await chatCompletion({
        messages: buildCognitionMessages(context, memories),
        // Room for the JSON plus a short thought; 350 cut llama3.1 off mid-object.
        max_tokens: 500,
        // Ask the server to constrain output to JSON where it supports that (Ollama and
        // OpenAI). Set LLM_JSON_MODE=false to turn it off for other providers.
        ...(jsonModeEnabled() ? { response_format: { type: 'json_object' as const } } : {}),
        temperature: 0.4,
      });
      const parsed = parseDecision(content);
      if (parsed.ok) {
        action = parsed.decision.action;
        goalTechId = parsed.decision.goalTechId;
        // Two identical failures already: don't try that kind of action a third time,
        // follow the instinct (the computed hint) instead.
        const failedKinds = context.repeatedFailures.map((f) => f.split(':')[0]);
        if (
          context.suggestion &&
          failedKinds.includes(action.kind) &&
          JSON.stringify(context.suggestion.action) !== JSON.stringify(action)
        ) {
          console.log(
            `${context.name} keeps failing at ${action.kind}; following the hint ${JSON.stringify(context.suggestion.action)} instead.`,
          );
          action = context.suggestion.action;
        }
        // Gathering more of something already carried in plenty: do the hint instead.
        if (
          context.suggestion &&
          isHoarding({ world: raw.world, playerId: args.playerId }, context, action as any) &&
          JSON.stringify(context.suggestion.action) !== JSON.stringify(action)
        ) {
          console.log(`${context.name} already carries plenty; following the hint ${JSON.stringify(context.suggestion.action)} instead.`);
          action = context.suggestion.action;
        }
        // A gather the pack can't hold even one more of: set something down first.
        const makeRoom = roomMakingDrop({ world: raw.world, playerId: args.playerId }, context, action as any);
        if (makeRoom) {
          console.log(`${context.name}'s pack is full; ${JSON.stringify(makeRoom.action)} before gathering.`);
          action = makeRoom.action;
        }
        // Only explicit hypotheses are kept (not every passing thought), and only when
        // the idea changed, so research logs stay meaningful and small.
        hypothesis = parsed.decision.hypothesis || undefined;
        console.log(`${context.name} thinks: ${parsed.decision.thought} -> ${JSON.stringify(action)}`);
        thought = parsed.decision.thought;
      } else {
        failure = parsed.reason;
      }
    } catch (e: any) {
      console.error(`agentThink failed for ${args.playerId}: ${e.message}`);
      failure = `Your mind went blank (${String(e.message).slice(0, 120)}).`;
    }
    if (thought) {
      await ctx.runMutation(internal.aiTown.agentOperations.recordThought, {
        worldId: args.worldId,
        playerId: args.playerId,
        thought,
        action: JSON.stringify(action),
      });
    }
    const techId =
      goalTechId ??
      (action.kind === 'research' ? action.techId : undefined);
    if (failure || (hypothesis && techId)) {
      await ctx.runMutation(internal.aiTown.agentOperations.recordCognition, {
        worldId: args.worldId,
        playerId: args.playerId,
        techId,
        hypothesis,
        failure,
      });
    }
    await ctx.runMutation(api.aiTown.main.sendInput, {
      worldId: args.worldId,
      name: 'finishCivAction',
      args: { operationId: args.operationId, agentId: args.agentId, action, goalTechId },
    });
  },
});
