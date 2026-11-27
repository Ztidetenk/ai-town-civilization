/**
 * Static civilization data: eras, items, resource types, structures, recipes, and the
 * technology DAG.
 *
 * Everything here is code, not database state. The engine (`World`) only stores compact
 * string IDs from this file (e.g. a player's `knownTech: ['fire', 'cooking']`), and all
 * names / descriptions / costs are looked up from here at runtime. That keeps the
 * `worlds` document small even as the tech tree grows.
 *
 * IDs are declared first as `as const` arrays so that every definition table below is a
 * `Record<Id, Def>`: forgetting to define an ID, or referencing one that doesn't exist,
 * is a compile error. Cross-table invariants that the type system can't express (DAG
 * acyclicity, era ordering, etc.) are checked by `validateTechTree()` and its test.
 *
 * Stored IDs are validated with the `is*Id` guards rather than Convex literal unions so
 * that renaming or removing a tech never makes an existing world document fail schema
 * validation; handlers simply reject unknown IDs.
 */

// ---------------------------------------------------------------------------
// Eras
// ---------------------------------------------------------------------------

export const ERA_IDS = [
  'foraging',
  'fire',
  'tools',
  'transport',
  'agriculture',
  'metallurgy',
] as const;
export type EraId = (typeof ERA_IDS)[number];

export const ERAS: Record<EraId, { name: string; description: string }> = {
  foraging: {
    name: 'Primitive / Foraging',
    description: 'Bare hands, sharp eyes. Survival depends on what can be picked up or picked.',
  },
  fire: {
    name: 'Fire & Cooking',
    description: 'Controlled fire makes food safer and far more nourishing.',
  },
  tools: {
    name: 'Stone & Wood Tools',
    description: 'Shaped stone and bound handles multiply what a pair of hands can do.',
  },
  transport: {
    name: 'The Wheel & Transport',
    description: 'Rolling instead of dragging: heavy loads move farther with less effort.',
  },
  agriculture: {
    name: 'Agriculture & Construction',
    description: 'Food is grown rather than found, and fired clay builds permanent things.',
  },
  metallurgy: {
    name: 'Metallurgy & Advanced Science',
    description: 'Ore becomes metal, marks become writing, and observation becomes method.',
  },
};

export function eraIndex(era: EraId): number {
  return ERA_IDS.indexOf(era);
}

// ---------------------------------------------------------------------------
// IDs
// ---------------------------------------------------------------------------

export const RESOURCE_TYPE_IDS = [
  'tree',
  'stone_outcrop',
  'flint_deposit',
  'reed_bed',
  'clay_pit',
  'berry_bush',
  'wild_grain',
  'water_source',
  'copper_vein',
  'tin_vein',
  'shell_bed',
] as const;
export type ResourceTypeId = (typeof RESOURCE_TYPE_IDS)[number];

export const ITEM_IDS = [
  // Raw materials
  'wood',
  'stone',
  'flint',
  'fiber',
  'clay',
  'berries',
  'grain',
  'water',
  'copper_ore',
  'tin_ore',
  // Currency: shells are the band's money, traded between people.
  'shells',
  // Food
  'cooked_meal',
  'bread',
  // Tools & equipment
  'flint_knife',
  'stone_axe',
  'stone_pickaxe',
  'hoe',
  'cart',
  'bronze_axe',
  'bronze_pickaxe',
  // Intermediate goods
  'rope',
  'plank',
  'axle',
  'wheel',
  'clay_pot',
  'brick',
  'charcoal',
  'clay_tablet',
  'copper_ingot',
  'bronze_ingot',
] as const;
export type ItemId = (typeof ITEM_IDS)[number];

export const STRUCTURE_TYPE_IDS = [
  'campfire',
  'workshop',
  'storage_chest',
  'monument',
  'farm_plot',
  'kiln',
  'granary',
  'library',
  'furnace',
  'observatory',
  'market',
  'sleeping_mat',
  'drying_rack',
  'message_stone',
] as const;
export type StructureTypeId = (typeof STRUCTURE_TYPE_IDS)[number];

export const RECIPE_IDS = [
  'flint_knife',
  'rope',
  'stone_axe',
  'stone_pickaxe',
  'roast_berries',
  'roast_grain',
  'plank',
  'hoe',
  'axle',
  'wheel',
  'cart',
  'clay_pot',
  'brick',
  'bake_bread',
  'charcoal',
  'clay_tablet',
  'smelt_copper',
  'alloy_bronze',
  'bronze_axe',
  'bronze_pickaxe',
] as const;
export type RecipeId = (typeof RECIPE_IDS)[number];

export const TECH_IDS = [
  // foraging
  'observation',
  'foraging',
  'oral_tradition',
  // fire
  'fire',
  'cooking',
  // tools
  'stone_knapping',
  'cordage',
  'hafting',
  'woodworking',
  'symbolic_marking',
  // transport
  'rollers',
  'axle_concept',
  'wheel',
  'cart',
  // agriculture
  'seed_selection',
  'agriculture',
  'pottery',
  'masonry',
  'food_storage',
  'baking',
  'writing',
  'markets',
  // metallurgy
  'mining',
  'charcoal_making',
  'smelting',
  'alloying',
  'bronze_tools',
  'mathematics',
  'archives',
  'astronomy',
  'scientific_method',
] as const;
export type TechId = (typeof TECH_IDS)[number];

const RESOURCE_TYPE_SET: ReadonlySet<string> = new Set(RESOURCE_TYPE_IDS);
const ITEM_SET: ReadonlySet<string> = new Set(ITEM_IDS);
const STRUCTURE_TYPE_SET: ReadonlySet<string> = new Set(STRUCTURE_TYPE_IDS);
const RECIPE_SET: ReadonlySet<string> = new Set(RECIPE_IDS);
const TECH_SET: ReadonlySet<string> = new Set(TECH_IDS);
const ERA_SET: ReadonlySet<string> = new Set(ERA_IDS);

export const isResourceTypeId = (s: unknown): s is ResourceTypeId =>
  typeof s === 'string' && RESOURCE_TYPE_SET.has(s);
export const isItemId = (s: unknown): s is ItemId => typeof s === 'string' && ITEM_SET.has(s);
export const isStructureTypeId = (s: unknown): s is StructureTypeId =>
  typeof s === 'string' && STRUCTURE_TYPE_SET.has(s);
export const isRecipeId = (s: unknown): s is RecipeId => typeof s === 'string' && RECIPE_SET.has(s);
export const isTechId = (s: unknown): s is TechId => typeof s === 'string' && TECH_SET.has(s);
export const isEraId = (s: unknown): s is EraId => typeof s === 'string' && ERA_SET.has(s);

export type ItemCounts = Partial<Record<ItemId, number>>;

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

export type ItemDef = {
  name: string;
  emoji: string;
  /** Carry weight per unit, compared against MAX_CARRY_WEIGHT. */
  weight: number;
  /** Eating one unit restores `energy` and reduces `hunger` (both on a 0-100 scale). */
  food?: {
    energy: number;
    hunger: number;
    /** Cooked food makes agents think faster for a while (research speed boost). */
    wellFedMs?: number;
  };
  /** Holding this item multiplies gather speed at these resource types. */
  tool?: Partial<Record<ResourceTypeId, number>>;
  /** Passive bonuses while carried (only the best one of each stat applies). */
  equipment?: { carryMultiplier?: number; speedMultiplier?: number };
};

