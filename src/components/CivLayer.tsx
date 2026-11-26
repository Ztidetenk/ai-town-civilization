import * as PIXI from 'pixi.js';
import { Container, Graphics, Text, useTick } from '@pixi/react';
import { useCallback, useMemo, useRef } from 'react';
import { RESOURCE_TYPES, STRUCTURES } from '../../data/techTree.ts';
import type { ResourceNode, Structure } from '../../convex/aiTown/civilization.ts';
import { ServerGame } from '../hooks/serverGame.ts';

// Renders the civilization layer on the map: resource nodes (with a stock bar), built
// structures, and burning campfires with flicker and smoke. Drawn above the static map and
// below the characters. Nothing here is interactive, so clicks fall through to the map.

const emojiStyle = new PIXI.TextStyle({ fontSize: 22 });

export function CivLayer({ game, now }: { game: ServerGame; now: number }) {
  const tileDim = game.worldMap.tileDim;
  const nodes = [...game.world.resourceNodes.values()];
  const structures = [...game.world.structures.values()];
  return (
    <Container>
      {nodes.map((n) => (
        <ResourceSprite key={n.id} node={n} tileDim={tileDim} />
      ))}
      {structures.map((s) =>
        s.type === 'campfire' ? (
          <Campfire key={s.id} structure={s} tileDim={tileDim} lit={(s.fuelUntil ?? 0) > now} />
        ) : (
          <StructureSprite key={s.id} structure={s} tileDim={tileDim} />
        ),
      )}
    </Container>
  );
}

function ResourceSprite({ node, tileDim }: { node: ResourceNode; tileDim: number }) {
  const def = RESOURCE_TYPES[node.type];
  const fraction = Math.max(0, Math.min(1, node.quantity / def.maxQuantity));
  const drawBar = useCallback(
    (g: PIXI.Graphics) => {
      g.clear();
      g.beginFill(0x181425, 0.6);
      g.drawRoundedRect(-11, 11, 22, 4, 2);
      g.endFill();
      g.beginFill(fraction > 0.3 ? 0x7ec850 : 0xe4a672, 0.9);
      g.drawRoundedRect(-11, 11, 22 * fraction, 4, 2);
      g.endFill();
    },
    [fraction],
  );
  return (
    <Container x={node.x * tileDim + tileDim / 2} y={node.y * tileDim + tileDim / 2}>
      <Text
        text={def.emoji}
        style={emojiStyle}
        anchor={0.5}
        // Depleted nodes fade out until they regrow.
        alpha={node.quantity < 1 ? 0.3 : 0.55 + 0.45 * fraction}
      />
      <Graphics draw={drawBar} />
    </Container>
  );
}

const STRUCTURE_FILL: Partial<Record<Structure['type'], number>> = {
  farm_plot: 0x5a7d2a,
  monument: 0x8b9bb4,
  library: 0x743f39,
  observatory: 0x3a4466,
};

function StructureSprite({ structure, tileDim }: { structure: Structure; tileDim: number }) {
  const def = STRUCTURES[structure.type];
  const fill = STRUCTURE_FILL[structure.type] ?? 0xb86f50;
  const draw = useCallback(
    (g: PIXI.Graphics) => {
      g.clear();
      g.lineStyle(2, 0x3f2832, 0.9);
      g.beginFill(fill, def.blocksMovement ? 0.85 : 0.5);
      g.drawRoundedRect(-tileDim / 2 + 1, -tileDim / 2 + 1, tileDim - 2, tileDim - 2, 6);
      g.endFill();
    },
    [fill, tileDim, def.blocksMovement],
  );
  // Farms show ripe grain once there's something to harvest.
  const emoji = structure.type === 'farm_plot' && (structure.stock ?? 0) >= 1 ? '🌾' : def.emoji;
  return (
    <Container x={structure.x * tileDim + tileDim / 2} y={structure.y * tileDim + tileDim / 2}>
      <Graphics draw={draw} />
      <Text text={emoji} style={emojiStyle} anchor={0.5} />
    </Container>
  );
}

