import { ObjectType, v } from 'convex/values';
import { GameId, parseGameId } from './ids';
import { agentId, conversationId, playerId } from './ids';
import { Game } from './game';
import {
  ACTION_TIMEOUT,
  AWKWARD_CONVERSATION_TIMEOUT,
  CONVERSATION_COOLDOWN,
  CONVERSATION_DISTANCE,
  INVITE_ACCEPT_PROBABILITY,
  INVITE_TIMEOUT,
  MAX_CONVERSATION_DURATION,
  MAX_CONVERSATION_MESSAGES,
  MESSAGE_COOLDOWN,
  MIDPOINT_THRESHOLD,
  MIN_LLM_COOLDOWN_MS,
} from '../constants';
import { FunctionArgs } from 'convex/server';
import { MutationCtx } from '../_generated/server';
import { distance } from '../util/geometry';
import { internal } from '../_generated/api';
import { movePlayer } from './movement';
import { bestCarriedFood, isStarving, proveReflex, survivalReflex } from './civActions';
import { dayLength, gameDate } from '../../data/calendar';
import { REACT_COOLDOWN_GAME_HOURS } from '../agent/planPrompts';
import {
  REFLECTION_COOLDOWN_GAME_HOURS,
  REFLECTION_THRESHOLD,
} from '../agent/reflectionPrompts';

export class Agent {
  id: GameId<'agents'>;
  playerId: GameId<'players'>;
  toRemember?: GameId<'conversations'>;
  lastConversation?: number;
  lastInviteAttempt?: number;
  inProgressOperation?: {
    name: string;
    operationId: string;
    started: number;
  };
  // Circuit breaker: game time of this agent's last LLM cognition call.
  lastCognitionAt?: number;
  // When this agent last acted on instinct during a fast-forward (not saved: a cooldown).
  lastInstinctAt?: number;
  // The tech this agent is currently working toward (details live in `researchLogs`).
  goalTechId?: string;
  // Reflection bookkeeping (the reflections themselves live in the `memories` table):
  // importance of memories gathered since the last reflection, and when that was.
  importanceSinceReflection?: number;
  lastReflectionAt?: number;
  // Planning bookkeeping (the plans themselves live in `agentPlans`): the game day the
  // agent has planned, whether something important happened that may call for re-planning,
  // and when it last planned.
  planDay?: number;
  reactPending?: boolean;
  lastPlanAt?: number;
  // Perception bookkeeping: when the agent last looked around (what it saw goes to
  // `knownPlaces`), and when it last read a message stone.
  lastSightingAt?: number;
  readMarksAt?: number;

  constructor(serialized: SerializedAgent) {
    const { id, lastConversation, lastInviteAttempt, inProgressOperation } = serialized;
    this.lastCognitionAt = serialized.lastCognitionAt;
    this.goalTechId = serialized.goalTechId;
    this.importanceSinceReflection = serialized.importanceSinceReflection;
    this.lastReflectionAt = serialized.lastReflectionAt;
    this.planDay = serialized.planDay;
    this.reactPending = serialized.reactPending;
    this.lastPlanAt = serialized.lastPlanAt;
    this.lastSightingAt = serialized.lastSightingAt;
    this.readMarksAt = serialized.readMarksAt;
    const playerId = parseGameId('players', serialized.playerId);
    this.id = parseGameId('agents', id);
    this.playerId = playerId;
    this.toRemember =
      serialized.toRemember !== undefined
        ? parseGameId('conversations', serialized.toRemember)
        : undefined;
    this.lastConversation = lastConversation;
    this.lastInviteAttempt = lastInviteAttempt;
    this.inProgressOperation = inProgressOperation;
  }