export const ITEMS: Record<ItemId, ItemDef> = {
  wood: { name: 'Wood', emoji: '🪵', weight: 2 },
  stone: { name: 'Stone', emoji: '🪨', weight: 3 },
  flint: { name: 'Flint', emoji: '🔷', weight: 1 },
  fiber: { name: 'Plant fiber', emoji: '🌿', weight: 0.5 },
  clay: { name: 'Clay', emoji: '🟫', weight: 2 },
  berries: {
    name: 'Wild berries',
    emoji: '🫐',
    weight: 0.2,
    food: { energy: 15, hunger: 15 },
  },
  grain: { name: 'Wild grain', emoji: '🌾', weight: 0.3, food: { energy: 10, hunger: 10 } },
  water: { name: 'Water', emoji: '💧', weight: 1 },
  copper_ore: { name: 'Copper ore', emoji: '🟠', weight: 3 },
  tin_ore: { name: 'Tin ore', emoji: '⚪', weight: 3 },
  shells: { name: 'Shells', emoji: '🐚', weight: 0.05 },

  cooked_meal: {
    name: 'Cooked meal',
    emoji: '🍲',
    weight: 0.5,
    food: { energy: 50, hunger: 45, wellFedMs: 3 * 60_000 },
  },
  bread: {
    name: 'Bread',
    emoji: '🍞',
    weight: 0.5,
    food: { energy: 70, hunger: 60, wellFedMs: 5 * 60_000 },
  },

  flint_knife: {
    name: 'Flint knife',
    emoji: '🔪',
    weight: 0.5,
    tool: { reed_bed: 1.5, berry_bush: 1.2 },
  },
  stone_axe: { name: 'Stone axe', emoji: '🪓', weight: 2, tool: { tree: 2 } },
  stone_pickaxe: {
    name: 'Stone pickaxe',
    emoji: '⛏️',
    weight: 2.5,
    tool: { stone_outcrop: 2, flint_deposit: 1.5, copper_vein: 1, tin_vein: 1 },
  },
  hoe: { name: 'Hoe', emoji: '🧑‍🌾', weight: 1.5, tool: { wild_grain: 2, clay_pit: 1.5 } },
  cart: {
    name: 'Cart',
    emoji: '🛒',
    // The cart rolls; it doesn't count against what you can carry.
    weight: 0,
    equipment: { carryMultiplier: 3, speedMultiplier: 1.2 },
  },
  bronze_axe: { name: 'Bronze axe', emoji: '🪓', weight: 2, tool: { tree: 3.5 } },
  bronze_pickaxe: {
    name: 'Bronze pickaxe',
    emoji: '⛏️',
    weight: 2,
    tool: { stone_outcrop: 3, flint_deposit: 2.5, copper_vein: 2.5, tin_vein: 2.5 },
  },

  rope: { name: 'Rope', emoji: '🪢', weight: 0.5 },
  plank: { name: 'Plank', emoji: '🟨', weight: 1.5 },
  axle: { name: 'Axle', emoji: '➖', weight: 2 },
  wheel: { name: 'Wheel', emoji: '🛞', weight: 3 },
  clay_pot: { name: 'Clay pot', emoji: '🏺', weight: 1.5 },
  brick: { name: 'Brick', emoji: '🧱', weight: 2 },
  charcoal: { name: 'Charcoal', emoji: '⚫', weight: 0.5 },
  clay_tablet: { name: 'Clay tablet', emoji: '📜', weight: 1 },
  copper_ingot: { name: 'Copper ingot', emoji: '🟧', weight: 2 },
  bronze_ingot: { name: 'Bronze ingot', emoji: '🟫', weight: 2 },
};

// ---------------------------------------------------------------------------
// Resource node types
// ---------------------------------------------------------------------------

export type ResourceTypeDef = {
  name: string;
  emoji: string;
  yields: ItemId;
  /** Time to gather one unit with bare hands and no modifiers. */
  gatherMs: number;
  /** Starting / maximum quantity of a freshly seeded node. */
  maxQuantity: number;
  /** Units regenerated per minute of game time, up to `maxQuantity`. */
  regenPerMinute: number;
  /** If true, gathering needs a carried item whose `tool` lists this resource type. */
  requiresTool: boolean;
  /** How many nodes of this type to seed on a fresh map. */
  seedCount: number;
};

export const RESOURCE_TYPES: Record<ResourceTypeId, ResourceTypeDef> = {
  tree: {
    name: 'Tree',
    emoji: '🌳',
    yields: 'wood',
    gatherMs: 4000,
    maxQuantity: 12,
    regenPerMinute: 0.5,
    requiresTool: false,
    seedCount: 14,
  },
  stone_outcrop: {
    name: 'Stone outcrop',
    emoji: '🪨',
    yields: 'stone',
    gatherMs: 5000,
    maxQuantity: 20,
    regenPerMinute: 0.2,
    requiresTool: false,
    seedCount: 6,
  },
  flint_deposit: {
    name: 'Flint deposit',
    emoji: '🔷',
    yields: 'flint',
    gatherMs: 5000,
    maxQuantity: 10,
    regenPerMinute: 0.2,
    requiresTool: false,
    seedCount: 4,
  },
  reed_bed: {
    name: 'Reed bed',
    emoji: '🌿',
    yields: 'fiber',
    gatherMs: 3000,
    maxQuantity: 15,
    regenPerMinute: 1,
    requiresTool: false,
    seedCount: 5,
  },
  clay_pit: {
    name: 'Clay pit',
    emoji: '🟫',
    yields: 'clay',
    gatherMs: 4000,
    maxQuantity: 15,
    regenPerMinute: 0.5,
    requiresTool: false,
    seedCount: 4,
  },
  berry_bush: {
    name: 'Berry bush',
    emoji: '🫐',
    yields: 'berries',
    gatherMs: 2500,
    maxQuantity: 10,
    regenPerMinute: 1.5,
    requiresTool: false,
    seedCount: 10,
  },
  wild_grain: {
    name: 'Wild grain',
    emoji: '🌾',
    yields: 'grain',
    gatherMs: 3000,
    maxQuantity: 12,
    regenPerMinute: 1,
    requiresTool: false,
    seedCount: 6,
  },
  water_source: {
    name: 'Spring',
    emoji: '💧',
    yields: 'water',
    gatherMs: 2000,
    maxQuantity: 50,
    regenPerMinute: 30,
    requiresTool: false,
    seedCount: 3,
  },
  copper_vein: {
    name: 'Copper vein',
    emoji: '🟠',
    yields: 'copper_ore',
    gatherMs: 7000,
    maxQuantity: 12,
    regenPerMinute: 0.1,
    requiresTool: true,
    seedCount: 3,
  },
  tin_vein: {
    name: 'Tin vein',
    emoji: '⚪',
    yields: 'tin_ore',
    gatherMs: 8000,
    maxQuantity: 8,
    regenPerMinute: 0.08,
    requiresTool: true,
    seedCount: 2,
  },
  shell_bed: {
    name: 'Shell bed',
    emoji: '🐚',
    yields: 'shells',
    gatherMs: 3000,
    maxQuantity: 15,
    regenPerMinute: 0.5,
    requiresTool: false,
    seedCount: 4,
  },
};

