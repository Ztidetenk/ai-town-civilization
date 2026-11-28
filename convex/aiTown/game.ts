import { Infer, v } from 'convex/values';
import { Doc, Id } from '../_generated/dataModel';
import {
  ActionCtx,
  DatabaseReader,
  MutationCtx,
  internalMutation,
  internalQuery,
} from '../_generated/server';
import { World, serializedWorld } from './world';
import { WorldMap, serializedWorldMap } from './worldMap';
import { PlayerDescription, serializedPlayerDescription } from './playerDescription';
import { Location, locationFields, playerLocation } from './location';
import { runAgentOperation } from './agent';
import { GameId, IdTypes, allocGameId } from './ids';
import { InputArgs, InputNames, inputs } from './inputs';
import {
  AbstractGame,
  EngineUpdate,
  applyEngineUpdate,
  engineUpdate,
  loadEngine,
} from '../engine/abstractGame';
import { internal } from '../_generated/api';
import { HistoricalObject } from '../engine/historicalObject';
import { AgentDescription, serializedAgentDescription } from './agentDescription';
import { parseMap, serializeMap } from '../util/object';
import { validateArgs } from '../util/validate';
import {
  CivEvent,
  CivHistoryEntry,
  ScratchpadEntry,
  civEventFields,
  civHistoryFields,
  scratchpadEntryFields,
} from './civilization';
import { elapsedDays } from '../../data/calendar';
import { tickCivilization } from './civTick';
import { actOnInstinct } from './fastForward';
import { considerBirth } from './civFamily';
import { passiveLearning } from './civActions';
import type { Conversation } from './conversation';
import { ERAS, ITEMS, RESOURCE_TYPES, STRUCTURES, TECHS } from '../../data/techTree';
import {
  Observation,
  PERCEPTION_RADIUS,
  observationFromEvent,
  observationFromOutcome,
} from '../agent/memoryStream';
import { REACT_IMPORTANCE } from '../agent/planPrompts';
import { distance } from '../util/geometry';
import { areaOf } from './areas';
import { dayLength } from '../../data/calendar';
import { objectState } from './civActions';
import type { Agent } from './agent';
import type { Player } from './player';
import { SCRATCHPAD_SIZE } from '../constants';

const MAX_MEMORIES_PER_STEP = 40;
// How close you must be to read a message stone.
const READ_RADIUS = 3;

const gameState = v.object({
  world: v.object(serializedWorld),
  playerDescriptions: v.array(v.object(serializedPlayerDescription)),
  agentDescriptions: v.array(v.object(serializedAgentDescription)),
  worldMap: v.object(serializedWorldMap),
});
type GameState = Infer<typeof gameState>;

const gameStateDiff = v.object({
  world: v.object(serializedWorld),
  playerDescriptions: v.optional(v.array(v.object(serializedPlayerDescription))),
  agentDescriptions: v.optional(v.array(v.object(serializedAgentDescription))),
  worldMap: v.optional(v.object(serializedWorldMap)),
  agentOperations: v.array(v.object({ name: v.string(), args: v.any() })),
  // Side effects the engine can't write itself; `saveDiff` inserts them.
  civEvents: v.optional(v.array(v.object(civEventFields))),
  civHistory: v.optional(v.array(v.object(civHistoryFields))),
  scratchpad: v.optional(v.array(v.object(scratchpadEntryFields))),
  // Messages carved on message stones, for the `stoneMarks` table.
  marks: v.optional(
    v.array(v.object({ structureId: v.string(), playerId: v.string(), text: v.string(), time: v.number() })),
  ),
  // What agents saw around them (upserted into `knownPlaces`), and stones they read.
  sightings: v.optional(
    v.array(
      v.object({
        playerId: v.string(),
        objectId: v.string(),
        label: v.string(),
        area: v.string(),
        x: v.number(),
        y: v.number(),
        state: v.string(),
      }),
    ),
  ),
  readings: v.optional(
    v.array(v.object({ playerId: v.string(), structureId: v.string(), area: v.string(), since: v.number() })),
  ),
  // Observation memories for the memory stream (embedded later, off the engine).
  memories: v.optional(
    v.array(
      v.object({
        playerId: v.string(),
        description: v.string(),
        importance: v.number(),
        source: v.union(v.literal('action'), v.literal('event')),
        kind: v.string(),
      }),
    ),
  ),
});
type GameStateDiff = Infer<typeof gameStateDiff>;

