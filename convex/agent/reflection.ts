import { v } from 'convex/values';
import { ActionCtx, internalQuery } from '../_generated/server';
import { Id } from '../_generated/dataModel';
import { api, internal } from '../_generated/api';
import { GameId, playerId } from '../aiTown/ids';
import { GAME_DAY_MS } from '../../data/calendar';
import { chatCompletion, fetchEmbedding, fetchEmbeddingBatch, getLLMConfig } from '../util/llm';
import { searchMemories } from './memory';
import { cosineSimilarity } from './memoryStream';
import {
  EVIDENCE_PER_QUESTION,
  RECENT_FOR_QUESTIONS,
  REFLECTION_THRESHOLD,
  importanceSinceReflection,
  insightsPrompt,
  parseInsights,
  parseQuestions,
  questionsPrompt,
} from './reflectionPrompts';

// New insights this close (cosine) to a recent reflection add nothing and are skipped.
const DUPLICATE_REFLECTION_SIMILARITY = 0.9;
const RECENT_REFLECTIONS_TO_COMPARE = 20;
// How far back to look when re-checking the importance total in the database.
const IMPORTANCE_LOOKBACK = 200;

function jsonMode() {
  if (process.env.LLM_JSON_MODE === 'false') return {};
  return ['ollama', 'openai'].includes(getLLMConfig().provider)
    ? { response_format: { type: 'json_object' as const } }
    : {};
}

/** What a reflection needs, read in one query. */
export const reflectionData = internalQuery({
  args: { worldId: v.id('worlds'), playerId },
  handler: async (ctx, args) => {
    const world = await ctx.db.get(args.worldId);
    if (!world) throw new Error(`World ${args.worldId} not found`);
    const description = await ctx.db
      .query('playerDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
      .first();
    const recent = await ctx.db
      .query('memories')
      .withIndex('playerId', (q) => q.eq('playerId', args.playerId))
      .order('desc')
      .take(IMPORTANCE_LOOKBACK);
    const lastReflection = await ctx.db
      .query('memories')
      .withIndex('playerId_type', (q) =>
        q.eq('playerId', args.playerId).eq('data.type', 'reflection'),
      )
      .order('desc')
      .first();
    // Recent reflections' embeddings, so a new insight that only restates one is skipped.
    const earlier = await ctx.db
      .query('memories')
      .withIndex('playerId_type', (q) => q.eq('playerId', args.playerId).eq('data.type', 'reflection'))
      .order('desc')
      .take(RECENT_REFLECTIONS_TO_COMPARE);
    const earlierEmbeddings: number[][] = [];
    for (const r of earlier) {
      if (!r.embeddingId) continue;
      const e = await ctx.db.get(r.embeddingId);
      if (e) earlierEmbeddings.push(e.embedding);
    }
    return {
      name: description?.name ?? args.playerId,
      earlierEmbeddings,
      dayLengthMs: world.civ?.dayLengthMs ?? GAME_DAY_MS,
      pending: importanceSinceReflection(
        recent.map((m) => ({
          _creationTime: m._creationTime,
          importance: m.importance,
          type: m.data.type,
        })),
        lastReflection?._creationTime,
      ),
      // Everything recent, earlier reflections included (as in the paper).
      statements: recent.slice(0, RECENT_FOR_QUESTIONS).map((m) => m.description),
    };
  },
});

/**
 * Runs one reflection for an agent (its operation lock is held by the engine meanwhile):
 * 3 focal questions from recent memories, then for each question the memories that best
 * answer it and up to two insights citing them. Four LLM calls and one embedding batch.
 * Always reports back with `finishReflection`, even on failure, so the agent never stalls.
 */
export async function runReflection(
  ctx: ActionCtx,
  args: { worldId: Id<'worlds'>; playerId: string; agentId: string; operationId: string },
) {
  let pending = 0;
  let stored = 0;
  try {
    const data = await ctx.runQuery(internal.agent.reflection.reflectionData, {
      worldId: args.worldId,
      playerId: args.playerId,
    });
    pending = data.pending;
    if (data.pending >= REFLECTION_THRESHOLD && data.statements.length >= 5) {
      stored = await reflect(ctx, args.playerId as GameId<'players'>, data);
      pending = 0;
    }
  } catch (e: any) {
    console.error(`Reflection failed for ${args.playerId}: ${e.message}`);
  }
  await ctx.runMutation(api.aiTown.main.sendInput, {
    worldId: args.worldId,
    name: 'finishReflection',
    args: {
      agentId: args.agentId,
      operationId: args.operationId,
      pendingImportance: pending,
      stored,
    },
  });
}

async function reflect(
  ctx: ActionCtx,
  playerId: GameId<'players'>,
  data: { name: string; dayLengthMs: number; statements: string[]; earlierEmbeddings: number[][] },
): Promise<number> {
  const { content: questionText } = await chatCompletion({
    messages: questionsPrompt(data.name, data.statements),
    max_tokens: 300,
    temperature: 0.4,
    ...jsonMode(),
  });
  const questions = parseQuestions(questionText);
  console.log(`${data.name} reflects on: ${JSON.stringify(questions)}`);

  const insights: Array<{
    description: string;
    importance: number;
    relatedMemoryIds: Id<'memories'>[];
  }> = [];
  for (const question of questions) {
    const { embedding } = await fetchEmbedding(question);
    // Evidence may include earlier reflections, which is what makes reflections a tree.
    const evidence = await searchMemories(ctx, playerId, embedding, EVIDENCE_PER_QUESTION, {
      dayLengthMs: data.dayLengthMs,
    });
    if (evidence.length === 0) continue;
    const { content } = await chatCompletion({
      messages: insightsPrompt(
        data.name,
        question,
        evidence.map((m) => m.description),
      ),
      max_tokens: 500,
      temperature: 0.4,
      ...jsonMode(),
    });
    for (const insight of parseInsights(content, evidence.length)) {
      const cited =
        insight.because.length > 0 ? insight.because : evidence.map((_, i) => i).slice(0, 2);
      insights.push({
        description: insight.insight,
        importance: insight.importance,
        relatedMemoryIds: cited.map((i) => evidence[i]._id),
      });
    }
  }
  if (insights.length === 0) return 0;
  const { embeddings } = await fetchEmbeddingBatch(insights.map((i) => i.description));
  // Keep only insights that say something new, compared with recent reflections and with
  // each other (small models love restating "conversations with Pete are productive").
  const kept: Array<(typeof insights)[number] & { embedding: number[] }> = [];
  const seen = [...data.earlierEmbeddings];
  insights.forEach((insight, idx) => {
    const embedding = embeddings[idx];
    if (seen.some((e) => cosineSimilarity(e, embedding) >= DUPLICATE_REFLECTION_SIMILARITY)) return;
    seen.push(embedding);
    kept.push({ ...insight, embedding });
  });
  if (kept.length < insights.length) {
    console.log(`${data.name}: skipped ${insights.length - kept.length} insight(s) that repeated earlier ones.`);
  }
  if (kept.length === 0) return 0;
  await ctx.runMutation(internal.agent.memory.insertReflectionMemories, {
    playerId,
    reflections: kept,
  });
  console.log(`${data.name} reflected: ${kept.map((i) => i.description).join(' | ')}`);
  return kept.length;
}