// ---------------------------------------------------------------------------
// Structures
// ---------------------------------------------------------------------------

export type StructureDef = {
  name: string;
  emoji: string;
  description: string;
  cost: ItemCounts;
  buildMs: number;
  /** Whether the structure's tile blocks movement. */
  blocksMovement: boolean;
  /** Recipes that need this structure can be crafted within this many tiles of it. */
  useRadius: number;
  /** Campfires burn out after this long unless refueled with wood. */
  fuelMs?: number;
  /** Shared storage capacity (in carry weight units). */
  storageWeight?: number;
  /** Grows this item over time; agents can gather from it like a resource node. */
  produces?: { item: ItemId; perMinute: number; max: number };
  /**
   * Knowledge broadcast: every tech the builder knew when it was finished becomes public
   * knowledge that all agents learn.
   */
  broadcastsKnowledge?: boolean;
  /** People can post goods for sale here and buy them with shells. */
  market?: boolean;
  /** Storage that only takes food (anyone hungry may eat from it). */
  foodOnly?: boolean;
  /** One person at a time can rest here, recovering this much energy per rest. */
  restEnergy?: number;
  /** People who know Symbolic Marking can carve short messages here for others to read. */
  holdsMarks?: boolean;
};

export const STRUCTURES: Record<StructureTypeId, StructureDef> = {
  campfire: {
    name: 'Campfire',
    emoji: '🔥',
    description: 'Controlled fire for warmth and cooking. Needs wood to keep burning.',
    cost: { wood: 4, stone: 3 },
    buildMs: 6000,
    blocksMovement: true,
    useRadius: 2,
    fuelMs: 10 * 60_000,
  },
  workshop: {
    name: 'Workshop',
    emoji: '🛠️',
    description: 'A sheltered workbench for precise woodwork and assembly.',
    cost: { wood: 10, stone: 4, rope: 2 },
    buildMs: 15000,
    blocksMovement: true,
    useRadius: 2,
  },
  storage_chest: {
    name: 'Storage chest',
    emoji: '📦',
    description: 'Shared storage so materials can be pooled by the whole town.',
    cost: { plank: 4, rope: 1 },
    buildMs: 8000,
    blocksMovement: true,
    useRadius: 1,
    storageWeight: 80,
  },
  monument: {
    name: 'Monument',
    emoji: '🗿',
    description: 'Carved standing stone recording what its builder knows for everyone to learn.',
    cost: { stone: 12 },
    buildMs: 20000,
    blocksMovement: true,
    useRadius: 2,
    broadcastsKnowledge: true,
  },
  farm_plot: {
    name: 'Farm plot',
    emoji: '🌱',
    description: 'Tilled, sown ground that grows grain reliably.',
    cost: { wood: 2, grain: 3, water: 2 },
    buildMs: 10000,
    blocksMovement: false,
    useRadius: 1,
    produces: { item: 'grain', perMinute: 2, max: 20 },
  },
  kiln: {
    name: 'Kiln',
    emoji: '🏺',
    description: 'An enclosed fire hot enough to harden clay into pottery and brick.',
    cost: { clay: 8, stone: 6 },
    buildMs: 15000,
    blocksMovement: true,
    useRadius: 2,
  },
  granary: {
    name: 'Granary',
    emoji: '🏚️',
    description: 'Raised, sealed storage that keeps large food surpluses safe.',
    cost: { clay: 10, wood: 6, clay_pot: 2 },
    buildMs: 20000,
    blocksMovement: true,
    useRadius: 1,
    storageWeight: 200,
  },
  library: {
    name: 'Library',
    emoji: '📚',
    description: 'Tablets of recorded knowledge that anyone can learn from.',
    cost: { brick: 12, wood: 6, clay_tablet: 6 },
    buildMs: 30000,
    blocksMovement: true,
    useRadius: 2,
    broadcastsKnowledge: true,
  },
  furnace: {
    name: 'Furnace',
    emoji: '⚒️',
    description: 'A bellows-fed, charcoal-fired furnace hot enough to smelt ore.',
    cost: { brick: 10, stone: 8, clay: 4 },
    buildMs: 25000,
    blocksMovement: true,
    useRadius: 2,
  },
  observatory: {
    name: 'Observatory',
    emoji: '🔭',
    description: 'A platform for systematic measurement of the sky.',
    cost: { brick: 20, stone: 10, clay_tablet: 4 },
    buildMs: 40000,
    blocksMovement: true,
    useRadius: 2,
  },
  market: {
    name: 'Market',
    emoji: '🏪',
    description: 'A trading ground where anyone can leave goods for sale and buy with shells.',
    cost: { wood: 6, stone: 4 },
    buildMs: 15000,
    blocksMovement: true,
    useRadius: 2,
    market: true,
  },
  sleeping_mat: {
    name: 'Sleeping mat',
    emoji: '🛏️',
    description: 'Woven reeds on a wooden frame. One person at a time rests here and wakes refreshed.',
    cost: { fiber: 3, wood: 1 },
    buildMs: 5000,
    blocksMovement: false,
    useRadius: 1,
    restEnergy: 35,
  },
  drying_rack: {
    name: 'Drying rack',
    emoji: '🧺',
    description: 'A rack where the band keeps a shared store of food that anyone hungry can eat from.',
    cost: { wood: 4, fiber: 2 },
    buildMs: 8000,
    blocksMovement: true,
    useRadius: 1,
    storageWeight: 30,
    foodOnly: true,
  },
  message_stone: {
    name: 'Message stone',
    emoji: '🪨',
    description: 'A flat standing stone where people carve short messages for whoever passes by.',
    cost: { stone: 3 },
    buildMs: 6000,
    blocksMovement: true,
    useRadius: 1,
    holdsMarks: true,
  },
};

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------

export type RecipeDef = {
  name: string;
  inputs: ItemCounts;
  output: { item: ItemId; quantity: number };
  craftMs: number;
  /** Must be within `useRadius` of a structure of this type (a campfire must be lit). */
  requiresStructure?: StructureTypeId;
  /** Must be carrying at least one of these items. */
  requiresToolOneOf?: ItemId[];
};