  tick(game: Game, now: number) {
    const player = game.world.players.get(this.playerId);
    if (!player) {
      throw new Error(`Invalid player ID ${this.playerId}`);
    }
    // Look around now and then: what's nearby (and its state) goes into known places.
    game.perceive(this, player, now);
    if (this.inProgressOperation) {
      if (now < this.inProgressOperation.started + ACTION_TIMEOUT) {
        // Wait on the operation to finish.
        return;
      }
      console.log(`Timing out ${JSON.stringify(this.inProgressOperation)}`);
      delete this.inProgressOperation;
    }
    const conversation = game.world.playerConversation(player);
    const member = conversation?.participants.get(player.id);

    const doingActivity = player.activity && player.activity.until > now;
    if (doingActivity && (conversation || player.pathfinding)) {
      player.activity!.until = now;
    }
    // Check to see if we have a conversation we need to remember.
    if (this.toRemember) {
      // Fire off the action to remember the conversation.
      console.log(`Agent ${this.id} remembering conversation ${this.toRemember}`);
      this.startOperation(game, now, 'agentRememberConversation', {
        worldId: game.worldId,
        playerId: this.playerId,
        agentId: this.id,
        conversationId: this.toRemember,
      });
      delete this.toRemember;
      return;
    }
    // Outside of conversations, the agent thinks about what to do next, but only when
    // it isn't already busy walking or working on a task.
    if (!conversation && !doingActivity) {
      if (player.task || player.pathfinding) {
        return;
      }
      // Reflexes don't need a brain: eat when starving or exhausted, without an LLM call.
      if (survivalReflex(game, now, player)) {
        return;
      }
      // A finished idea with its materials in hand gets proved straight away.
      if (proveReflex(game, now, player)) {
        return;
      }
      // Fast-forwarding: act on instinct, with no LLM calls, plans or reflections.
      // (Through the game, so this module doesn't import the cognition code: import cycle.)
      if (game.world.civ.fastForwardUntilDay !== undefined) {
        game.actOnInstinct(now, this, player);
        return;
      }
      // Plan the day each morning, and reconsider the plan when something important happens.
      const planMode = this.planningDue(game, now);
      if (planMode) {
        this.startOperation(game, now, 'agentPlan', {
          worldId: game.worldId,
          playerId: this.playerId,
          agentId: this.id,
          mode: planMode,
        });
        return;
      }
      // Step back and reflect once enough has happened (Park et al.'s reflection trigger).
      if (this.reflectionDue(game, now)) {
        this.startOperation(game, now, 'agentReflect', {
          worldId: game.worldId,
          playerId: this.playerId,
          agentId: this.id,
        });
        return;
      }
      // Circuit breaker: at most one LLM cognition call per MIN_LLM_COOLDOWN_MS of game
      // time per agent, however fast the simulation runs or however often actions fail.
      if (this.lastCognitionAt !== undefined && now < this.lastCognitionAt + MIN_LLM_COOLDOWN_MS) {
        return;
      }
      this.lastCognitionAt = now;
      this.startOperation(game, now, 'agentThink', {
        worldId: game.worldId,
        agentId: this.id,
        playerId: this.playerId,
      });
      return;
    }
    // No talking while fast-forwarding: conversations need the language model.
    if (conversation && game.world.civ.fastForwardUntilDay !== undefined) {
      conversation.leave(game, now, player);
      return;
    }
    if (conversation && member) {
      const [otherPlayerId, otherMember] = [...conversation.participants.entries()].find(
        ([id]) => id !== player.id,
      )!;
      const otherPlayer = game.world.players.get(otherPlayerId)!;
      // Hunger doesn't wait for a conversation: eat carried food while talking, and with
      // nothing to eat, walk away to find some.
      survivalReflex(game, now, player);
      if (isStarving(player) && !bestCarriedFood(player)) {
        const typing = conversation.isTyping;
        if (member.status.kind !== 'participating' || !conversation.lastMessage) {
          console.log(`${player.id} is starving; leaving conversation with ${otherPlayer.id}.`);
          conversation.leave(game, now, player);
          return;
        }
        if (!typing) {
          console.log(`${player.id} is starving; saying goodbye to ${otherPlayer.id}.`);
          const messageUuid = crypto.randomUUID();
          conversation.setIsTyping(now, player, messageUuid);
          this.startOperation(game, now, 'agentGenerateMessage', {
            worldId: game.worldId,
            playerId: player.id,
            agentId: this.id,
            conversationId: conversation.id,
            otherPlayerId: otherPlayer.id,
            messageUuid,
            type: 'leave',
          });
        }
        return;
      }
      if (member.status.kind === 'invited') {
        // Accept a conversation with another agent with some probability and with
        // a human unconditionally.
        if (otherPlayer.human || Math.random() < INVITE_ACCEPT_PROBABILITY) {
          console.log(`Agent ${player.id} accepting invite from ${otherPlayer.id}`);
          conversation.acceptInvite(game, player);
          // Stop moving so we can start walking towards the other player.
          if (player.pathfinding) {
            delete player.pathfinding;
          }
        } else {
          console.log(`Agent ${player.id} rejecting invite from ${otherPlayer.id}`);
          conversation.rejectInvite(game, now, player);
        }
        return;
      }
      if (member.status.kind === 'walkingOver') {
        // Leave a conversation if we've been waiting for too long.
        if (member.invited + INVITE_TIMEOUT < now) {
          console.log(`Giving up on invite to ${otherPlayer.id}`);
          conversation.leave(game, now, player);
          return;
        }

        // Don't keep moving around if we're near enough.
        const playerDistance = distance(player.position, otherPlayer.position);
        if (playerDistance < CONVERSATION_DISTANCE) {
          return;
        }

        // Keep moving towards the other player.
        // If we're close enough to the player, just walk to them directly.
        if (!player.pathfinding) {
          let destination;
          if (playerDistance < MIDPOINT_THRESHOLD) {
            destination = {
              x: Math.floor(otherPlayer.position.x),
              y: Math.floor(otherPlayer.position.y),
            };
          } else {
            destination = {
              x: Math.floor((player.position.x + otherPlayer.position.x) / 2),
              y: Math.floor((player.position.y + otherPlayer.position.y) / 2),
            };
          }
          console.log(`Agent ${player.id} walking towards ${otherPlayer.id}...`, destination);
          movePlayer(game, now, player, destination);
        }
        return;
      }
      if (member.status.kind === 'participating') {
        const started = member.status.started;
        if (conversation.isTyping && conversation.isTyping.playerId !== player.id) {
          // Wait for the other player to finish typing.
          return;
        }
        if (!conversation.lastMessage) {
          const isInitiator = conversation.creator === player.id;
          const awkwardDeadline = started + AWKWARD_CONVERSATION_TIMEOUT;
          // Send the first message if we're the initiator or if we've been waiting for too long.
          if (isInitiator || awkwardDeadline < now) {
            // Grab the lock on the conversation and send a "start" message.
            console.log(`${player.id} initiating conversation with ${otherPlayer.id}.`);
            const messageUuid = crypto.randomUUID();
            conversation.setIsTyping(now, player, messageUuid);
            this.startOperation(game, now, 'agentGenerateMessage', {
              worldId: game.worldId,
              playerId: player.id,
              agentId: this.id,
              conversationId: conversation.id,
              otherPlayerId: otherPlayer.id,
              messageUuid,
              type: 'start',
            });
            return;
          } else {
            // Wait on the other player to say something up to the awkward deadline.
            return;
          }
        }
        // See if the conversation has been going on too long and decide to leave.
        const tooLongDeadline = started + MAX_CONVERSATION_DURATION;
        if (tooLongDeadline < now || conversation.numMessages > MAX_CONVERSATION_MESSAGES) {
          console.log(`${player.id} leaving conversation with ${otherPlayer.id}.`);
          const messageUuid = crypto.randomUUID();
          conversation.setIsTyping(now, player, messageUuid);
          this.startOperation(game, now, 'agentGenerateMessage', {
            worldId: game.worldId,
            playerId: player.id,
            agentId: this.id,
            conversationId: conversation.id,
            otherPlayerId: otherPlayer.id,
            messageUuid,
            type: 'leave',
          });
          return;
        }
        // Wait for the awkward deadline if we sent the last message.
        if (conversation.lastMessage.author === player.id) {
          const awkwardDeadline = conversation.lastMessage.timestamp + AWKWARD_CONVERSATION_TIMEOUT;
          if (now < awkwardDeadline) {
            return;
          }
        }
        // Wait for a cooldown after the last message to simulate "reading" the message.
        const messageCooldown = conversation.lastMessage.timestamp + MESSAGE_COOLDOWN;
        if (now < messageCooldown) {
          return;
        }
        // Grab the lock and send a message!
        console.log(`${player.id} continuing conversation with ${otherPlayer.id}.`);
        const messageUuid = crypto.randomUUID();
        conversation.setIsTyping(now, player, messageUuid);
        this.startOperation(game, now, 'agentGenerateMessage', {
          worldId: game.worldId,
          playerId: player.id,
          agentId: this.id,
          conversationId: conversation.id,
          otherPlayerId: otherPlayer.id,
          messageUuid,
          type: 'continue',
        });
        return;
      }
    }
  }

