import { describe, it, expect, beforeAll } from 'vitest';
import { join } from 'node:path';
import { packageRoot } from '../config/paths.js';
import { ContextLoader } from '../engine/context-loader.js';
import { ContextMatcher } from '../engine/context-matcher.js';
import type { Context } from '../types/context.js';

/** The rules in contexts/ are shipped behaviour, so they are run, not mocked. */

const matcher = new ContextMatcher();
let contexts: Map<string, Context>;

beforeAll(async () => {
  contexts = (await new ContextLoader(join(packageRoot, 'contexts')).loadAll()).contexts;
});

const correct = (tool: string, text: string): string =>
  matcher.applyAutoCorrections(contexts, tool, text).text;

describe('shipped contexts', () => {
  it('can each be looked up by the category list_available_contexts reports', () => {
    const missing = [...contexts.keys()].filter(
      (category) =>
        !matcher.match(contexts, { tool: category }).some((m) => m.context.tool_category === category),
    );
    expect(missing).toEqual([]);
  });
});

describe('shipped corrections', () => {
  it.each([
    'Please review the storage account named example before we deploy.',
    'tell application "Finder" to activate',
    'Run create_task even without a project and rename old_name to new_name.',
  ])('leave text alone that needs no correction: %j', (text) => {
    const changed = [...contexts.keys()].filter((category) => correct(category, text) !== text);
    expect(changed).toEqual([]);
  });
});

describe('dokuwiki corrections', () => {
  it('converts every heading of a page, not only a one-line text', () => {
    expect(correct('dokuwiki', '# Title\n\nText\n\n## Sub\n')).toBe(
      '====== Title ======\n\nText\n\n====== Sub ======\n',
    );
  });

  it('converts code blocks as a whole and leaves # comments inside them alone', () => {
    const page = '# A\n\n```bash\n# install\nnpm ci\n```\n\n# B\n\n```\n# plain\n```\n';
    expect(correct('dokuwiki', page)).toBe(
      '====== A ======\n\n<code bash>\n# install\nnpm ci\n</code>\n\n====== B ======\n\n<code>\n# plain\n</code>\n',
    );
  });

  it('leaves links and tag lines inside a code block alone', () => {
    const page = '```md\n[a](http://b)\nTags: x\n```\n[a](http://b)\n';
    expect(correct('dokuwiki', page)).toBe(
      '<code md>\n[a](http://b)\nTags: x\n</code>\n[[http://b|a]]\n',
    );
  });

  it('handles a very long page without slowing down quadratically', () => {
    const page = '# Heading\n'.repeat(40_000);
    const start = performance.now();
    expect(correct('dokuwiki', page).startsWith('====== Heading ======\n')).toBe(true);
    expect(performance.now() - start).toBeLessThan(1500); // took minutes with a lookahead per heading
  }, 120_000);

  it.each([
    ['Text\n**Tags:** a b', 'Text\n{{tag>a b}}'],
    ['Text\nTags: a b', 'Text\n{{tag>a b}}'],
    ['Text\nTag der Arbeit ist frei', 'Text\nTag der Arbeit ist frei'],
  ])('reads a tag line only when it has a colon: %j', (input, expected) => {
    expect(correct('dokuwiki', input)).toBe(expected);
  });
});

describe('git corrections', () => {
  it('prefixes the subject and leaves words and the body alone', () => {
    expect(correct('git', 'Fix login redirect loop\n\nAdd a guard for expired_tokens')).toBe(
      'fix: login redirect loop\n\nAdd a guard for expired_tokens',
    );
  });
});
