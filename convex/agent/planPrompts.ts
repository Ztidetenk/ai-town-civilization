// Planning (Park et al. 2023, section 4.3): each morning an agent sketches its day in a few
// broad blocks, then works through them, and re-plans the rest of the day when something
// important happens. The paper decomposes each hour into 5-15 minute actions with more LLM
// calls; here the finest level is the existing decide-act loop, which gets the current block
// as its guide (and `planSuggestion` turns the block's wording into a concrete action), so
// a plan costs one LLM call a day plus one per reaction.
//
// This file holds the pure parts. The action lives in `planning.ts`.

import type { LLMMessage } from '../util/llm';

export const DAY_START_HOUR = 6;
export const DAY_END_HOUR = 22;
export const MIN_BLOCKS = 3;
export const MAX_BLOCKS = 8;
/** Memories at least this important prompt a reaction (re-planning) check. */
export const REACT_IMPORTANCE = 8;
/** At most one reaction re-plan per this many game hours. */
export const REACT_COOLDOWN_GAME_HOURS = 2;

export type PlanBlock = { from: number; to: number; activity: string };
export type DayPlan = { day: number; summary: string; blocks: PlanBlock[] };

export type PlanContext = {
  name: string;
  identity: string;
  aims: string;
  date: string;
  hour: number;
  hunger: number;
  energy: number;
  inventory: string;
  known: string[];
  frontier: Array<{ name: string; insight: string }>;
  bottlenecks: string[];
  buildable: string[];
  /** Yesterday's plan summary, if any. */
  yesterday?: string;
  /** Relevant reflections and memories (already retrieved). */
  memories: string[];
};

const JSON_SHAPE = `{"summary": "<one sentence: what today is about>", "blocks": [{"from": 6, "to": 9, "activity": "<a concrete activity, e.g. gather 5 flint at the flint deposit>"}]}`;

function contextLines(c: PlanContext) {
  return [
    `You are ${c.name}, an early human in a small band. ${c.identity}`,
    `Your lifelong aims: ${c.aims}`,
    `It is ${c.date}. Hunger ${c.hunger}/100, energy ${c.energy}/100. You carry: ${c.inventory}.`,
    `You understand: ${c.known.length ? c.known.join(', ') : 'nothing yet beyond instinct'}. These are solved; plan to use them, not to rediscover them.`,
    c.frontier.length
      ? `Ideas you could work out next: ${c.frontier.map((f) => `${f.name} (${f.insight})`).join('; ')}.`
      : '',
    c.buildable.length ? `You could build: ${c.buildable.join(', ')}.` : '',
    c.bottlenecks.length ? `The band's problems: ${c.bottlenecks.join(' ')}` : '',
    c.yesterday ? `Yesterday's plan: ${c.yesterday}` : '',
    c.memories.length ? `What you remember and believe:\n${c.memories.map((m) => `- ${m}`).join('\n')}` : '',
  ].filter(Boolean);
}

/** The morning plan: 3-8 blocks covering the waking day. */
export function dayPlanPrompt(c: PlanContext): LLMMessage[] {
  const from = Math.max(DAY_START_HOUR, c.hour);
  return [
    {
      role: 'user',
      content: [
        ...contextLines(c),
        '',
        `Plan the rest of your day from ${from}:00 to ${DAY_END_HOUR}:00 in ${MIN_BLOCKS} to ${MAX_BLOCKS} blocks of whole hours. Each block is one concrete activity you can do with what is around (gathering, crafting, building, researching an idea, teaching someone, tending the fire, eating). Put survival first if you are hungry, then the band's problems, then your aims.`,
        `Reply with JSON only: ${JSON_SHAPE}`,
      ].join('\n'),
    },
  ];
}

/** A reaction check: keep the plan, or re-plan the rest of the day around what happened. */
export function reactionPrompt(c: PlanContext, plan: DayPlan, happened: string[]): LLMMessage[] {
  return [
    {
      role: 'user',
      content: [
        ...contextLines(c),
        '',
        `Your plan for today: ${plan.summary}`,
        ...plan.blocks.map((b) => `- ${b.from}:00-${b.to}:00 ${b.activity}`),
        '',
        `Something just happened:`,
        ...happened.map((h) => `- ${h}`),
        '',
        `Should you change your plan for the rest of the day (from ${c.hour}:00)? If your plan still makes sense, reply {"keep": true}. Otherwise reply with a new plan for the rest of the day as JSON: ${JSON_SHAPE}`,
      ].join('\n'),
    },
  ];
}

function parseLooseObject(text: string): any {
  const cleaned = text.replace(/```(?:json)?/gi, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/**
 * Parses a plan reply into clean, ordered, non-overlapping whole-hour blocks within
 * [fromHour, DAY_END_HOUR]. Returns `keep` for "keep my plan" replies and null if nothing
 * usable came back.
 */
export function parsePlan(
  text: string,
  fromHour: number,
): { keep: true } | { keep: false; summary: string; blocks: PlanBlock[] } | null {
  const json = parseLooseObject(text);
  if (!json) return null;
  if (json.keep === true && !Array.isArray(json.blocks)) return { keep: true };
  const raw: any[] = Array.isArray(json.blocks) ? json.blocks : Array.isArray(json.plan) ? json.plan : [];
  const start = Math.max(DAY_START_HOUR, Math.floor(fromHour));
  const blocks: PlanBlock[] = [];
  const sorted = raw
    .map((b) => ({
      from: Math.round(Number(b?.from ?? b?.start)),
      to: Math.round(Number(b?.to ?? b?.end)),
      activity: String(b?.activity ?? b?.task ?? '').trim(),
    }))
    .filter((b) => Number.isFinite(b.from) && Number.isFinite(b.to) && b.activity.length >= 3)
    .sort((a, b) => a.from - b.from);
  let cursor = start;
  for (const b of sorted) {
    const from = Math.max(cursor, b.from, start);
    const to = Math.min(DAY_END_HOUR, b.to);
    if (to <= from) continue;
    blocks.push({ from, to, activity: b.activity.slice(0, 160) });
    cursor = to;
    if (blocks.length >= MAX_BLOCKS) break;
  }
  if (blocks.length === 0) return null;
  const summary = String(json.summary ?? '').trim().slice(0, 200) || blocks.map((b) => b.activity).join('; ');
  return { keep: false, summary, blocks };
}

/** The block covering `hour`, or the next one coming up. */
export function currentBlock(blocks: PlanBlock[], hour: number): PlanBlock | undefined {
  return blocks.find((b) => hour >= b.from && hour < b.to) ?? blocks.find((b) => b.from > hour);
}

/** A plan as one memory-stream sentence. */
export function describePlan(plan: DayPlan) {
  return `My plan for day ${plan.day}: ${plan.summary} (${plan.blocks
    .map((b) => `${b.from}-${b.to}h ${b.activity}`)
    .join('; ')})`.slice(0, 600);
}