export const RECIPES: Record<RecipeId, RecipeDef> = {
  flint_knife: {
    name: 'Knap a flint knife',
    inputs: { flint: 2 },
    output: { item: 'flint_knife', quantity: 1 },
    craftMs: 4000,
  },
  rope: {
    name: 'Twist rope',
    inputs: { fiber: 3 },
    output: { item: 'rope', quantity: 1 },
    craftMs: 3000,
  },
  stone_axe: {
    name: 'Haft a stone axe',
    inputs: { stone: 2, wood: 1, rope: 1 },
    output: { item: 'stone_axe', quantity: 1 },
    craftMs: 6000,
  },
  stone_pickaxe: {
    name: 'Haft a stone pickaxe',
    inputs: { stone: 3, wood: 1, rope: 1 },
    output: { item: 'stone_pickaxe', quantity: 1 },
    craftMs: 6000,
  },
  roast_berries: {
    name: 'Roast berries',
    inputs: { berries: 3 },
    output: { item: 'cooked_meal', quantity: 1 },
    craftMs: 4000,
    requiresStructure: 'campfire',
  },
  roast_grain: {
    name: 'Parch grain',
    inputs: { grain: 3 },
    output: { item: 'cooked_meal', quantity: 1 },
    craftMs: 4000,
    requiresStructure: 'campfire',
  },
  plank: {
    name: 'Split planks',
    inputs: { wood: 2 },
    output: { item: 'plank', quantity: 2 },
    craftMs: 5000,
    requiresStructure: 'workshop',
    requiresToolOneOf: ['stone_axe', 'bronze_axe'],
  },
  hoe: {
    name: 'Make a hoe',
    inputs: { wood: 2, stone: 1, rope: 1 },
    output: { item: 'hoe', quantity: 1 },
    craftMs: 5000,
  },
  axle: {
    name: 'Shape an axle',
    inputs: { wood: 2 },
    output: { item: 'axle', quantity: 1 },
    craftMs: 6000,
    requiresStructure: 'workshop',
    requiresToolOneOf: ['stone_axe', 'bronze_axe', 'flint_knife'],
  },
  wheel: {
    name: 'Build a wheel',
    inputs: { plank: 3 },
    output: { item: 'wheel', quantity: 1 },
    craftMs: 8000,
    requiresStructure: 'workshop',
    requiresToolOneOf: ['stone_axe', 'bronze_axe', 'flint_knife'],
  },
  cart: {
    name: 'Assemble a cart',
    inputs: { wheel: 2, axle: 1, plank: 4, rope: 2 },
    output: { item: 'cart', quantity: 1 },
    craftMs: 12000,
    requiresStructure: 'workshop',
  },
  clay_pot: {
    name: 'Fire a clay pot',
    inputs: { clay: 2, water: 1 },
    output: { item: 'clay_pot', quantity: 1 },
    craftMs: 6000,
    requiresStructure: 'kiln',
  },
  brick: {
    name: 'Fire bricks',
    inputs: { clay: 2, water: 1 },
    output: { item: 'brick', quantity: 2 },
    craftMs: 6000,
    requiresStructure: 'kiln',
  },
  bake_bread: {
    name: 'Bake bread',
    inputs: { grain: 3, water: 1 },
    output: { item: 'bread', quantity: 2 },
    craftMs: 6000,
    requiresStructure: 'kiln',
  },
  charcoal: {
    name: 'Make charcoal',
    inputs: { wood: 3 },
    output: { item: 'charcoal', quantity: 2 },
    craftMs: 8000,
    requiresStructure: 'kiln',
  },
  clay_tablet: {
    name: 'Inscribe a clay tablet',
    inputs: { clay: 1, water: 1 },
    output: { item: 'clay_tablet', quantity: 1 },
    craftMs: 5000,
    requiresStructure: 'kiln',
  },
  smelt_copper: {
    name: 'Smelt copper',
    inputs: { copper_ore: 2, charcoal: 1 },
    output: { item: 'copper_ingot', quantity: 1 },
    craftMs: 10000,
    requiresStructure: 'furnace',
  },
  alloy_bronze: {
    name: 'Alloy bronze',
    inputs: { copper_ingot: 2, tin_ore: 1, charcoal: 1 },
    output: { item: 'bronze_ingot', quantity: 2 },
    craftMs: 12000,
    requiresStructure: 'furnace',
  },
  bronze_axe: {
    name: 'Cast a bronze axe',
    inputs: { bronze_ingot: 2, wood: 1 },
    output: { item: 'bronze_axe', quantity: 1 },
    craftMs: 8000,
    requiresStructure: 'workshop',
  },
  bronze_pickaxe: {
    name: 'Cast a bronze pickaxe',
    inputs: { bronze_ingot: 2, wood: 1 },
    output: { item: 'bronze_pickaxe', quantity: 1 },
    craftMs: 8000,
    requiresStructure: 'workshop',
  },
};

// ---------------------------------------------------------------------------
// Technologies
// ---------------------------------------------------------------------------

export const MODIFIER_STATS = [
  'researchSpeed',
  'gatherSpeed',
  'moveSpeed',
  'carryCapacity',
  'teachSpeed',
  'energyDecay',
] as const;
export type ModifierStat = (typeof MODIFIER_STATS)[number];

export type TechUnlock =
  | { kind: 'recipe'; recipe: RecipeId }
  | { kind: 'structure'; structure: StructureTypeId }
  | { kind: 'gather'; resource: ResourceTypeId }
  | { kind: 'modifier'; stat: ModifierStat; multiplier: number };

export type TechDef = {
  name: string;
  era: EraId;
  description: string;
  /**
   * The problem this technology solves, phrased as the causal insight a smart agent would
   * reason toward. Fed into prompts so agents research with a purpose.
   */
  insight: string;
  prerequisites: TechId[];
  /** Consumed from the researcher's inventory to build the prototype at breakthrough. */
  requiredResources: ItemCounts;
  /** Research points needed before the breakthrough. */
  requiredCognitiveProgress: number;
  unlocks: TechUnlock[];
};