  startOperation<Name extends keyof AgentOperations>(
    game: Game,
    now: number,
    name: Name,
    args: Omit<FunctionArgs<AgentOperations[Name]>, 'operationId'>,
  ) {
    if (this.inProgressOperation) {
      throw new Error(
        `Agent ${this.id} already has an operation: ${JSON.stringify(this.inProgressOperation)}`,
      );
    }
    const operationId = game.allocId('operations');
    console.log(`Agent ${this.id} starting operation ${name} (${operationId})`);
    game.scheduleOperation(name, { operationId, ...args } as any);
    this.inProgressOperation = {
      name,
      operationId,
      started: now,
    };
  }

  serialize(): SerializedAgent {
    return {
      id: this.id,
      playerId: this.playerId,
      toRemember: this.toRemember,
      lastConversation: this.lastConversation,
      lastInviteAttempt: this.lastInviteAttempt,
      inProgressOperation: this.inProgressOperation,
      lastCognitionAt: this.lastCognitionAt,
      goalTechId: this.goalTechId,
      importanceSinceReflection: this.importanceSinceReflection,
      lastReflectionAt: this.lastReflectionAt,
      planDay: this.planDay,
      reactPending: this.reactPending,
      lastPlanAt: this.lastPlanAt,
      lastSightingAt: this.lastSightingAt,
      readMarksAt: this.readMarksAt,
    };
  }

