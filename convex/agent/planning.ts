import { v } from 'convex/values';
import { ActionCtx, internalMutation, internalQuery } from '../_generated/server';
import { Id } from '../_generated/dataModel';
import { api, internal } from '../_generated/api';
import { GameId, playerId } from '../aiTown/ids';
import { WorldMap } from '../aiTown/worldMap';
import { chatCompletion, getLLMConfig } from '../util/llm';
import * as embeddingsCache from './embeddingsCache';
import { buildCognitionContext } from './cognition';
import { searchMemories } from './memory';
import {
  DayPlan,
  PlanContext,
  REACT_IMPORTANCE,
  dayPlanPrompt,
  describePlan,
  parsePlan,
  reactionPrompt,
} from './planPrompts';

const MEMORIES_FOR_PLANNING = 3;

function jsonMode() {
  if (process.env.LLM_JSON_MODE === 'false') return {};
  return ['ollama', 'openai'].includes(getLLMConfig().provider)
    ? { response_format: { type: 'json_object' as const } }
    : {};
}

/** Today's and yesterday's plans, and what important things happened since today's. */
export const planningData = internalQuery({
  args: { worldId: v.id('worlds'), playerId, day: v.number() },
  handler: async (ctx, args) => {
    const plansFor = (day: number) =>
      ctx.db
        .query('agentPlans')
        .withIndex('player_day', (q) =>
          q.eq('worldId', args.worldId).eq('playerId', args.playerId).eq('day', day),
        )
        .order('desc')
        .first();
    const today = await plansFor(args.day);
    const yesterday = await plansFor(args.day - 1);
    const since = today?._creationTime ?? 0;
    const recent = await ctx.db
      .query('memories')
      .withIndex('playerId', (q) => q.eq('playerId', args.playerId))
      .order('desc')
      .take(30);
    const happened = recent
      .filter((m) => m._creationTime > since && m.importance >= REACT_IMPORTANCE && m.data.type !== 'plan')
      .map((m) => m.description)
      .slice(0, 3);
    return {
      today: today && { day: today.day, summary: today.summary, blocks: today.blocks },
      yesterday: yesterday?.summary,
      happened,
    };
  },
});

/** Stores a plan, and the plan as a memory (the paper keeps plans in the memory stream). */
export const savePlan = internalMutation({
  args: {
    worldId: v.id('worlds'),
    playerId,
    day: v.number(),
    summary: v.string(),
    blocks: v.array(v.object({ from: v.number(), to: v.number(), activity: v.string() })),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert('agentPlans', args);
    await ctx.db.insert('memories', {
      playerId: args.playerId,
      description: describePlan(args),
      importance: args.reason ? 6 : 4,
      lastAccess: Date.now(),
      data: { type: 'plan', day: args.day },
    });
  },
});

/**
 * Makes or revises an agent's plan for the day. `mode: 'day'` writes the morning plan;
 * `mode: 'react'` shows the current plan and what just happened and lets the model keep
 * it or re-plan the rest of the day. One LLM call either way. Always reports back with
 * `finishPlan`, so a failure never leaves the agent locked.
 */
export async function runPlanning(
  ctx: ActionCtx,
  args: {
    worldId: Id<'worlds'>;
    playerId: string;
    agentId: string;
    operationId: string;
    mode: 'day' | 'react';
  },
) {
  let day: number | undefined;
  let outcome = 'failed';
  try {
    const raw = await ctx.runQuery(internal.aiTown.agentOperations.cognitionData, {
      worldId: args.worldId,
      agentId: args.agentId,
      playerId: args.playerId,
    });
    const now = Date.now();
    const cognition = buildCognitionContext(
      { ...raw, map: new WorldMap(raw.map), playerId: args.playerId },
      now,
    );
    day = cognition.day;
    const data = await ctx.runQuery(internal.agent.planning.planningData, {
      worldId: args.worldId,
      playerId: args.playerId,
      day,
    });
    let memories: string[] = [];
    try {
      const embedding = await embeddingsCache.fetch(
        ctx,
        `${cognition.name}'s priorities, worries and plans for today`,
      );
      const found = await searchMemories(
        ctx,
        args.playerId as GameId<'players'>,
        embedding,
        MEMORIES_FOR_PLANNING,
        { dayLengthMs: raw.world.civ?.dayLengthMs },
      );
      memories = found.map((m) => m.description.slice(0, 200));
    } catch (e: any) {
      console.warn(`Planning without memories for ${args.playerId}: ${e.message}`);
    }
    const context: PlanContext = {
      name: cognition.name,
      identity: cognition.identity,
      aims: cognition.plan,
      date: cognition.date,
      hour: cognition.hour,
      hunger: cognition.hunger,
      energy: cognition.energy,
      inventory: cognition.inventory,
      known: cognition.known,
      frontier: cognition.frontier.slice(0, 3).map((f) => ({ name: f.name, insight: f.insight })),
      bottlenecks: cognition.bottlenecks.slice(0, 3),
      buildable: cognition.buildable.map((b) => b.name),
      yesterday: data.yesterday,
      memories,
    };
    const reacting = args.mode === 'react' && data.today && data.happened.length > 0;
    if (args.mode === 'react' && !reacting) {
      outcome = 'nothing to react to';
    } else {
      const { content } = await chatCompletion({
        messages: reacting
          ? reactionPrompt(context, data.today as DayPlan, data.happened)
          : dayPlanPrompt(context),
        max_tokens: 600,
        temperature: 0.5,
        ...jsonMode(),
      });
      const parsed = parsePlan(content, cognition.hour);
      if (!parsed) {
        outcome = 'unparseable';
        console.warn(`Unusable plan from ${cognition.name}: ${content.slice(0, 200)}`);
      } else if (parsed.keep) {
        outcome = 'kept';
      } else {
        await ctx.runMutation(internal.agent.planning.savePlan, {
          worldId: args.worldId,
          playerId: args.playerId,
          day,
          summary: parsed.summary,
          blocks: parsed.blocks,
          reason: reacting ? data.happened[0].slice(0, 200) : undefined,
        });
        outcome = reacting ? 're-planned' : 'planned';
        console.log(
          `${cognition.name} ${outcome} day ${day}: ${parsed.summary} | ${parsed.blocks
            .map((b) => `${b.from}-${b.to} ${b.activity}`)
            .join(' | ')}`,
        );
      }
    }
  } catch (e: any) {
    console.error(`Planning failed for ${args.playerId}: ${e.message}`);
  }
  await ctx.runMutation(api.aiTown.main.sendInput, {
    worldId: args.worldId,
    name: 'finishPlan',
    args: { agentId: args.agentId, operationId: args.operationId, day, outcome },
  });
}