export const TECHS: Record<TechId, TechDef> = {
  // --- Primitive / Foraging --------------------------------------------------
  observation: {
    name: 'Empirical Observation',
    era: 'foraging',
    description: 'Deliberately watching cause and effect and remembering what happened.',
    insight: 'Guesses waste effort; noticing what reliably follows what makes every later idea faster.',
    prerequisites: [],
    requiredResources: {},
    requiredCognitiveProgress: 20,
    unlocks: [{ kind: 'modifier', stat: 'researchSpeed', multiplier: 1.1 }],
  },
  foraging: {
    name: 'Systematic Foraging',
    era: 'foraging',
    description: 'Knowing which plants are edible, where they grow, and when to pick them.',
    insight: 'Hunger is the first bottleneck; learning which seeds and berries are safe secures food.',
    prerequisites: [],
    requiredResources: { berries: 2 },
    requiredCognitiveProgress: 25,
    unlocks: [
      { kind: 'gather', resource: 'wild_grain' },
      { kind: 'modifier', stat: 'gatherSpeed', multiplier: 1.15 },
      { kind: 'structure', structure: 'sleeping_mat' },
    ],
  },
  oral_tradition: {
    name: 'Oral Tradition',
    era: 'foraging',
    description: 'Structured storytelling that passes knowledge accurately between people.',
    insight: 'Knowledge dies with whoever holds it unless it can be taught quickly and faithfully.',
    prerequisites: ['observation'],
    requiredResources: {},
    requiredCognitiveProgress: 35,
    unlocks: [{ kind: 'modifier', stat: 'teachSpeed', multiplier: 1.5 }],
  },

  // --- Fire & Cooking ----------------------------------------------------------
  fire: {
    name: 'Fire Making',
    era: 'fire',
    description: 'Striking flint to throw sparks into dry tinder and feeding the flame with wood.',
    insight: 'Flint struck hard throws sparks; sparks in dry tinder smoulder; wood sustains it.',
    prerequisites: ['observation', 'foraging'],
    requiredResources: { flint: 2, wood: 3 },
    requiredCognitiveProgress: 60,
    unlocks: [{ kind: 'structure', structure: 'campfire' }],
  },
  cooking: {
    name: 'Cooking',
    era: 'fire',
    description: 'Heating food so it is safer, softer, and far more nourishing.',
    insight: 'Raw food barely sustains us; heat breaks food down so the same meal gives far more energy.',
    prerequisites: ['fire', 'foraging'],
    requiredResources: { berries: 3 },
    requiredCognitiveProgress: 50,
    unlocks: [
      { kind: 'recipe', recipe: 'roast_berries' },
      { kind: 'recipe', recipe: 'roast_grain' },
      { kind: 'modifier', stat: 'energyDecay', multiplier: 0.9 },
      { kind: 'structure', structure: 'drying_rack' },
    ],
  },

  // --- Stone & Wood Tools ------------------------------------------------------
  stone_knapping: {
    name: 'Stone Knapping',
    era: 'tools',
    description: 'Striking flint at the right angle to flake off a sharp, controllable edge.',
    insight: 'Flint fractures in predictable curves; a struck edge cuts what hands cannot tear.',
    prerequisites: ['observation'],
    requiredResources: { flint: 2, stone: 1 },
    requiredCognitiveProgress: 50,
    unlocks: [{ kind: 'recipe', recipe: 'flint_knife' }],
  },
  cordage: {
    name: 'Cordage',
    era: 'tools',
    description: 'Twisting plant fibers so that each strand locks the others into strong rope.',
    insight: 'Single fibers snap, but twisted together the friction between them bears real loads.',
    prerequisites: ['foraging', 'stone_knapping'],
    requiredResources: { fiber: 3 },
    requiredCognitiveProgress: 50,
    unlocks: [{ kind: 'recipe', recipe: 'rope' }],
  },
  hafting: {
    name: 'Hafting',
    era: 'tools',
    description: 'Binding a stone head to a wooden handle for leverage.',
    insight: 'A handle lengthens the arm; the same swing delivers far more force at the stone head.',
    prerequisites: ['stone_knapping', 'cordage'],
    requiredResources: { stone: 2, wood: 2, rope: 1 },
    requiredCognitiveProgress: 80,
    unlocks: [
      { kind: 'recipe', recipe: 'stone_axe' },
      { kind: 'recipe', recipe: 'stone_pickaxe' },
    ],
  },
  woodworking: {
    name: 'Woodworking',
    era: 'tools',
    description: 'Splitting, shaping, and joining wood into flat, precise parts.',
    insight: 'Wood splits cleanly along the grain; with an axe, logs become planks we can build with.',
    prerequisites: ['hafting'],
    requiredResources: { wood: 4 },
    requiredCognitiveProgress: 90,
    unlocks: [
      { kind: 'structure', structure: 'workshop' },
      { kind: 'structure', structure: 'storage_chest' },
      { kind: 'recipe', recipe: 'plank' },
    ],
  },
  symbolic_marking: {
    name: 'Symbolic Marking',
    era: 'tools',
    description: 'Carving lasting symbols in stone that stand for ideas.',
    insight: 'Teaching one person at a time is slow; a carved record teaches everyone who passes.',
    prerequisites: ['oral_tradition', 'stone_knapping'],
    requiredResources: { stone: 3 },
    requiredCognitiveProgress: 70,
    unlocks: [
      { kind: 'structure', structure: 'monument' },
      { kind: 'structure', structure: 'message_stone' },
    ],
  },

  // --- The Wheel & Transport ---------------------------------------------------
  rollers: {
    name: 'Rollers & Levers',
    era: 'transport',
    description: 'Moving heavy loads by rolling them over logs and prying with long poles.',
    insight: 'Dragging fights friction along the whole surface; a rolling log touches the ground at one line.',
    prerequisites: ['woodworking', 'observation'],
    requiredResources: { wood: 3, stone: 2 },
    requiredCognitiveProgress: 110,
    unlocks: [{ kind: 'modifier', stat: 'carryCapacity', multiplier: 1.2 }],
  },
  axle_concept: {
    name: 'The Axle',
    era: 'transport',
    description: 'A fixed rod that a rolling part can turn around, so the roller never has to be moved.',
    insight: 'Rollers must be carried back to the front; fix the roller to the load on a rod and it rolls forever.',
    prerequisites: ['rollers'],
    requiredResources: { plank: 2 },
    requiredCognitiveProgress: 120,
    unlocks: [{ kind: 'recipe', recipe: 'axle' }],
  },
  wheel: {
    name: 'The Wheel',
    era: 'transport',
    description: 'A disc built from planks, light enough to carry and strong enough to bear a load.',
    insight: 'A solid log is heavy; a round disc of planks gives the same rolling edge at a fraction of the weight.',
    prerequisites: ['woodworking', 'axle_concept'],
    requiredResources: { plank: 3 },
    requiredCognitiveProgress: 150,
    unlocks: [{ kind: 'recipe', recipe: 'wheel' }],
  },
  cart: {
    name: 'The Cart',
    era: 'transport',
    description: 'Two wheels on an axle under a plank bed: haul several loads at once, faster.',
    insight: 'Hauling timber and stone by hand limits every build; a wheeled bed triples what one person moves.',
    prerequisites: ['wheel', 'cordage'],
    requiredResources: { wheel: 1, axle: 1, rope: 1 },
    requiredCognitiveProgress: 160,
    unlocks: [
      { kind: 'recipe', recipe: 'cart' },
      { kind: 'modifier', stat: 'moveSpeed', multiplier: 1.1 },
    ],
  },

  // --- Agriculture & Construction ----------------------------------------------
  seed_selection: {
    name: 'Seed Selection',
    era: 'agriculture',
    description: 'Saving seed from the best plants so each generation grows better.',
    insight: 'Plants resemble their parents; keeping seed from the fullest heads shapes future harvests.',
    prerequisites: ['foraging', 'observation'],
    requiredResources: { grain: 4 },
    requiredCognitiveProgress: 90,
    unlocks: [{ kind: 'modifier', stat: 'gatherSpeed', multiplier: 1.1 }],
  },
  agriculture: {
    name: 'Agriculture',
    era: 'agriculture',
    description: 'Tilling, sowing, and watering fields to grow food where we choose.',
    insight: 'Wild plants are scattered and run out; planting seeds in watered, tilled soil makes food dependable.',
    prerequisites: ['seed_selection', 'hafting'],
    requiredResources: { grain: 5, water: 2 },
    requiredCognitiveProgress: 180,
    unlocks: [
      { kind: 'structure', structure: 'farm_plot' },
      { kind: 'recipe', recipe: 'hoe' },
    ],
  },
  pottery: {
    name: 'Pottery',
    era: 'agriculture',
    description: 'Shaping wet clay and firing it hard enough to hold water.',
    insight: 'Clay near a fire hardens permanently; enclose the heat and we can make lasting containers.',
    prerequisites: ['fire', 'observation'],
    requiredResources: { clay: 3, water: 1 },
    requiredCognitiveProgress: 140,
    unlocks: [
      { kind: 'structure', structure: 'kiln' },
      { kind: 'recipe', recipe: 'clay_pot' },
    ],
  },
  masonry: {
    name: 'Masonry',
    era: 'agriculture',
    description: 'Fired bricks laid in courses to make strong, permanent walls.',
    insight: 'Uniform fired blocks stack and bond far better than irregular stones.',
    prerequisites: ['pottery', 'hafting'],
    requiredResources: { clay: 3 },
    requiredCognitiveProgress: 160,
    unlocks: [{ kind: 'recipe', recipe: 'brick' }],
  },
  food_storage: {
    name: 'Food Storage',
    era: 'agriculture',
    description: 'Sealed, raised storage that keeps harvested food safe for lean times.',
    insight: 'Farms make surpluses, but surpluses rot or get eaten by pests unless sealed away.',
    prerequisites: ['pottery', 'agriculture'],
    requiredResources: { clay_pot: 2 },
    requiredCognitiveProgress: 150,
    unlocks: [{ kind: 'structure', structure: 'granary' }],
  },
  baking: {
    name: 'Baking',
    era: 'agriculture',
    description: 'Grinding grain with water into dough and baking it in an enclosed oven.',
    insight: 'Parched grain is tough; ground, wetted and baked, it becomes dense, lasting food.',
    prerequisites: ['agriculture', 'cooking', 'pottery'],
    requiredResources: { grain: 3 },
    requiredCognitiveProgress: 140,
    unlocks: [{ kind: 'recipe', recipe: 'bake_bread' }],
  },
  writing: {
    name: 'Writing',
    era: 'agriculture',
    description: 'Pressing symbols into clay tablets that record speech exactly.',
    insight: 'Carved monuments hold little; small fired tablets can record everything we know.',
    prerequisites: ['symbolic_marking', 'pottery'],
    requiredResources: { clay: 2 },
    requiredCognitiveProgress: 200,
    unlocks: [
      { kind: 'recipe', recipe: 'clay_tablet' },
      { kind: 'modifier', stat: 'teachSpeed', multiplier: 1.5 },
    ],
  },
  markets: {
    name: 'Markets',
    era: 'agriculture',
    description: 'A fixed place and time where anyone can leave goods for sale at a price in shells.',
    insight: 'Trading only with whoever you happen to meet is slow; a shared market lets surplus find whoever needs it.',
    prerequisites: ['oral_tradition', 'pottery'],
    requiredResources: { shells: 5 },
    requiredCognitiveProgress: 120,
    unlocks: [{ kind: 'structure', structure: 'market' }],
  },

  // --- Metallurgy & Advanced Science -------------------------------------------
  mining: {
    name: 'Mining',
    era: 'metallurgy',
    description: 'Breaking into rock veins with picks and shoring the cut.',
    insight: 'The colored veins in rock are a different material; a pick can break them out.',
    prerequisites: ['hafting', 'masonry'],
    requiredResources: { stone_pickaxe: 1 },
    requiredCognitiveProgress: 200,
    unlocks: [
      { kind: 'gather', resource: 'copper_vein' },
      { kind: 'gather', resource: 'tin_vein' },
    ],
  },
  charcoal_making: {
    name: 'Charcoal Making',
    era: 'metallurgy',
    description: 'Burning wood with little air so it becomes a fuel that burns much hotter.',
    insight: 'Open fires are not hot enough; starve wood of air and it becomes a far hotter fuel.',
    prerequisites: ['fire', 'pottery'],
    requiredResources: { wood: 4 },
    requiredCognitiveProgress: 150,
    unlocks: [{ kind: 'recipe', recipe: 'charcoal' }],
  },
  smelting: {
    name: 'Smelting',
    era: 'metallurgy',
    description: 'Heating ore with charcoal in a furnace until metal runs free.',
    insight: 'Ore near very hot charcoal gives up shiny beads; a hotter, enclosed fire yields metal.',
    prerequisites: ['mining', 'charcoal_making', 'masonry'],
    requiredResources: { copper_ore: 3, charcoal: 2 },
    requiredCognitiveProgress: 280,
    unlocks: [
      { kind: 'structure', structure: 'furnace' },
      { kind: 'recipe', recipe: 'smelt_copper' },
    ],
  },
  alloying: {
    name: 'Bronze Alloying',
    era: 'metallurgy',
    description: 'Melting copper together with tin to make bronze, much harder than either.',
    insight: 'Copper is soft; mixed with a little tin the metal is far harder and holds an edge.',
    prerequisites: ['smelting', 'observation'],
    requiredResources: { copper_ingot: 2, tin_ore: 1 },
    requiredCognitiveProgress: 320,
    unlocks: [{ kind: 'recipe', recipe: 'alloy_bronze' }],
  },
  bronze_tools: {
    name: 'Bronze Tools',
    era: 'metallurgy',
    description: 'Casting axe and pick heads in bronze.',
    insight: 'Stone heads chip and shatter; cast bronze heads are sharper and last.',
    prerequisites: ['alloying', 'woodworking'],
    requiredResources: { bronze_ingot: 2 },
    requiredCognitiveProgress: 300,
    unlocks: [
      { kind: 'recipe', recipe: 'bronze_axe' },
      { kind: 'recipe', recipe: 'bronze_pickaxe' },
      { kind: 'modifier', stat: 'gatherSpeed', multiplier: 1.2 },
    ],
  },
  mathematics: {
    name: 'Mathematics',
    era: 'metallurgy',
    description: 'Counting, measuring, and calculating with written numbers.',
    insight: 'Builds and harvests fail when we misjudge quantities; written numbers let us calculate first.',
    prerequisites: ['writing', 'masonry'],
    requiredResources: { clay_tablet: 3 },
    requiredCognitiveProgress: 300,
    unlocks: [{ kind: 'modifier', stat: 'researchSpeed', multiplier: 1.25 }],
  },
  archives: {
    name: 'Archives',
    era: 'metallurgy',
    description: 'Organized, permanent collections of written knowledge.',
    insight: 'Scattered tablets get lost; one organized building makes every discovery available to all.',
    prerequisites: ['writing', 'masonry'],
    requiredResources: { clay_tablet: 4, brick: 4 },
    requiredCognitiveProgress: 260,
    unlocks: [{ kind: 'structure', structure: 'library' }],
  },
  astronomy: {
    name: 'Astronomy',
    era: 'metallurgy',
    description: 'Measuring the regular motion of the sky to track time and seasons.',
    insight: 'The sky repeats exactly; measuring it gives a calendar for planting and planning.',
    prerequisites: ['mathematics', 'writing'],
    requiredResources: { clay_tablet: 2 },
    requiredCognitiveProgress: 350,
    unlocks: [{ kind: 'structure', structure: 'observatory' }],
  },
  scientific_method: {
    name: 'Scientific Method',
    era: 'metallurgy',
    description: 'Forming hypotheses, testing them by controlled experiment, and recording results.',
    insight: 'Every discovery so far came from observing, guessing, and testing; doing it deliberately speeds everything.',
    prerequisites: ['astronomy', 'alloying', 'observation'],
    requiredResources: { clay_tablet: 3, bronze_ingot: 1 },
    requiredCognitiveProgress: 450,
    unlocks: [{ kind: 'modifier', stat: 'researchSpeed', multiplier: 1.5 }],
  },
};