const SMOKE_PUFFS = 3;

function Campfire({ structure, tileDim, lit }: { structure: Structure; tileDim: number; lit: boolean }) {
  const flame = useRef<PIXI.Text | null>(null);
  const glow = useRef<PIXI.Graphics | null>(null);
  const puffs = useRef<Array<PIXI.Graphics | null>>([]);
  const time = useRef(Math.random() * 100);
  // Stagger puffs so smoke rises continuously.
  const offsets = useMemo(() => [...Array(SMOKE_PUFFS)].map((_, i) => i / SMOKE_PUFFS), []);

  // Animate by mutating Pixi objects directly rather than re-rendering React every frame.
  useTick((delta) => {
    if (!lit) return;
    time.current += delta / 60;
    const t = time.current;
    const flicker = 1 + 0.08 * Math.sin(t * 13) + 0.05 * Math.sin(t * 29 + 1);
    if (flame.current) {
      flame.current.scale.set(flicker, 1 + 0.12 * Math.sin(t * 17));
      flame.current.alpha = 0.85 + 0.15 * Math.sin(t * 23);
    }
    if (glow.current) glow.current.alpha = 0.25 + 0.1 * Math.sin(t * 11);
    puffs.current.forEach((p, i) => {
      if (!p) return;
      const phase = (t * 0.5 + offsets[i]) % 1;
      p.y = -8 - phase * 26;
      p.x = Math.sin((t + i) * 2) * 3 + phase * 4;
      p.alpha = 0.45 * (1 - phase);
      p.scale.set(0.6 + phase);
    });
  });

  const drawGlow = useCallback((g: PIXI.Graphics) => {
    g.clear();
    g.beginFill(0xffa040, 1);
    g.drawCircle(0, 2, tileDim * 0.6);
    g.endFill();
  }, [tileDim]);
  const drawPuff = useCallback((g: PIXI.Graphics) => {
    g.clear();
    g.beginFill(0xc0cbdc, 1);
    g.drawCircle(0, 0, 4);
    g.endFill();
  }, []);
  const drawStones = useCallback((g: PIXI.Graphics) => {
    g.clear();
    g.beginFill(0x5a6988, 1);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      g.drawCircle(Math.cos(a) * 10, 8 + Math.sin(a) * 4, 3);
    }
    g.endFill();
  }, []);

  return (
    <Container x={structure.x * tileDim + tileDim / 2} y={structure.y * tileDim + tileDim / 2}>
      {lit && <Graphics ref={glow} draw={drawGlow} alpha={0.3} />}
      <Graphics draw={drawStones} />
      {lit ? (
        <>
          <Text ref={flame} text="🔥" style={emojiStyle} anchor={{ x: 0.5, y: 0.8 }} y={6} />
          {offsets.map((_, i) => (
            <Graphics
              key={i}
              ref={(g: PIXI.Graphics | null) => {
                puffs.current[i] = g;
              }}
              draw={drawPuff}
            />
          ))}
        </>
      ) : (
        // A burnt-out fire: charred wood waiting for someone to add fuel.
        <Text text="🪵" style={emojiStyle} anchor={0.5} y={2} alpha={0.5} />
      )}
    </Container>
  );
}

/** A dark-blue wash over the map at dusk, night and dawn. Not interactive. */
export function NightOverlay({ width, height, alpha }: { width: number; height: number; alpha: number }) {
  // Quantize so the overlay redraws a few times per dusk, not every frame.
  const level = Math.round(alpha * 50) / 50;
  const draw = useCallback(
    (g: PIXI.Graphics) => {
      g.clear();
      if (level <= 0) return;
      g.beginFill(0x0b1030, level);
      g.drawRect(0, 0, width, height);
      g.endFill();
    },
    [width, height, level],
  );
  return <Graphics draw={draw} eventMode="none" />;
}
