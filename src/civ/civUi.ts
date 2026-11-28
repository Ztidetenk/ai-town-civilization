import {
  ERAS,
  ITEMS,
  RECIPES,
  RESOURCE_TYPES,
  STRUCTURES,
  TECHS,
  TechId,
  isEraId,
  isItemId,
  isRecipeId,
  isStructureTypeId,
  isTechId,
} from '../../data/techTree.ts';
import type { Player } from '../../convex/aiTown/player.ts';
import type { World } from '../../convex/aiTown/world.ts';
import { knownTechs } from '../../convex/aiTown/civRules.ts';

// Presentation helpers for civilization state. All lookups go through `data/techTree.ts`
// so the UI shows the same names the agents see.

export type TechStatus =
  | { kind: 'discovered'; by: string; holders: number }
  | { kind: 'researching'; progress: number; required: number; who: string[] }
  | { kind: 'available' }
  | { kind: 'locked' };

/** Town-wide status of a tech: discovered, someone's working on it, reachable, or locked. */
export function techStatus(world: World, techId: TechId, names: (id: string) => string): TechStatus {
  const discovered = world.civ.discovered.get(techId);
  const players = [...world.players.values()];
  if (discovered) {
    const holders = players.filter((p) => knownTechs(world, p).has(techId)).length;
    return { kind: 'discovered', by: names(discovered.by), holders };
  }
  const working = players
    .map((p) => ({ p, progress: p.researchProgress[techId] ?? 0 }))
    .filter(({ progress }) => progress > 0)
    .sort((a, b) => b.progress - a.progress);
  if (working.length > 0) {
    return {
      kind: 'researching',
      progress: working[0].progress,
      required: TECHS[techId].requiredCognitiveProgress,
      who: working.map(({ p }) => names(p.id)),
    };
  }
  const reachable = players.some((p) => {
    const known = knownTechs(world, p);
    return TECHS[techId].prerequisites.every((pre) => known.has(pre));
  });
  return reachable || TECHS[techId].prerequisites.length === 0 ? { kind: 'available' } : { kind: 'locked' };
}

/** A small emoji for what a player is doing or carrying, shown next to their sprite. */
export function playerBadge(world: World, player: Player): string | undefined {
  const task = player.task;
  if (task?.kind === 'gather') {
    const node = [...world.resourceNodes.values()].find((n) => n.id === task.targetId);
    return node ? RESOURCE_TYPES[node.type].emoji : '🧺';
  }
  if (task?.kind === 'craft') return '🔨';
  if (task?.kind === 'build') return '🏗️';
  if (task?.kind === 'rest') return '💤';
  if (task?.kind === 'mark') return '🪨';
  // Otherwise show the most impressive equipment carried.
  const priority = ['cart', 'bronze_pickaxe', 'bronze_axe', 'stone_pickaxe', 'stone_axe', 'hoe', 'flint_knife'];
  const item = priority.find((i) => (player.inventory[i] ?? 0) > 0);
  return item && isItemId(item) ? ITEMS[item].emoji : undefined;
}

export function taskLabel(world: World, player: Player, now: number): string | undefined {
  const task = player.task;
  if (!task) return undefined;
  const walking = task.kind === 'gather' ? task.nextUnitAt === 0 : task.until === 0;
  const prefix = walking ? 'Walking to ' : '';
  if (task.kind === 'gather') {
    const node = [...world.resourceNodes.values()].find((n) => n.id === task.targetId);
    const what = node ? ITEMS[RESOURCE_TYPES[node.type].yields].name.toLowerCase() : 'resources';
    return `${prefix}${walking ? 'gather' : 'Gathering'} ${what} (${task.gathered} so far)`;
  }
  const remaining = task.until > 0 ? ` · ${Math.max(0, Math.ceil((task.until - now) / 1000))}s` : '';
  if (task.kind === 'craft') {
    const name = isRecipeId(task.recipeId) ? RECIPES[task.recipeId].name : task.recipeId;
    return `${walking ? `Walking to ${name.toLowerCase()}` : name}${remaining}`;
  }
  if (task.kind === 'rest') return walking ? 'Walking to the sleeping mat' : `Resting${remaining}`;
  if (task.kind === 'mark') return walking ? 'Walking to the message stone' : `Carving "${task.text}"${remaining}`;
  const name = isStructureTypeId(task.structureType) ? STRUCTURES[task.structureType].name : task.structureType;
  return `${walking ? 'Walking to build' : 'Building'} a ${name.toLowerCase()}${remaining}`;
}

export function techName(id: string) {
  return isTechId(id) ? TECHS[id].name : id;
}

export type CivEventDoc = {
  _id: string;
  _creationTime: number;
  kind: 'breakthrough' | 'era' | 'taught' | 'built' | 'broadcast' | 'born' | 'died' | 'arrived';
  playerId?: string;
  parentIds?: string[];
  detail?: string;
  otherPlayerId?: string;
  techId?: string;
  era?: string;
  structureType?: string;
  time: number;
};

/** One-line, human-readable description of a civilization event. */
export function describeEvent(e: CivEventDoc, names: (id: string) => string): { icon: string; text: string } {
  const who = e.playerId ? names(e.playerId) : 'Someone';
  const structure = e.structureType && isStructureTypeId(e.structureType) ? STRUCTURES[e.structureType] : undefined;
  switch (e.kind) {
    case 'breakthrough':
      return { icon: '💡', text: `${who} invented ${techName(e.techId ?? '')}!` };
    case 'era':
      return {
        icon: '🏛️',
        text: `The town enters ${e.era && isEraId(e.era) ? ERAS[e.era].name : 'a new era'}`,
      };
    case 'taught':
      return {
        icon: '🎓',
        text: `${e.otherPlayerId ? names(e.otherPlayerId) : 'Someone'} taught ${who} ${techName(e.techId ?? '')}`,
      };
    case 'built':
      return { icon: structure?.emoji ?? '🏗️', text: `${who} built a ${structure?.name.toLowerCase() ?? 'structure'}` };
    case 'born': {
      const parents = (e.parentIds ?? []).map(names);
      return {
        icon: '👶',
        text: `${who} was born${parents.length === 2 ? ` to ${parents[0]} and ${parents[1]}` : ''}`,
      };
    }
    case 'died':
      return { icon: '🕯️', text: `${who} died${e.detail ? ` of ${e.detail}` : ''}` };
    case 'arrived':
      return { icon: '🧭', text: `${who} came from afar and joined the band` };
    case 'broadcast':
      return { icon: '📣', text: `${who}'s ${structure?.name.toLowerCase() ?? 'monument'} shares their knowledge with everyone` };
  }
}
