import {
  ERA_IDS,
  TECHS,
  TECH_IDS,
  adjacentTechs,
  canGatherResource,
  canUseRecipe,
  inventoryWeight,
  itemObtainable,
  techMultiplier,
  techsThroughEra,
  topologicalTechOrder,
  townEra,
  validateTechTree,
} from './techTree';

describe('tech tree', () => {
  test('passes every structural invariant', () => {
    expect(validateTechTree()).toEqual([]);
  });

  test('the validator catches broken data', () => {
    const tech = TECHS.bronze_tools;
    const original = tech.prerequisites;
    try {
      // Without woodworking there's no workshop to cast bronze tools in.
      tech.prerequisites = ['alloying', 'hafting'];
      expect(validateTechTree().join('\n')).toMatch(/bronze_axe.*workshop/);
      tech.prerequisites = original;
      // scientific_method already depends on observation, so this closes a loop.
      TECHS.observation.prerequisites = ['scientific_method'];
      expect(validateTechTree().join('\n')).toMatch(/cycle/);
    } finally {
      tech.prerequisites = original;
      TECHS.observation.prerequisites = [];
      validateTechTree();
    }
    expect(validateTechTree()).toEqual([]);
  });

  test('topological order puts prerequisites first', () => {
    const order = topologicalTechOrder();
    expect(new Set(order).size).toBe(TECH_IDS.length);
    const position = new Map(order.map((id, i) => [id, i]));
    for (const id of TECH_IDS) {
      for (const p of TECHS[id].prerequisites) {
        expect(position.get(p)!).toBeLessThan(position.get(id)!);
      }
    }
  });

  test('every era has at least one tech and the last era reaches every tech', () => {
    for (const era of ERA_IDS) {
      expect(TECH_IDS.some((id) => TECHS[id].era === era)).toBe(true);
    }
    expect(techsThroughEra(ERA_IDS[ERA_IDS.length - 1]).length).toBe(TECH_IDS.length);
  });

  test('a town starting from nothing can only research root techs', () => {
    const roots = adjacentTechs(new Set());
    expect(roots.sort()).toEqual(['foraging', 'observation']);
    for (const id of roots) {
      expect(TECHS[id].prerequisites).toEqual([]);
    }
  });

  test('every tech is eventually reachable by researching adjacent techs', () => {
    const known = new Set<string>();
    for (;;) {
      const next = adjacentTechs(known);
      if (next.length === 0) break;
      next.forEach((id) => known.add(id));
    }
    expect(known.size).toBe(TECH_IDS.length);
  });

  test('a fresh town can feed itself and build its first prototypes', () => {
    const none = new Set<string>();
    expect(itemObtainable('berries', none)).toBe(true);
    expect(itemObtainable('flint', none)).toBe(true);
    expect(itemObtainable('wood', none)).toBe(true);
    expect(itemObtainable('grain', none)).toBe(false);
    expect(itemObtainable('cooked_meal', none)).toBe(false);
    expect(itemObtainable('cooked_meal', new Set(['fire', 'cooking', 'foraging', 'observation']))).toBe(
      true,
    );
  });

  test('gating helpers', () => {
    expect(canGatherResource('copper_vein', new Set())).toBe(false);
    expect(canGatherResource('copper_vein', new Set(['mining']))).toBe(true);
    expect(canUseRecipe('flint_knife', new Set())).toBe(false);
    expect(canUseRecipe('flint_knife', new Set(['stone_knapping']))).toBe(true);
  });

  test('era, modifiers, and weight', () => {
    expect(townEra([])).toBe('foraging');
    expect(townEra(['observation', 'fire'])).toBe('fire');
    expect(townEra(['bogus_tech'])).toBe('foraging');
    expect(techMultiplier(['observation', 'mathematics'], 'researchSpeed')).toBeCloseTo(1.1 * 1.25);
    expect(techMultiplier([], 'moveSpeed')).toBe(1);
    expect(inventoryWeight({ wood: 2, stone: 1, cart: 1, bogus: 100 })).toBe(7);
  });
});