// ---------------------------------------------------------------------------
// Derived lookups
// ---------------------------------------------------------------------------

function buildUnlockIndex<K extends string>(
  pick: (u: TechUnlock) => K | undefined,
): ReadonlyMap<K, TechId> {
  const index = new Map<K, TechId>();
  for (const techId of TECH_IDS) {
    for (const unlock of TECHS[techId].unlocks) {
      const key = pick(unlock);
      if (key !== undefined && !index.has(key)) {
        index.set(key, techId);
      }
    }
  }
  return index;
}

/** The tech that unlocks each recipe. Recipes absent here are known from the start. */
export const RECIPE_TECH = buildUnlockIndex((u) => (u.kind === 'recipe' ? u.recipe : undefined));
/** The tech that unlocks each structure type. */
export const STRUCTURE_TECH = buildUnlockIndex((u) =>
  u.kind === 'structure' ? u.structure : undefined,
);
/** The tech that unlocks gathering at each resource type. Absent = gatherable from the start. */
export const GATHER_TECH = buildUnlockIndex((u) =>
  u.kind === 'gather' ? u.resource : undefined,
);

/** Techs whose prerequisites are all known but which aren't known themselves. */
export function adjacentTechs(known: ReadonlySet<string>): TechId[] {
  return TECH_IDS.filter(
    (id) => !known.has(id) && TECHS[id].prerequisites.every((p) => known.has(p)),
  );
}