export class Game extends AbstractGame {
  tickDuration = 16;
  stepDuration = 1000;
  maxTicksPerStep = 600;
  maxInputsPerStep = 32;

  world: World;

  historicalLocations: Map<GameId<'players'>, HistoricalObject<Location>>;

  descriptionsModified: boolean;
  worldMap: WorldMap;
  playerDescriptions: Map<GameId<'players'>, PlayerDescription>;
  agentDescriptions: Map<GameId<'agents'>, AgentDescription>;

  pendingOperations: Array<{ name: string; args: any }> = [];
  pendingCivEvents: CivEvent[] = [];
  pendingCivHistory: CivHistoryEntry[] = [];
  pendingScratchpad: ScratchpadEntry[] = [];
  pendingMemories: Observation[] = [];
  pendingMarks: Array<{ structureId: string; playerId: string; text: string; time: number }> = [];
  pendingSightings: Array<{
    playerId: string;
    objectId: string;
    label: string;
    area: string;
    x: number;
    y: number;
    state: string;
  }> = [];
  pendingReadings: Array<{ playerId: string; structureId: string; area: string; since: number }> = [];

  numPathfinds: number;

  // Game time of the previous civilization tick, for computing elapsed time.
  lastCivTick?: number;
  // Tiles covered by movement-blocking structures (`x * height + y`). Rebuilt lazily
  // whenever a structure is added or removed.
  private blockedStructureTiles?: Set<number>;

  constructor(
    engine: Doc<'engines'>,
    public worldId: Id<'worlds'>,
    state: GameState,
  ) {
    super(engine);

    this.world = new World(state.world);
    delete this.world.historicalLocations;

    this.descriptionsModified = false;
    this.worldMap = new WorldMap(state.worldMap);
    this.agentDescriptions = parseMap(state.agentDescriptions, AgentDescription, (a) => a.agentId);
    this.playerDescriptions = parseMap(
      state.playerDescriptions,
      PlayerDescription,
      (p) => p.playerId,
    );

    this.historicalLocations = new Map();

    this.numPathfinds = 0;
  }

