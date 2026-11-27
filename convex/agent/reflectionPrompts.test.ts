import {
  INSIGHTS_PER_QUESTION,
  REFLECTION_QUESTIONS,
  importanceSinceReflection,
  insightsPrompt,
  parseInsights,
  parseQuestions,
  questionsPrompt,
} from './reflectionPrompts';

describe('reflection prompts', () => {
  test('statements are numbered from 1 and trimmed to one line', () => {
    const [msg] = questionsPrompt('Ada', ['Gathered 5 flint.', 'Bo taught me\nFire Making.']);
    expect(msg.content).toContain('1. Gathered 5 flint.');
    expect(msg.content).toContain('2. Bo taught me Fire Making.');
    expect(msg.content).toContain(`${REFLECTION_QUESTIONS} most salient high-level questions`);
    const [ins] = insightsPrompt('Ada', 'What does Ada value?', ['a', 'b']);
    expect(ins.content).toContain('Question: What does Ada value?');
  });

  test('questions parse from JSON, bare arrays, or plain numbered lines', () => {
    expect(parseQuestions('{"questions": ["What does Ada fear?", "Who does Ada trust?"]}')).toEqual([
      'What does Ada fear?',
      'Who does Ada trust?',
    ]);
    expect(parseQuestions('Sure! ```json\n["Why is food scarce?"]\n```')).toEqual(['Why is food scarce?']);
    expect(parseQuestions('1. Why did Bo leave?\n2) What is Ada building?\nThanks')).toEqual([
      'Why did Bo leave?',
      'What is Ada building?',
    ]);
    expect(parseQuestions('{"questions": ["a?", "b?", "Q one here?", "Q two here?", "Q three here?", "Q four?"]}'))
      .toHaveLength(REFLECTION_QUESTIONS);
  });

  test('insights keep only valid evidence numbers (as 0-based indexes) and clamp importance', () => {
    const reply = JSON.stringify({
      insights: [
        { insight: 'I trust Bo because he teaches freely.', because: [1, 3, 99, 'x'], importance: 14 },
        { insight: 'Food runs short in winter.', because: [], importance: 0 },
        { insight: 'short' },
        { insight: 'A third insight beyond the cap.', because: [2] },
      ],
    });
    const parsed = parseInsights(reply, 3);
    expect(parsed).toHaveLength(INSIGHTS_PER_QUESTION);
    expect(parsed[0]).toEqual({ insight: 'I trust Bo because he teaches freely.', because: [0, 2], importance: 10 });
    expect(parsed[1]).toMatchObject({ because: [], importance: 1 });
    expect(parseInsights('not json at all', 3)).toEqual([]);
  });

  test('importance since the last reflection ignores reflections and older memories', () => {
    const memories = [
      { _creationTime: 50, importance: 9, type: 'observation' },
      { _creationTime: 150, importance: 4, type: 'observation' },
      { _creationTime: 160, importance: 8, type: 'reflection' },
      { _creationTime: 170, importance: 6, type: 'conversation' },
    ];
    expect(importanceSinceReflection(memories, 100)).toBe(10);
    expect(importanceSinceReflection(memories, undefined)).toBe(19);
  });
});