export function missingPrerequisites(techId: TechId, known: ReadonlySet<string>): TechId[] {
  return TECHS[techId].prerequisites.filter((p) => !known.has(p));
}

/** The town's era is the latest era of any technology anyone has discovered. */
export function townEra(discovered: Iterable<string>): EraId {
  let best = 0;
  for (const id of discovered) {
    if (isTechId(id)) {
      best = Math.max(best, eraIndex(TECHS[id].era));
    }
  }
  return ERA_IDS[best];
}

/** Every tech in `era` or earlier, in a prerequisite-respecting order. */
export function techsThroughEra(era: EraId): TechId[] {
  const limit = eraIndex(era);
  return topologicalTechOrder().filter((id) => eraIndex(TECHS[id].era) <= limit);
}

/** Product of every multiplier for `stat` among the known techs. */
export function techMultiplier(known: Iterable<string>, stat: ModifierStat): number {
  let m = 1;
  for (const id of known) {
    if (!isTechId(id)) continue;
    for (const unlock of TECHS[id].unlocks) {
      if (unlock.kind === 'modifier' && unlock.stat === stat) {
        m *= unlock.multiplier;
      }
    }
  }
  return m;
}

export function canGatherResource(resource: ResourceTypeId, known: ReadonlySet<string>): boolean {
  const tech = GATHER_TECH.get(resource);
  return tech === undefined || known.has(tech);
}

export function canUseRecipe(recipe: RecipeId, known: ReadonlySet<string>): boolean {
  const tech = RECIPE_TECH.get(recipe);
  return tech === undefined || known.has(tech);
}

export function canBuildStructure(structure: StructureTypeId, known: ReadonlySet<string>): boolean {
  const tech = STRUCTURE_TECH.get(structure);
  return tech === undefined || known.has(tech);
}

/** Total carry weight of an inventory. Unknown item IDs count as weight 0. */
export function inventoryWeight(inventory: Record<string, number>): number {
  let total = 0;
  for (const [item, qty] of Object.entries(inventory)) {
    if (isItemId(item)) {
      total += ITEMS[item].weight * qty;
    }
  }
  return total;
}

/** Best equipment multiplier among carried items for a stat (1 if none). */
export function equipmentMultiplier(
  inventory: Record<string, number>,
  stat: 'carryMultiplier' | 'speedMultiplier',
): number {
  let best = 1;
  for (const [item, qty] of Object.entries(inventory)) {
    if (qty > 0 && isItemId(item)) {
      best = Math.max(best, ITEMS[item].equipment?.[stat] ?? 1);
    }
  }
  return best;
}

/** Best tool multiplier among carried items for gathering at `resource` (0 if none). */
export function bestToolMultiplier(
  inventory: Record<string, number>,
  resource: ResourceTypeId,
): number {
  let best = 0;
  for (const [item, qty] of Object.entries(inventory)) {
    if (qty > 0 && isItemId(item)) {
      best = Math.max(best, ITEMS[item].tool?.[resource] ?? 0);
    }
  }
  return best;
}

/** Items in `required` that `inventory` lacks, with the shortfall. */
export function missingItems(
  inventory: Record<string, number>,
  required: ItemCounts,
): Array<{ item: ItemId; missing: number }> {
  const out = [];
  for (const [item, qty] of Object.entries(required) as Array<[ItemId, number]>) {
    const have = inventory[item] ?? 0;
    if (have < qty) {
      out.push({ item, missing: qty - have });
    }
  }
  return out;
}

let cachedOrder: TechId[] | undefined;
/** Techs sorted so every tech comes after its prerequisites. Throws on a cycle. */
export function topologicalTechOrder(): TechId[] {
  if (cachedOrder) return cachedOrder;
  const order: TechId[] = [];
  const state = new Map<TechId, 'visiting' | 'done'>();
  const visit = (id: TechId, path: TechId[]) => {
    const s = state.get(id);
    if (s === 'done') return;
    if (s === 'visiting') {
      throw new Error(`Tech tree cycle: ${[...path, id].join(' -> ')}`);
    }
    state.set(id, 'visiting');
    for (const p of TECHS[id].prerequisites) {
      visit(p, [...path, id]);
    }
    state.set(id, 'done');
    order.push(id);
  };
  for (const id of TECH_IDS) {
    visit(id, []);
  }
  cachedOrder = order;
  return order;
}

/**
 * Checks the invariants the type system can't: acyclicity, era monotonicity, unique
 * unlocks, every recipe/structure/gated resource reachable, and positive costs.
 * Returns a list of human-readable problems (empty if valid).
 */
export function validateTechTree(): string[] {
  const errors: string[] = [];
  try {
    cachedOrder = undefined;
    topologicalTechOrder();
  } catch (e: any) {
    errors.push(e.message);
    return errors;
  }
  const seenUnlocks = new Map<string, TechId>();
  for (const id of TECH_IDS) {
    const tech = TECHS[id];
    if (tech.requiredCognitiveProgress <= 0) {
      errors.push(`${id}: requiredCognitiveProgress must be positive`);
    }
    if (new Set(tech.prerequisites).size !== tech.prerequisites.length) {
      errors.push(`${id}: duplicate prerequisites`);
    }
    for (const p of tech.prerequisites) {
      if (eraIndex(TECHS[p].era) > eraIndex(tech.era)) {
        errors.push(`${id} (${tech.era}) requires ${p} from a later era (${TECHS[p].era})`);
      }
    }
    for (const [item, qty] of Object.entries(tech.requiredResources)) {
      if (!(qty! > 0)) errors.push(`${id}: non-positive resource count for ${item}`);
    }
    for (const u of tech.unlocks) {
      if (u.kind === 'modifier') {
        if (!(u.multiplier > 0)) errors.push(`${id}: modifier ${u.stat} must be positive`);
        continue;
      }
      const key =
        u.kind === 'recipe'
          ? `recipe:${u.recipe}`
          : u.kind === 'structure'
          ? `structure:${u.structure}`
          : `gather:${u.resource}`;
      const prev = seenUnlocks.get(key);
      if (prev) errors.push(`${key} is unlocked by both ${prev} and ${id}`);
      seenUnlocks.set(key, id);
    }
  }
  for (const s of STRUCTURE_TYPE_IDS) {
    if (!STRUCTURE_TECH.has(s)) errors.push(`structure ${s} is never unlocked by any tech`);
  }
  for (const r of RESOURCE_TYPE_IDS) {
    if (RESOURCE_TYPES[r].requiresTool) {
      const hasTool = ITEM_IDS.some((i) => (ITEMS[i].tool?.[r] ?? 0) > 0);
      if (!hasTool) errors.push(`resource ${r} requires a tool but no item is a tool for it`);
    }
  }
  for (const recipeId of RECIPE_IDS) {
    const recipe = RECIPES[recipeId];
    if (recipe.output.quantity <= 0) errors.push(`recipe ${recipeId}: non-positive output`);
    const recipeTech = RECIPE_TECH.get(recipeId);
    const structureTech = recipe.requiresStructure && STRUCTURE_TECH.get(recipe.requiresStructure);
    // A recipe's required structure must be buildable no later than the recipe is known.
    if (recipeTech && structureTech && !techDependsOn(recipeTech, structureTech)) {
      errors.push(
        `recipe ${recipeId} (via ${recipeTech}) needs ${recipe.requiresStructure}, ` +
          `whose tech ${structureTech} is not a prerequisite`,
      );
    }
  }
  errors.push(...validateObtainability());
  return errors;
}