  static async load(
    db: DatabaseReader,
    worldId: Id<'worlds'>,
    generationNumber: number,
  ): Promise<{ engine: Doc<'engines'>; gameState: GameState }> {
    const worldDoc = await db.get(worldId);
    if (!worldDoc) {
      throw new Error(`No world found with id ${worldId}`);
    }
    const worldStatus = await db
      .query('worldStatus')
      .withIndex('worldId', (q) => q.eq('worldId', worldId))
      .unique();
    if (!worldStatus) {
      throw new Error(`No engine found for world ${worldId}`);
    }
    const engine = await loadEngine(db, worldStatus.engineId, generationNumber);
    const playerDescriptionsDocs = await db
      .query('playerDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', worldId))
      .collect();
    const agentDescriptionsDocs = await db
      .query('agentDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', worldId))
      .collect();
    const worldMapDoc = await db
      .query('maps')
      .withIndex('worldId', (q) => q.eq('worldId', worldId))
      .unique();
    if (!worldMapDoc) {
      throw new Error(`No map found for world ${worldId}`);
    }
    // Discard the system fields and historicalLocations from the world state.
    const { _id, _creationTime, historicalLocations: _, ...world } = worldDoc;
    const playerDescriptions = playerDescriptionsDocs
      // Discard player descriptions for players that no longer exist.
      .filter((d) => !!world.players.find((p) => p.id === d.playerId))
      .map(({ _id, _creationTime, worldId: _, ...doc }) => doc);
    const agentDescriptions = agentDescriptionsDocs
      .filter((a) => !!world.agents.find((p) => p.id === a.agentId))
      .map(({ _id, _creationTime, worldId: _, ...doc }) => doc);
    const {
      _id: _mapId,
      _creationTime: _mapCreationTime,
      worldId: _mapWorldId,
      ...worldMap
    } = worldMapDoc;
    return {
      engine,
      gameState: {
        world,
        playerDescriptions,
        agentDescriptions,
        worldMap,
      },
    };
  }

  allocId<T extends IdTypes>(idType: T): GameId<T> {
    const id = allocGameId(idType, this.world.nextId);
    this.world.nextId += 1;
    return id;
  }

  scheduleOperation(name: string, args: unknown) {
    this.pendingOperations.push({ name, args });
  }

  recordMark(mark: { structureId: string; playerId: string; text: string; time: number }) {
    this.pendingMarks.push(mark);
  }

  /**
   * An agent looks around: everything within PERCEPTION_RADIUS is recorded in its known
   * places with its current state (the first look takes in the whole home range, since
   * the band knows its land), and any message stone within reach with new marks is read.
   */
  perceive(agent: Agent, player: Player, now: number) {
    const clock = this.world.civ.clock(now);
    const interval = dayLength(clock) / 24;
    if (agent.lastSightingAt !== undefined && now < agent.lastSightingAt + interval) return;
    const firstLook = agent.lastSightingAt === undefined;
    agent.lastSightingAt = now;
    const { width, height } = this.worldMap;
    const campfires = [...this.world.structures.values()].filter((s) => s.type === 'campfire');
    const seen = (p: { x: number; y: number }) =>
      firstLook || distance(p, player.position) <= PERCEPTION_RADIUS;
    for (const node of this.world.resourceNodes.values()) {
      if (!seen(node)) continue;
      const def = RESOURCE_TYPES[node.type];
      this.pendingSightings.push({
        playerId: player.id,
        objectId: node.id,
        label: def.name,
        area: areaOf(node, width, height, campfires),
        x: node.x,
        y: node.y,
        state: `${node.available} ${ITEMS[def.yields].name.toLowerCase()} left`,
      });
    }
    let read = false;
    for (const s of this.world.structures.values()) {
      if (!seen(s)) continue;
      const area = areaOf(s, width, height, campfires);
      this.pendingSightings.push({
        playerId: player.id,
        objectId: s.id,
        label: STRUCTURES[s.type].name,
        area,
        x: s.x,
        y: s.y,
        state: objectState(this, now, s),
      });
      if (
        STRUCTURES[s.type].holdsMarks &&
        (s.lastMarkAt ?? 0) > (agent.readMarksAt ?? 0) &&
        distance(s, player.position) <= READ_RADIUS
      ) {
        this.pendingReadings.push({ playerId: player.id, structureId: s.id, area, since: agent.readMarksAt ?? 0 });
        read = true;
      }
    }
    if (read) agent.readMarksAt = now;
  }

  recordCivEvent(event: CivEvent) {
    this.pendingCivEvents.push(event);
    this.observeEvent(event);
  }

  /**
   * Everyone involved in an event, or close enough to see it, remembers it. News that
   * concerns the whole band (a new era, a death, a birth) reaches everyone.
   */
  private observeEvent(event: CivEvent) {
    const actor = event.playerId ? this.world.players.get(event.playerId as GameId<'players'>) : undefined;
    const bandWide = ['era', 'died', 'born', 'arrived', 'broadcast'].includes(event.kind);
    const name = (id: string | undefined) =>
      (id && this.playerDescriptions.get(id as GameId<'players'>)?.name) || 'someone';
    const thing = (id: string | undefined) => {
      if (!id) return 'something';
      const def =
        (TECHS as Record<string, { name: string }>)[id] ??
        (STRUCTURES as Record<string, { name: string }>)[id] ??
        (ERAS as Record<string, { name: string }>)[id];
      return def ? def.name : id;
    };
    for (const agent of this.world.agents.values()) {
      const witness = this.world.players.get(agent.playerId);
      if (!witness) continue;
      const involved =
        witness.id === event.playerId ||
        witness.id === event.otherPlayerId ||
        !!event.parentIds?.includes(witness.id);
      const nearby = !!actor && distance(actor.position, witness.position) <= PERCEPTION_RADIUS;
      if (!involved && !nearby && !bandWide) continue;
      const observation = observationFromEvent(event, witness.id, name, thing);
      if (observation) this.queueMemory(observation);
    }
  }

  private queueMemory(observation: Observation) {
    // Bound per-step writes; a step rarely produces more than a handful.
    if (this.pendingMemories.length >= MAX_MEMORIES_PER_STEP) return;
    this.pendingMemories.push({ ...observation, description: observation.description.slice(0, 300) });
    this.addImportance(observation.playerId, observation.importance);
    // Something important may change today's plan (Park et al.'s reaction step).
    if (observation.importance >= REACT_IMPORTANCE) {
      for (const agent of this.world.agents.values()) {
        if (agent.playerId === observation.playerId && agent.planDay !== undefined) {
          agent.reactPending = true;
        }
      }
    }
  }

  /** Counts a new memory's importance towards the owner's next reflection. */
  addImportance(playerId: string, importance: number) {
    for (const agent of this.world.agents.values()) {
      if (agent.playerId === playerId) {
        agent.importanceSinceReflection = (agent.importanceSinceReflection ?? 0) + importance;
      }
    }
  }

  /** Game days elapsed since the founding (data/calendar.ts). */
  today(now: number): number {
    return elapsedDays(this.world.civ.clock(now), now);
  }

  recordCivHistory(entry: CivHistoryEntry) {
    this.pendingCivHistory.push(entry);
  }

  /**
   * Records an action outcome in an agent's short-term memory (`agentScratchpad`) so its
   * next prompt can learn from it. Humans don't have prompts, so their outcomes are dropped.
   */
  /** While fast-forwarding, the idle agent does what its instinct says (fastForward.ts). */
  actOnInstinct(now: number, agent: Agent, player: Player) {
    actOnInstinct(this, now, agent, player);
  }

  logOutcome(playerId: GameId<'players'>, entry: Omit<ScratchpadEntry, 'playerId'>) {
    const isAgent = [...this.world.agents.values()].some((a) => a.playerId === playerId);
    if (!isAgent) return;
    // Bound per-step writes: only the newest SCRATCHPAD_SIZE entries per player survive
    // pruning anyway.
    const forPlayer = this.pendingScratchpad.filter((e) => e.playerId === playerId);
    if (forPlayer.length >= SCRATCHPAD_SIZE) {
      this.pendingScratchpad.splice(this.pendingScratchpad.indexOf(forPlayer[0]), 1);
    }
    this.pendingScratchpad.push({ playerId, ...entry, text: entry.text.slice(0, 300) });
    const observation = observationFromOutcome({ playerId, ...entry });
    if (observation) this.queueMemory(observation);
  }

  /** True if a movement-blocking structure occupies the tile containing (x, y). */
  structureBlocks(x: number, y: number): boolean {
    if (!this.blockedStructureTiles) {
      this.blockedStructureTiles = new Set();
      for (const s of this.world.structures.values()) {
        if (STRUCTURES[s.type].blocksMovement) {
          this.blockedStructureTiles.add(s.x * this.worldMap.height + s.y);
        }
      }
    }
    return this.blockedStructureTiles.has(Math.floor(x) * this.worldMap.height + Math.floor(y));
  }

  invalidateStructureCache() {
    this.blockedStructureTiles = undefined;
  }

  conversationEnded(conversation: Conversation, now: number) {
    passiveLearning(this, now, conversation);
    considerBirth(this, now, conversation);
  }

  handleInput<Name extends InputNames>(now: number, name: Name, args: InputArgs<Name>) {
    const input = Object.prototype.hasOwnProperty.call(inputs, name) ? inputs[name] : undefined;
    if (!input) {
      throw new Error(`Invalid input: ${name}`);
    }
    // `sendInput` accepts `v.any()`, so check the arguments against the handler's declared
    // validators before trusting them.
    const argsError = validateArgs(input.args, args);
    if (argsError) {
      throw new Error(`Invalid arguments for ${name}: ${argsError}`);
    }
    return input.handler(this, now, args as any);
  }

  beginStep(_now: number) {
    // Store the current location of all players in the history tracking buffer.
    this.historicalLocations.clear();
    for (const player of this.world.players.values()) {
      this.historicalLocations.set(
        player.id,
        new HistoricalObject(locationFields, playerLocation(player)),
      );
    }
    this.numPathfinds = 0;
  }

  tick(now: number) {
    for (const player of this.world.players.values()) {
      player.tick(this, now);
    }
    for (const player of this.world.players.values()) {
      player.tickPathfinding(this, now);
    }
    for (const player of this.world.players.values()) {
      player.tickPosition(this, now);
    }
    for (const conversation of this.world.conversations.values()) {
      conversation.tick(this, now);
    }
    for (const agent of this.world.agents.values()) {
      agent.tick(this, now);
    }
    tickCivilization(this, now);

    // Save each player's location into the history buffer at the end of
    // each tick.
    for (const player of this.world.players.values()) {
      let historicalObject = this.historicalLocations.get(player.id);
      if (!historicalObject) {
        historicalObject = new HistoricalObject(locationFields, playerLocation(player));
        this.historicalLocations.set(player.id, historicalObject);
      }
      historicalObject.update(now, playerLocation(player));
    }
  }

  async saveStep(ctx: ActionCtx, engineUpdate: EngineUpdate): Promise<void> {
    const diff = this.takeDiff();
    await ctx.runMutation(internal.aiTown.game.saveWorld, {
      engineId: this.engine._id,
      engineUpdate,
      worldId: this.worldId,
      worldDiff: diff,
    });
  }

  takeDiff(): GameStateDiff {
    const historicalLocations = [];
    let bufferSize = 0;
    for (const [id, historicalObject] of this.historicalLocations.entries()) {
      const buffer = historicalObject.pack();
      if (!buffer) {
        continue;
      }
      historicalLocations.push({ playerId: id, location: buffer });
      bufferSize += buffer.byteLength;
    }
    if (bufferSize > 0) {
      console.debug(
        `Packed ${Object.entries(historicalLocations).length} history buffers in ${(
          bufferSize / 1024
        ).toFixed(2)}KiB.`,
      );
    }
    this.historicalLocations.clear();

    const result: GameStateDiff = {
      world: { ...this.world.serialize(), historicalLocations },
      agentOperations: this.pendingOperations,
      civEvents: this.pendingCivEvents,
      civHistory: this.pendingCivHistory,
      scratchpad: this.pendingScratchpad,
      memories: this.pendingMemories,
      marks: this.pendingMarks,
      sightings: this.pendingSightings,
      readings: this.pendingReadings,
    };
    this.pendingOperations = [];
    this.pendingCivEvents = [];
    this.pendingCivHistory = [];
    this.pendingScratchpad = [];
    this.pendingMemories = [];
    this.pendingMarks = [];
    this.pendingSightings = [];
    this.pendingReadings = [];
    if (this.descriptionsModified) {
      result.playerDescriptions = serializeMap(this.playerDescriptions);
      result.agentDescriptions = serializeMap(this.agentDescriptions);
      result.worldMap = this.worldMap.serialize();
      this.descriptionsModified = false;
    }
    return result;
  }

  static async saveDiff(ctx: MutationCtx, worldId: Id<'worlds'>, diff: GameStateDiff) {
    const existingWorld = await ctx.db.get(worldId);
    if (!existingWorld) {
      throw new Error(`No world found with id ${worldId}`);
    }
    const newWorld = diff.world;
    // Archive newly deleted players, conversations, and agents.
    for (const player of existingWorld.players) {
      if (!newWorld.players.some((p) => p.id === player.id)) {
        await ctx.db.insert('archivedPlayers', { worldId, ...player });
      }
    }
    for (const conversation of existingWorld.conversations) {
      if (!newWorld.conversations.some((c) => c.id === conversation.id)) {
        const participants = conversation.participants.map((p) => p.playerId);
        const archivedConversation = {
          worldId,
          id: conversation.id,
          created: conversation.created,
          creator: conversation.creator,
          ended: Date.now(),
          lastMessage: conversation.lastMessage,
          numMessages: conversation.numMessages,
          participants,
        };
        await ctx.db.insert('archivedConversations', archivedConversation);
        for (let i = 0; i < participants.length; i++) {
          for (let j = 0; j < participants.length; j++) {
            if (i == j) {
              continue;
            }
            const player1 = participants[i];
            const player2 = participants[j];
            await ctx.db.insert('participatedTogether', {
              worldId,
              conversationId: conversation.id,
              player1,
              player2,
              ended: Date.now(),
            });
          }
        }
      }
    }
    for (const conversation of existingWorld.agents) {
      if (!newWorld.agents.some((a) => a.id === conversation.id)) {
        await ctx.db.insert('archivedAgents', { worldId, ...conversation });
      }
    }
    // Update the world state.
    await ctx.db.replace(worldId, newWorld);

    // Update the larger description tables if they changed.
    const { playerDescriptions, agentDescriptions, worldMap } = diff;
    if (playerDescriptions) {
      for (const description of playerDescriptions) {
        const existing = await ctx.db
          .query('playerDescriptions')
          .withIndex('worldId', (q) =>
            q.eq('worldId', worldId).eq('playerId', description.playerId),
          )
          .unique();
        if (existing) {
          await ctx.db.replace(existing._id, { worldId, ...description });
        } else {
          await ctx.db.insert('playerDescriptions', { worldId, ...description });
        }
      }
    }
    if (agentDescriptions) {
      for (const description of agentDescriptions) {
        const existing = await ctx.db
          .query('agentDescriptions')
          .withIndex('worldId', (q) => q.eq('worldId', worldId).eq('agentId', description.agentId))
          .unique();
        if (existing) {
          await ctx.db.replace(existing._id, { worldId, ...description });
        } else {
          await ctx.db.insert('agentDescriptions', { worldId, ...description });
        }
      }
    }
    if (worldMap) {
      const existing = await ctx.db
        .query('maps')
        .withIndex('worldId', (q) => q.eq('worldId', worldId))
        .unique();
      if (existing) {
        await ctx.db.replace(existing._id, { worldId, ...worldMap });
      } else {
        await ctx.db.insert('maps', { worldId, ...worldMap });
      }
    }
    // Persist civilization side effects queued by the engine.
    for (const event of diff.civEvents ?? []) {
      await ctx.db.insert('civEvents', { worldId, ...event });
    }
    for (const entry of diff.civHistory ?? []) {
      await ctx.db.insert('civHistory', { worldId, ...entry });
    }
    const scratchpadPlayers = new Set<string>();
    for (const entry of diff.scratchpad ?? []) {
      await ctx.db.insert('agentScratchpad', { worldId, ...entry });
      scratchpadPlayers.add(entry.playerId);
    }
    // Keep only the newest SCRATCHPAD_SIZE entries per player.
    for (const playerId of scratchpadPlayers) {
      const stale = await ctx.db
        .query('agentScratchpad')
        .withIndex('player', (q) => q.eq('worldId', worldId).eq('playerId', playerId))
        .order('desc')
        .collect();
      for (const row of stale.slice(SCRATCHPAD_SIZE)) {
        await ctx.db.delete(row._id);
      }
    }
    // Observation memories: stored now, embedded in batches by `memory.embedPendingMemories`.
    const now = Date.now();
    for (const m of diff.memories ?? []) {
      await ctx.db.insert('memories', {
        playerId: m.playerId,
        description: m.description,
        importance: m.importance,
        lastAccess: now,
        data: { type: 'observation', source: m.source, kind: m.kind },
      });
    }
    // Carved messages, places seen, and stones read (each read mark becomes a memory).
    for (const mark of diff.marks ?? []) {
      await ctx.db.insert('stoneMarks', { worldId, ...mark });
    }
    for (const sighting of diff.sightings ?? []) {
      const existing = await ctx.db
        .query('knownPlaces')
        .withIndex('player_object', (q) =>
          q.eq('worldId', worldId).eq('playerId', sighting.playerId).eq('objectId', sighting.objectId),
        )
        .first();
      if (existing) await ctx.db.patch(existing._id, { ...sighting, seenAt: now });
      else await ctx.db.insert('knownPlaces', { worldId, ...sighting, seenAt: now });
    }
    for (const reading of diff.readings ?? []) {
      const marks = await ctx.db
        .query('stoneMarks')
        .withIndex('structure', (q) =>
          q.eq('worldId', worldId).eq('structureId', reading.structureId).gt('time', reading.since),
        )
        .order('desc')
        .take(3);
      for (const mark of marks) {
        if (mark.playerId === reading.playerId) continue;
        const author = await ctx.db
          .query('playerDescriptions')
          .withIndex('worldId', (q) => q.eq('worldId', worldId).eq('playerId', mark.playerId))
          .first();
        await ctx.db.insert('memories', {
          playerId: reading.playerId,
          description: `The message stone in ${reading.area} bears ${author?.name ?? 'someone'}'s mark: "${mark.text}"`,
          importance: 6,
          lastAccess: now,
          data: { type: 'observation', source: 'event', kind: 'read' },
        });
      }
    }
    // Start the desired agent operations.
    for (const operation of diff.agentOperations) {
      await runAgentOperation(ctx, operation.name, operation.args);
    }
  }
}

export const loadWorld = internalQuery({
  args: {
    worldId: v.id('worlds'),
    generationNumber: v.number(),
  },
  handler: async (ctx, args) => {
    return await Game.load(ctx.db, args.worldId, args.generationNumber);
  },
});

export const saveWorld = internalMutation({
  args: {
    engineId: v.id('engines'),
    engineUpdate,
    worldId: v.id('worlds'),
    worldDiff: gameStateDiff,
  },
  handler: async (ctx, args) => {
    await applyEngineUpdate(ctx, args.engineId, args.engineUpdate);
    await Game.saveDiff(ctx, args.worldId, args.worldDiff);
  },
});
