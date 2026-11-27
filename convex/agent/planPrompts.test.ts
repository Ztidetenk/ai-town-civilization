import {
  DAY_END_HOUR,
  MAX_BLOCKS,
  currentBlock,
  dayPlanPrompt,
  describePlan,
  parsePlan,
  reactionPrompt,
} from './planPrompts';

const context = {
  name: 'Ada',
  identity: 'Ada is curious.',
  aims: 'Work out Pottery.',
  date: 'Day 3 of Spring, Year 1, 07:00 (dawn)',
  hour: 7,
  hunger: 30,
  energy: 80,
  inventory: '2 flint',
  known: ['Fire Making'],
  frontier: [{ name: 'Pottery', insight: 'Clay hardens in fire.' }],
  bottlenecks: [],
  buildable: [],
  memories: ['I trust Bo.'],
};

describe('plan prompts', () => {
  test('the morning prompt plans from the current hour and treats known ideas as solved', () => {
    const [msg] = dayPlanPrompt(context);
    expect(msg.content).toContain('from 7:00 to 22:00');
    expect(msg.content).toContain('Fire Making. These are solved');
    expect(msg.content).toContain('- I trust Bo.');
  });

  test('the reaction prompt shows the plan and what happened, and allows keeping it', () => {
    const plan = { day: 3, summary: 'Pottery day', blocks: [{ from: 6, to: 12, activity: 'dig clay' }] };
    const [msg] = reactionPrompt({ ...context, hour: 10 }, plan, ['Bo died (old age).']);
    expect(msg.content).toContain('- 6:00-12:00 dig clay');
    expect(msg.content).toContain('- Bo died (old age).');
    expect(msg.content).toContain('{"keep": true}');
  });
});

describe('parsing plans', () => {
  test('blocks are ordered, clipped to the waking day and never overlap', () => {
    const reply = `Here you go: {"summary": "Make pots", "blocks": [
      {"from": 12, "to": 15, "activity": "shape clay pots"},
      {"from": 5, "to": 9, "activity": "gather clay at the clay pit"},
      {"from": 8, "to": 12, "activity": "gather wood"},
      {"from": 20, "to": 26, "activity": "tend the fire"},
      {"from": 15, "to": 15, "activity": "nothing"},
      {"from": 15, "to": 18, "activity": ""}
    ]}`;
    const parsed = parsePlan(reply, 7);
    expect(parsed).toEqual({
      keep: false,
      summary: 'Make pots',
      blocks: [
        { from: 7, to: 9, activity: 'gather clay at the clay pit' },
        { from: 9, to: 12, activity: 'gather wood' },
        { from: 12, to: 15, activity: 'shape clay pots' },
        { from: 20, to: DAY_END_HOUR, activity: 'tend the fire' },
      ],
    });
  });

  test('keep replies, junk, and too many blocks', () => {
    expect(parsePlan('{"keep": true}', 10)).toEqual({ keep: true });
    expect(parsePlan('no idea', 10)).toBeNull();
    expect(parsePlan('{"blocks": []}', 10)).toBeNull();
    const many = { blocks: Array.from({ length: 12 }, (_, i) => ({ from: 6 + i, to: 7 + i, activity: `step ${i}` })) };
    expect((parsePlan(JSON.stringify(many), 6) as any).blocks).toHaveLength(MAX_BLOCKS);
  });

  test('the current block is the one covering the hour, else the next one', () => {
    const blocks = [
      { from: 6, to: 9, activity: 'a' },
      { from: 12, to: 15, activity: 'b' },
    ];
    expect(currentBlock(blocks, 7)?.activity).toBe('a');
    expect(currentBlock(blocks, 10)?.activity).toBe('b');
    expect(currentBlock(blocks, 16)).toBeUndefined();
    expect(describePlan({ day: 2, summary: 'Busy', blocks })).toBe('My plan for day 2: Busy (6-9h a; 12-15h b)');
  });
});
