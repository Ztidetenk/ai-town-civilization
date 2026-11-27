import { v } from 'convex/values';
import { agentId, conversationId, parseGameId } from './ids';
import { Player, activity } from './player';
import { Conversation, conversationInputs } from './conversation';
import { movePlayer } from './movement';
import { inputHandler } from './inputHandler';
import { point } from '../util/types';
import { Descriptions } from '../../data/characters';
import { AgentDescription } from './agentDescription';
import { Agent } from './agent';
import { dispatchCivAction } from './civInputs';
import { gameDate } from '../../data/calendar';

/** A teaching / joint-research move an agent attached to a conversation message. */
export const conversationResearch = v.object({
  kind: v.union(v.literal('teach'), v.literal('collaborate')),
  techId: v.string(),
});

/** Items an agent hands to its conversation partner with a [[GIVE:item:qty]] tag. */
export const conversationGift = v.object({ itemId: v.string(), quantity: v.number() });

export const agentInputs = {
  finishRememberConversation: inputHandler({
    args: {
      operationId: v.string(),
      agentId,
      // The conversation memory's importance, counted towards the next reflection.
      importance: v.optional(v.number()),
    },
    handler: (game, now, args) => {
      const agentId = parseGameId('agents', args.agentId);
      const agent = game.world.agents.get(agentId);
      if (!agent) {
        throw new Error(`Couldn't find agent: ${agentId}`);
      }
      if (
        !agent.inProgressOperation ||
        agent.inProgressOperation.operationId !== args.operationId
      ) {
        console.debug(`Agent ${agentId} isn't remembering ${args.operationId}`);
      } else {
        delete agent.inProgressOperation;
        delete agent.toRemember;
      }
      if (args.importance !== undefined) {
        game.addImportance(agent.playerId, Math.max(0, Math.min(10, args.importance)));
      }
      return null;
    },
  }),
  finishPlan: inputHandler({
    args: {
      operationId: v.string(),
      agentId,
      // The game day planned (undefined if planning failed before working it out).
      day: v.optional(v.number()),
      outcome: v.string(),
    },
    handler: (game, now, args) => {
      const agent = game.world.agents.get(parseGameId('agents', args.agentId));
      if (!agent) return null;
      if (agent.inProgressOperation?.operationId === args.operationId) {
        delete agent.inProgressOperation;
      }
      // Even a failed attempt counts for the day, so a broken LLM can't cause a retry loop;
      // the agent still decides step by step without a plan.
      agent.planDay = args.day ?? gameDate(game.world.civ.clock(now), now).day;
      agent.reactPending = false;
      agent.lastPlanAt = now;
      return null;
    },
  }),
  finishReflection: inputHandler({
    args: {
      operationId: v.string(),
      agentId,
      // Importance still waiting to be reflected on (0 after a reflection).
      pendingImportance: v.number(),
      // How many reflections were stored.
      stored: v.number(),
    },
    handler: (game, now, args) => {
      const agent = game.world.agents.get(parseGameId('agents', args.agentId));
      if (!agent) return null;
      if (agent.inProgressOperation?.operationId === args.operationId) {
        delete agent.inProgressOperation;
      }
      // Whatever happened, wait out the cooldown before trying again, and resync the
      // counter with what the database actually holds.
      agent.lastReflectionAt = now;
      agent.importanceSinceReflection = Math.max(0, Math.min(10_000, args.pendingImportance));
      return null;
    },
  }),
  finishDoSomething: inputHandler({
    args: {
      operationId: v.string(),
      agentId: v.id('agents'),
      destination: v.optional(point),
      invitee: v.optional(v.id('players')),
      activity: v.optional(activity),
    },
    handler: (game, now, args) => {
      const agentId = parseGameId('agents', args.agentId);
      const agent = game.world.agents.get(agentId);
      if (!agent) {
        throw new Error(`Couldn't find agent: ${agentId}`);
      }
      if (
        !agent.inProgressOperation ||
        agent.inProgressOperation.operationId !== args.operationId
      ) {
        console.debug(`Agent ${agentId} didn't have ${args.operationId} in progress`);
        return null;
      }
      delete agent.inProgressOperation;
      const player = game.world.players.get(agent.playerId)!;
      if (args.invitee) {
        const inviteeId = parseGameId('players', args.invitee);
        const invitee = game.world.players.get(inviteeId);
        if (!invitee) {
          throw new Error(`Couldn't find player: ${inviteeId}`);
        }
        Conversation.start(game, now, player, invitee);
        agent.lastInviteAttempt = now;
      }
      if (args.destination) {
        movePlayer(game, now, player, args.destination);
      }
      if (args.activity) {
        player.activity = args.activity;
      }
      return null;
    },
  }),
  agentFinishSendingMessage: inputHandler({
    args: {
      agentId,
      conversationId,
      timestamp: v.number(),
      operationId: v.string(),
      leaveConversation: v.boolean(),
      research: v.optional(conversationResearch),
      gift: v.optional(conversationGift),
    },
    handler: (game, now, args) => {
      const agentId = parseGameId('agents', args.agentId);
      const agent = game.world.agents.get(agentId);
      if (!agent) {
        throw new Error(`Couldn't find agent: ${agentId}`);
      }
      const player = game.world.players.get(agent.playerId);
      if (!player) {
        throw new Error(`Couldn't find player: ${agent.playerId}`);
      }
      const conversationId = parseGameId('conversations', args.conversationId);
      const conversation = game.world.conversations.get(conversationId);
      if (!conversation) {
        throw new Error(`Couldn't find conversation: ${conversationId}`);
      }
      if (
        !agent.inProgressOperation ||
        agent.inProgressOperation.operationId !== args.operationId
      ) {
        console.debug(`Agent ${agentId} wasn't sending a message ${args.operationId}`);
        return null;
      }
      delete agent.inProgressOperation;
      conversationInputs.finishSendingMessage.handler(game, now, {
        playerId: agent.playerId,
        conversationId: args.conversationId,
        timestamp: args.timestamp,
      });
      // Apply teaching / collaboration while the conversation (and so the "are they
      // talking to each other?" check) still exists, i.e. before leaving.
      if (args.research) {
        const partnerId = [...conversation.participants.keys()].find((id) => id !== player.id);
        if (partnerId) {
          const action =
            args.research.kind === 'teach'
              ? { kind: 'teach' as const, learnerId: partnerId, techId: args.research.techId }
              : { kind: 'collaborate' as const, partnerId, techId: args.research.techId };
          const result = dispatchCivAction(game, now, player, action);
          game.logOutcome(
            player.id,
            result.ok
              ? { kind: 'success', action: action.kind, text: result.message }
              : { kind: 'failure', action: action.kind, text: result.reason },
          );
        }
      }
      if (args.gift) {
        const recipientId = [...conversation.participants.keys()].find((id) => id !== player.id);
        if (recipientId) {
          const result = dispatchCivAction(game, now, player, {
            kind: 'give',
            recipientId,
            itemId: args.gift.itemId,
            quantity: args.gift.quantity,
          });
          game.logOutcome(
            player.id,
            result.ok
              ? { kind: 'success', action: 'give', text: result.message }
              : { kind: 'failure', action: 'give', text: result.reason },
          );
        }
      }
      if (args.leaveConversation) {
        conversation.leave(game, now, player);
      }
      return null;
    },
  }),
  createAgent: inputHandler({
    args: {
      descriptionIndex: v.number(),
    },
    handler: (game, now, args) => {
      const description = Descriptions[args.descriptionIndex];
      const playerId = Player.join(
        game,
        now,
        description.name,
        description.character,
        description.identity,
      );
      const agentId = game.allocId('agents');
      game.world.agents.set(
        agentId,
        new Agent({
          id: agentId,
          playerId: playerId,
          inProgressOperation: undefined,
          lastConversation: undefined,
          lastInviteAttempt: undefined,
          toRemember: undefined,
        }),
      );
      game.agentDescriptions.set(
        agentId,
        new AgentDescription({
          agentId: agentId,
          identity: description.identity,
          plan: description.plan,
        }),
      );
      return { agentId };
    },
  }),
};
