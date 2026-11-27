// Reflection (Park et al. 2023, section 4.2): once enough has happened, an agent steps back,
// asks itself a few high-level questions about its recent experience, retrieves the memories
// that bear on each, and writes insights that cite those memories as evidence. Insights are
// stored back in the memory stream, so later reflections can build on earlier ones.
//
// This file holds the pure parts: thresholds, prompts and tolerant parsers. The action that
// calls the LLM lives in `reflection.ts`.

import { clampImportance } from './memoryStream';
import type { LLMMessage } from '../util/llm';

/** Summed importance of new memories that triggers a reflection (the paper's 150). */
export const REFLECTION_THRESHOLD = 150;
/** At most one reflection per this many game hours, however eventful things get. */
export const REFLECTION_COOLDOWN_GAME_HOURS = 4;
/** Focal questions per reflection (the paper's 3). */
export const REFLECTION_QUESTIONS = 3;
/**
 * Insights per question. The paper asks for 5; two keeps a reflection to four LLM calls and
 * a handful of memories, which a local 7B model handles reliably.
 */
export const INSIGHTS_PER_QUESTION = 2;
/**
 * Recent memories shown when choosing questions. The paper uses 100; small local models
 * often run with a 2-4k token context, so we show fewer, trimmed.
 */
export const RECENT_FOR_QUESTIONS = 40;
/** Memories retrieved as evidence for each question. */
export const EVIDENCE_PER_QUESTION = 8;

const STATEMENT_CHARS = 180;

function trim(text: string) {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > STATEMENT_CHARS ? `${oneLine.slice(0, STATEMENT_CHARS - 1)}…` : oneLine;
}

export function questionsPrompt(name: string, statements: string[]): LLMMessage[] {
  const lines = [
    `Statements about ${name}, an early human in a small band, most recent first:`,
    ...statements.map((s, i) => `${i + 1}. ${trim(s)}`),
    '',
    `Given only the information above, what are the ${REFLECTION_QUESTIONS} most salient high-level questions we can answer about ${name}, the people around them, and their situation?`,
    `Reply with JSON only: {"questions": ["...", "...", "..."]}`,
  ];
  return [{ role: 'user', content: lines.join('\n') }];
}

export function insightsPrompt(name: string, question: string, statements: string[]): LLMMessage[] {
  const lines = [
    `Statements about ${name}:`,
    ...statements.map((s, i) => `${i + 1}. ${trim(s)}`),
    '',
    `Question: ${question}`,
    `What ${INSIGHTS_PER_QUESTION} high-level insights can you infer from the statements above? Write each in ${name}'s own voice ("I ..."), as a lasting belief or lesson rather than a summary of one event.`,
    `For each, list the numbers of the statements it rests on, and rate its importance to ${name} from 1 (mundane) to 10 (life-changing).`,
    `Reply with JSON only: {"insights": [{"insight": "...", "because": [1, 3], "importance": 6}]}`,
  ];
  return [{ role: 'user', content: lines.join('\n') }];
}

/** Pulls the first JSON object or array out of a model reply, tolerating chatter around it. */
function parseLooseJson(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  for (const [open, close] of [
    ['{', '}'],
    ['[', ']'],
  ] as const) {
    const start = cleaned.indexOf(open);
    const end = cleaned.lastIndexOf(close);
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        // Try the other bracket kind, then give up.
      }
    }
  }
  return undefined;
}

/** The focal questions from a reply: JSON if possible, otherwise question-like lines. */
export function parseQuestions(text: string): string[] {
  const json = parseLooseJson(text) as any;
  let raw: unknown[] = [];
  if (Array.isArray(json)) raw = json;
  else if (json && Array.isArray(json.questions)) raw = json.questions;
  let questions = raw
    .map((q: any) =>
      typeof q === 'string' ? q : typeof q?.question === 'string' ? q.question : '',
    )
    .map((q) => q.trim())
    .filter((q) => q.length > 5);
  if (questions.length === 0) {
    questions = text
      .split('\n')
      .map((l) => l.replace(/^\s*(?:\d+[.)]|[-*])\s*/, '').trim())
      .filter((l) => l.endsWith('?') && l.length > 5);
  }
  return [...new Set(questions)].slice(0, REFLECTION_QUESTIONS).map((q) => q.slice(0, 200));
}

export type ParsedInsight = { insight: string; because: number[]; importance: number };

/**
 * Insights from a reply. `because` holds 0-based indexes into the statements shown (the
 * prompt numbers them from 1); numbers that don't match a statement are dropped.
 */
export function parseInsights(text: string, statementCount: number): ParsedInsight[] {
  const json = parseLooseJson(text) as any;
  const raw: any[] = Array.isArray(json)
    ? json
    : Array.isArray(json?.insights)
      ? json.insights
      : [];
  const out: ParsedInsight[] = [];
  for (const item of raw) {
    const insight = typeof item === 'string' ? item : (item?.insight ?? item?.text);
    if (typeof insight !== 'string' || insight.trim().length < 8) continue;
    const refs: unknown[] = Array.isArray(item?.because)
      ? item.because
      : Array.isArray(item?.statementIds)
        ? item.statementIds
        : [];
    const because = [
      ...new Set(
        refs
          .map((n) => Math.round(Number(n)) - 1)
          .filter((n) => Number.isInteger(n) && n >= 0 && n < statementCount),
      ),
    ];
    out.push({
      insight: insight.trim().slice(0, 300),
      because,
      importance: clampImportance(Number(item?.importance ?? 5)),
    });
  }
  return out.slice(0, INSIGHTS_PER_QUESTION);
}

/** Summed importance of the memories that came after the latest reflection. */
export function importanceSinceReflection(
  memories: Array<{ _creationTime: number; importance: number; type: string }>,
  lastReflectionAt: number | undefined,
) {
  return memories
    .filter((m) => m.type !== 'reflection' && m._creationTime > (lastReflectionAt ?? 0))
    .reduce((sum, m) => sum + m.importance, 0);
}