  /** 'day' when today isn't planned yet, 'react' when an important event awaits a check. */
  planningDue(game: Game, now: number): 'day' | 'react' | undefined {
    const clock = game.world.civ.clock(now);
    if (this.planDay !== gameDate(clock, now).day) return 'day';
    if (!this.reactPending) return undefined;
    const cooldown = (dayLength(clock) / 24) * REACT_COOLDOWN_GAME_HOURS;
    return this.lastPlanAt === undefined || now >= this.lastPlanAt + cooldown ? 'react' : undefined;
  }

  /** Enough important things have happened since the last reflection, and it's been a while. */
  reflectionDue(game: Game, now: number) {
    if ((this.importanceSinceReflection ?? 0) < REFLECTION_THRESHOLD) return false;
    const cooldown = (dayLength(game.world.civ.clock(now)) / 24) * REFLECTION_COOLDOWN_GAME_HOURS;
    return this.lastReflectionAt === undefined || now >= this.lastReflectionAt + cooldown;
  }
}

export const serializedAgent = {
  id: agentId,
  playerId: playerId,
  toRemember: v.optional(conversationId),
  lastConversation: v.optional(v.number()),
  lastInviteAttempt: v.optional(v.number()),
  inProgressOperation: v.optional(
    v.object({
      name: v.string(),
      operationId: v.string(),
      started: v.number(),
    }),
  ),
  lastCognitionAt: v.optional(v.number()),
  goalTechId: v.optional(v.string()),
  importanceSinceReflection: v.optional(v.number()),
  lastReflectionAt: v.optional(v.number()),
  planDay: v.optional(v.number()),
  reactPending: v.optional(v.boolean()),
  lastPlanAt: v.optional(v.number()),
  lastSightingAt: v.optional(v.number()),
  readMarksAt: v.optional(v.number()),
};
export type SerializedAgent = ObjectType<typeof serializedAgent>;

type AgentOperations = typeof internal.aiTown.agentOperations;

export async function runAgentOperation(ctx: MutationCtx, operation: string, args: any) {
  let reference;
  switch (operation) {
    case 'agentRememberConversation':
      reference = internal.aiTown.agentOperations.agentRememberConversation;
      break;
    case 'agentGenerateMessage':
      reference = internal.aiTown.agentOperations.agentGenerateMessage;
      break;
    case 'agentDoSomething':
      reference = internal.aiTown.agentOperations.agentDoSomething;
      break;
    case 'agentThink':
      reference = internal.aiTown.agentOperations.agentThink;
      break;
    case 'agentReflect':
      reference = internal.aiTown.agentOperations.agentReflect;
      break;
    case 'agentPlan':
      reference = internal.aiTown.agentOperations.agentPlan;
      break;
    default:
      throw new Error(`Unknown operation: ${operation}`);
  }
  await ctx.scheduler.runAfter(0, reference, args);
}
