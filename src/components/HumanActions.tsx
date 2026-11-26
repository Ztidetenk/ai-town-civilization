import { Id } from '../../convex/_generated/dataModel';
import { ITEMS, isItemId } from '../../data/techTree.ts';
import { buildCognitionContext } from '../../convex/agent/cognition.ts';
import type { Player } from '../../convex/aiTown/player.ts';
import { ServerGame } from '../hooks/serverGame.ts';
import { useSendInput } from '../hooks/sendInput.ts';
import { toastOnError } from '../toasts.ts';

// Lets a human player do what the agents do. The options come from the same context
// builder the agents' prompts use (nearby resources, ideas within reach, what can be
// crafted or built and where), and every click goes through the same validated engine
// inputs, so a rejected action shows the same reason an agent would get.

function Action({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      className="rounded bg-clay-700 hover:bg-clay-500 px-2 py-1 text-xs text-white pointer-events-auto"
      onClick={onClick}
    >
      {label}
    </button>
  );
}

export default function HumanActions({
  engineId,
  game,
  player,
  partnerId,
}: {
  engineId: Id<'engines'>;
  game: ServerGame;
  player: Player;
  // The person you're talking to, if any (for giving shells).
  partnerId?: string;
}) {
  const gather = useSendInput(engineId, 'gatherResource');
  const research = useSendInput(engineId, 'researchTech');
  const craft = useSendInput(engineId, 'craftItem');
  const build = useSendInput(engineId, 'constructStructure');
  const eat = useSendInput(engineId, 'consumeItem');
  const give = useSendInput(engineId, 'giveItem');

  const ctx = buildCognitionContext(
    {
      world: game.world.serialize(),
      map: game.worldMap,
      playerId: player.id,
      names: {},
      identity: '',
      plan: '',
      scratchpad: [],
    },
    Date.now(),
  );
  const playerId = player.id;
  const foods = Object.entries(player.inventory).filter(([i, q]) => q > 0 && isItemId(i) && ITEMS[i].food);
  const nodes = ctx.entities.filter((e) => e.id.startsWith('r:'));

  return (
    <div className="box mb-6">
      <div className="bg-brown-700 p-3 text-sm space-y-2">
        <h3 className="font-display text-lg tracking-wide">Your actions</h3>
        <Section title="Gather">
          {nodes.map((n) => (
            <Action
              key={n.id}
              label={`${n.label} (${n.distance} away)`}
              onClick={() => void toastOnError(gather({ playerId, targetId: n.id, quantity: 5 }))}
            />
          ))}
        </Section>
        <Section title="Research">
          {ctx.frontier.map((f) => (
            <Action
              key={f.id}
              label={`${f.name} ${f.progress}/${f.required}`}
              onClick={() => void toastOnError(research({ playerId, techId: f.id }))}
            />
          ))}
        </Section>
        <Section title="Craft">
          {ctx.craftable.map((r) => (
            <Action key={r} label={r.replace(/_/g, ' ')} onClick={() => void toastOnError(craft({ playerId, recipeId: r }))} />
          ))}
        </Section>
        <Section title="Build">
          {ctx.buildable
            .filter((b) => b.site)
            .map((b) => (
              <Action
                key={b.type}
                label={`${b.name} at (${b.site!.x}, ${b.site!.y})`}
                onClick={() =>
                  void toastOnError(build({ playerId, structureType: b.type, x: b.site!.x, y: b.site!.y }))
                }
              />
            ))}
        </Section>
        <Section title="Eat">
          {foods.map(([item, qty]) => (
            <Action
              key={item}
              label={`${ITEMS[item as keyof typeof ITEMS].emoji} ${ITEMS[item as keyof typeof ITEMS].name} (${qty})`}
              onClick={() => void toastOnError(eat({ playerId, itemId: item }))}
            />
          ))}
        </Section>
        {partnerId && (player.inventory.shells ?? 0) > 0 && (
          <Section title="Give">
            {[1, 5].map((n) => (
              <Action
                key={n}
                label={`🐚 ${n} shell${n === 1 ? '' : 's'}`}
                onClick={() => void toastOnError(give({ playerId, recipientId: partnerId, itemId: 'shells', quantity: n }))}
              />
            ))}
          </Section>
        )}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const items = Array.isArray(children) ? children.filter(Boolean) : children ? [children] : [];
  return (
    <div>
      <p className="text-xs text-brown-300">{title}</p>
      {items.length === 0 ? (
        <p className="text-xs italic text-brown-300">Nothing right now</p>
      ) : (
        <div className="mt-0.5 flex flex-wrap gap-1">{children}</div>
      )}
    </div>
  );
}
