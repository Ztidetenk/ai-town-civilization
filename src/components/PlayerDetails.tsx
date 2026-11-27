import { useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import { Id } from '../../convex/_generated/dataModel';
import { SelectElement } from './Player';
import { Messages } from './Messages';
import { toastOnError } from '../toasts';
import { useSendInput } from '../hooks/sendInput';
import { GameId } from '../../convex/aiTown/ids';
import { ServerGame } from '../hooks/serverGame';
import CivPlayerInfo from './CivPlayerInfo';
import HumanActions from './HumanActions';
import { Avatar } from './ui/Avatar';
import { BackIcon } from './ui/Icons';

// A person's page in the journal: who they are, how they're faring, what they know and are
// thinking, their conversations, and (for you) what you can do.
export default function PlayerDetails({
  worldId,
  engineId,
  game,
  playerId,
  setSelectedElement,
  scrollViewRef,
}: {
  worldId: Id<'worlds'>;
  engineId: Id<'engines'>;
  game: ServerGame;
  playerId?: GameId<'players'>;
  setSelectedElement: SelectElement;
  scrollViewRef: React.RefObject<HTMLDivElement>;
}) {
  const humanTokenIdentifier = useQuery(api.world.userStatus, { worldId });

  const players = [...game.world.players.values()];
  const humanPlayer = players.find((p) => p.human === humanTokenIdentifier);
  const humanConversation = humanPlayer ? game.world.playerConversation(humanPlayer) : undefined;
  // Always show the other person if you're in a conversation with them.
  if (humanPlayer && humanConversation) {
    const otherPlayerIds = [...humanConversation.participants.keys()].filter((p) => p !== humanPlayer.id);
    playerId = otherPlayerIds[0];
  }

  const player = playerId && game.world.players.get(playerId);
  const playerConversation = player && game.world.playerConversation(player);

  const previousConversation = useQuery(
    api.world.previousConversation,
    playerId ? { worldId, playerId } : 'skip',
  );

  const playerDescription = playerId && game.playerDescriptions.get(playerId);

  const startConversation = useSendInput(engineId, 'startConversation');
  const acceptInvite = useSendInput(engineId, 'acceptInvite');
  const rejectInvite = useSendInput(engineId, 'rejectInvite');
  const leaveConversation = useSendInput(engineId, 'leaveConversation');

  if (!playerId || !player) {
    return null;
  }
  const isMe = humanPlayer && player.id === humanPlayer.id;
  const canInvite = !isMe && !playerConversation && humanPlayer && !humanConversation;
  const sameConversation =
    !isMe &&
    humanPlayer &&
    humanConversation &&
    playerConversation &&
    humanConversation.id === playerConversation.id;

  const humanStatus =
    humanPlayer && humanConversation && humanConversation.participants.get(humanPlayer.id)?.status;
  const playerStatus = playerConversation && playerConversation.participants.get(playerId)?.status;

  const haveInvite = sameConversation && humanStatus?.kind === 'invited';
  const waitingForAccept =
    sameConversation && playerConversation.participants.get(playerId)?.status.kind === 'invited';
  const waitingForNearby =
    sameConversation && playerStatus?.kind === 'walkingOver' && humanStatus?.kind === 'walkingOver';

  const inConversationWithMe =
    sameConversation && playerStatus?.kind === 'participating' && humanStatus?.kind === 'participating';

  const partnerId =
    playerConversation && [...playerConversation.participants.keys()].find((id) => id !== player.id);
  const partnerName = partnerId && game.playerDescriptions.get(partnerId)?.name;

  const onStartConversation = async () => {
    if (!humanPlayer || !playerId) return;
    await toastOnError(startConversation({ playerId: humanPlayer.id, invitee: playerId }));
  };
  const onAcceptInvite = async () => {
    if (!humanPlayer || !humanConversation || !playerId) return;
    await toastOnError(acceptInvite({ playerId: humanPlayer.id, conversationId: humanConversation.id }));
  };
  const onRejectInvite = async () => {
    if (!humanPlayer || !humanConversation) return;
    await toastOnError(rejectInvite({ playerId: humanPlayer.id, conversationId: humanConversation.id }));
  };
  const onLeaveConversation = async () => {
    if (!humanPlayer || !inConversationWithMe || !humanConversation) return;
    await toastOnError(leaveConversation({ playerId: humanPlayer.id, conversationId: humanConversation.id }));
  };

  return (
    <article className="animate-rise">
      <button
        type="button"
        className="mb-3 -ml-1 inline-flex items-center gap-1 text-[18px] text-sepia hover:text-ink"
        onClick={() => setSelectedElement(undefined)}
      >
        <BackIcon className="h-4 w-4" /> The band
      </button>

      <header className="flex items-center gap-3">
        <Avatar character={playerDescription?.character} size={56} ring={!!isMe} />
        <div className="min-w-0">
          <h2 className="page-title truncate text-[24px] leading-tight">{playerDescription?.name}</h2>
          <p className="text-[18px] text-sepia">
            {isMe ? 'This is you' : playerConversation ? `Talking with ${partnerName ?? 'someone'}` : 'Going about the day'}
          </p>
        </div>
      </header>

      {(canInvite || waitingForAccept || waitingForNearby || inConversationWithMe || haveInvite) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {canInvite && (
            <button className="btn-ink" onClick={onStartConversation}>
              Start a conversation
            </button>
          )}
          {waitingForAccept && <span className="btn-page opacity-70">Waiting for them to accept…</span>}
          {waitingForNearby && <span className="btn-page opacity-70">Walking over…</span>}
          {inConversationWithMe && (
            <button className="btn-page" onClick={onLeaveConversation}>
              Leave conversation
            </button>
          )}
          {haveInvite && (
            <>
              <button className="btn-ink" onClick={onAcceptInvite}>
                Accept
              </button>
              <button className="btn-page" onClick={onRejectInvite}>
                Decline
              </button>
            </>
          )}
        </div>
      )}

      {!isMe && playerDescription?.description && (
        <p className="mt-4 text-[22px] leading-snug text-ink/[0.85]">{playerDescription.description}</p>
      )}

      {humanPlayer && (isMe || inConversationWithMe) && (
        <div className="mt-5">
          <HumanActions
            engineId={engineId}
            game={game}
            player={humanPlayer}
            partnerId={inConversationWithMe ? player.id : undefined}
          />
        </div>
      )}

      <div className="mt-5">
        <CivPlayerInfo worldId={worldId} game={game} player={player} />
      </div>

      {!isMe && playerConversation && playerStatus?.kind === 'participating' && (
        <section className="mt-6">
          <h3 className="eyebrow text-sepia">Conversation{partnerName ? ` with ${partnerName}` : ''}</h3>
          <Messages
            worldId={worldId}
            engineId={engineId}
            inConversationWithMe={inConversationWithMe ?? false}
            conversation={{ kind: 'active', doc: playerConversation }}
            humanPlayer={humanPlayer}
            scrollViewRef={scrollViewRef}
          />
        </section>
      )}
      {!playerConversation && previousConversation && (
        <section className="mt-6">
          <h3 className="eyebrow text-sepia">Last conversation</h3>
          <Messages
            worldId={worldId}
            engineId={engineId}
            inConversationWithMe={false}
            conversation={{ kind: 'archived', doc: previousConversation }}
            humanPlayer={humanPlayer}
            scrollViewRef={scrollViewRef}
          />
        </section>
      )}
    </article>
  );
}
