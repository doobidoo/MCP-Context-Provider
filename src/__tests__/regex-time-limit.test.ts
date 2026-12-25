import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextMatcher } from '../engine/context-matcher.js';
import { InstinctMatcher } from '../engine/instinct-matcher.js';
import type { Context } from '../types/context.js';
import type { Instinct } from '../types/instinct.js';

/**
 * Patterns come from files that a restore or an import can bring in. This one
 * needs seconds on 30 characters and doubles with each one more.
 */
const SLOW = '(a+)+$';
const TEXT = `${'a'.repeat(30)}!`;

const instinct = (id: string, pattern: string): Instinct => ({
  id,
  rule: 'A rule that is long enough to pass for a real one here',
  domain: 'test',
  tags: [],
  trigger_patterns: [pattern],
  confidence: 0.9,
  min_confidence: 0.5,
  usage_count: 0,
  approved_by: 'human',
  outcome_log: [],
});

const match = (instincts: Instinct[]): string[] =>
  new InstinctMatcher()
    .match(
      { version: '1.0', instincts: Object.fromEntries(instincts.map((i) => [i.id, i])) },
      { input: TEXT },
    )
    .map((m) => m.instinct.id);

function elapsed(work: () => void): number {
  const start = performance.now();
  work();
  return performance.now() - start;
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('a pattern that backtracks without end', () => {
  it('costs only its own instinct, and is named', () => {
    let ids: string[] = [];
    const ms = elapsed(() => {
      ids = match([instinct('slow', SLOW), instinct('good', 'aaa')]);
    });
    expect(ids).toEqual(['good']);
    expect(ms).toBeLessThan(1000);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('"slow"'));
  }, 120_000);

  it.each(['pattern', 'except'])('stops an auto-correction with it as %s, naming the rule', (field) => {
    const contexts = new Map<string, Context>([
      [
        'git',
        {
          tool_category: 'git',
          description: 'x',
          auto_convert: true,
          metadata: { version: '1', applies_to_tools: ['git'] },
          auto_corrections: { bad_rule: { pattern: 'x', replacement: 'y', [field]: SLOW } },
        } as Context,
      ],
    ]);
    const ms = elapsed(() => {
      expect(() => new ContextMatcher().applyAutoCorrections(contexts, 'git', TEXT)).toThrow(/bad_rule/);
    });
    expect(ms).toBeLessThan(4000);
  }, 120_000);

  it('does not add up over many instincts', () => {
    const many = Array.from({ length: 30 }, (_, i) => instinct(`slow-${i}`, SLOW));
    expect(elapsed(() => match(many))).toBeLessThan(2500);
  }, 300_000);
});