/** Every tech `tech` transitively requires, plus `tech` itself if `inclusive`. */
export function techAncestors(tech: TechId, inclusive: boolean): Set<TechId> {
  const out = new Set<TechId>();
  const visit = (id: TechId) => {
    for (const p of TECHS[id].prerequisites) {
      if (!out.has(p)) {
        out.add(p);
        visit(p);
      }
    }
  };
  visit(tech);
  if (inclusive) out.add(tech);
  return out;
}

/**
 * Can `item` be produced by agents who know exactly `known`? Raw items come from a
 * gatherable resource (with a usable tool if one is needed); crafted items need a usable
 * recipe whose structure, tools and inputs are all obtainable too.
 */
export function itemObtainable(
  item: ItemId,
  known: ReadonlySet<string>,
  visiting: Set<ItemId> = new Set(),
): boolean {
  if (visiting.has(item)) return false;
  visiting.add(item);
  try {
    for (const r of RESOURCE_TYPE_IDS) {
      const def = RESOURCE_TYPES[r];
      if (def.yields !== item || !canGatherResource(r, known)) continue;
      if (!def.requiresTool) return true;
      const tool = ITEM_IDS.some(
        (t) => (ITEMS[t].tool?.[r] ?? 0) > 0 && itemObtainable(t, known, visiting),
      );
      if (tool) return true;
    }
    for (const recipeId of RECIPE_IDS) {
      const recipe = RECIPES[recipeId];
      if (recipe.output.item !== item || !canUseRecipe(recipeId, known)) continue;
      if (recipe.requiresStructure && !structureObtainable(recipe.requiresStructure, known, visiting)) {
        continue;
      }
      if (
        recipe.requiresToolOneOf &&
        !recipe.requiresToolOneOf.some((t) => itemObtainable(t, known, visiting))
      ) {
        continue;
      }
      if (allObtainable(recipe.inputs, known, visiting)) return true;
    }
    return false;
  } finally {
    visiting.delete(item);
  }
}

function structureObtainable(
  structure: StructureTypeId,
  known: ReadonlySet<string>,
  visiting: Set<ItemId>,
): boolean {
  return canBuildStructure(structure, known) && allObtainable(STRUCTURES[structure].cost, known, visiting);
}

function allObtainable(items: ItemCounts, known: ReadonlySet<string>, visiting: Set<ItemId>) {
  return (Object.keys(items) as ItemId[]).every((i) => itemObtainable(i, known, visiting));
}

/** Every cost in the tree must be payable with the knowledge available at that point. */
function validateObtainability(): string[] {
  const errors: string[] = [];
  for (const id of TECH_IDS) {
    // The prototype is built before the breakthrough, so only prerequisites are known.
    const before = techAncestors(id, false);
    for (const item of Object.keys(TECHS[id].requiredResources) as ItemId[]) {
      if (!itemObtainable(item, before)) {
        errors.push(`tech ${id} needs ${item}, which isn't obtainable from its prerequisites`);
      }
    }
  }
  for (const s of STRUCTURE_TYPE_IDS) {
    const tech = STRUCTURE_TECH.get(s);
    const known = tech ? techAncestors(tech, true) : new Set<TechId>();
    for (const item of Object.keys(STRUCTURES[s].cost) as ItemId[]) {
      if (!itemObtainable(item, known)) {
        errors.push(`structure ${s} costs ${item}, which isn't obtainable once it's unlocked`);
      }
    }
  }
  for (const r of RECIPE_IDS) {
    const tech = RECIPE_TECH.get(r);
    const known = tech ? techAncestors(tech, true) : new Set<TechId>();
    if (!itemObtainable(RECIPES[r].output.item, known)) {
      errors.push(`recipe ${r} can't actually be made once it's unlocked`);
    }
  }
  return errors;
}

/** True if `tech` is `ancestor` or transitively requires it. */
export function techDependsOn(tech: TechId, ancestor: TechId): boolean {
  if (tech === ancestor) return true;
  return TECHS[tech].prerequisites.some((p) => techDependsOn(p, ancestor));
}

// ---------------------------------------------------------------------------
// Prices
// ---------------------------------------------------------------------------

let cachedValues: Map<ItemId, number> | undefined;

/**
 * A fair price for each item in shells, for trading. Raw materials cost roughly their
 * gathering time; crafted goods cost their inputs plus half again for the labour and know-
 * how. Shells are the unit, so a shell is worth exactly 1.
 */
export function itemValue(item: ItemId): number {
  if (!cachedValues) {
    const values = new Map<ItemId, number>([['shells', 1]]);
    for (const r of RESOURCE_TYPE_IDS) {
      const def = RESOURCE_TYPES[r];
      if (!values.has(def.yields)) values.set(def.yields, Math.max(1, Math.round(def.gatherMs / 2000)));
    }
    // Recipes can depend on other crafted goods; iterate until every price settles.
    for (let pass = 0; pass < RECIPE_IDS.length; pass++) {
      for (const id of RECIPE_IDS) {
        const recipe = RECIPES[id];
        const inputs = Object.entries(recipe.inputs) as Array<[ItemId, number]>;
        if (!inputs.every(([i]) => values.has(i))) continue;
        const cost = inputs.reduce((sum, [i, q]) => sum + values.get(i)! * q, 0);
        const price = Math.max(1, Math.round((cost * 1.5) / recipe.output.quantity));
        const prev = values.get(recipe.output.item);
        if (prev === undefined || price < prev) values.set(recipe.output.item, price);
      }
    }
    cachedValues = values;
  }
  return cachedValues.get(item) ?? 1;
}

/** Total value of an inventory in shells, excluding the shells themselves. */
export function goodsValue(inventory: Record<string, number>): number {
  let total = 0;
  for (const [item, qty] of Object.entries(inventory)) {
    if (item !== 'shells' && isItemId(item) && qty > 0) total += itemValue(item) * qty;
  }
  return total;
}

/** Wild plants whose regrowth follows the seasons (data/calendar.ts SEASON_GROWTH). */
export const SEASONAL_RESOURCES: ReadonlySet<ResourceTypeId> = new Set<ResourceTypeId>([
  'berry_bush',
  'wild_grain',
  'reed_bed',
]);
