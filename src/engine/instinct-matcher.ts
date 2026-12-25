/**
 * Match user input against loaded instincts.
 */

import type {
  Instinct,
  InstinctFile,
  InstinctMatch,
  InstinctQuery,
} from '../types/instinct.js';
import { withTimeLimit } from './time-limit.js';

/** For the patterns of one instinct; they normally take microseconds. */
const INSTINCT_LIMIT_MS = 200;
/** For all instincts together, so that many slow ones do not add up. */
const MATCH_LIMIT_MS = 1000;

export class InstinctMatcher {
  /**
   * Find all instincts whose trigger_patterns match the query input.
   * Returns matches sorted by relevance (confidence * pattern specificity).
   */
  match(file: InstinctFile, query: InstinctQuery): InstinctMatch[] {
    const threshold = query.min_confidence ?? 0;
    const matches: InstinctMatch[] = [];
    const deadline = Date.now() + MATCH_LIMIT_MS;

    for (const instinct of Object.values(file.instincts)) {
      if (!this.isEligible(instinct, query, threshold)) continue;

      const left = deadline - Date.now();
      if (left <= 0) {
        console.error('[mcp-cp] matching stopped: trigger_patterns take too long, remaining instincts skipped');
        break;
      }
      const matchedPattern = withTimeLimit(
        Math.min(INSTINCT_LIMIT_MS, left),
        () => this.findMatchingPattern(instinct.trigger_patterns, query.input),
        () => {
          console.error(`[mcp-cp] instinct ${JSON.stringify(instinct.id)} skipped: its trigger_patterns take too long`);
          return undefined;
        },
      );
      if (!matchedPattern) continue;

      matches.push({
        instinct,
        matched_pattern: matchedPattern,
        relevance: instinct.confidence,
      });
    }

    return matches.sort((a, b) => b.relevance - a.relevance);
  }

  private isEligible(
    instinct: Instinct,
    query: InstinctQuery,
    threshold: number,
  ): boolean {
    // Must be active
    if (instinct.active === false) return false;

    // Must meet confidence threshold
    const effectiveMin = Math.max(instinct.min_confidence, threshold);
    if (instinct.confidence < effectiveMin) return false;

    // Domain filter
    if (query.domains?.length && !query.domains.includes(instinct.domain)) {
      return false;
    }

    // Tag filter
    if (
      query.tags?.length &&
      !query.tags.some((t) => instinct.tags.includes(t))
    ) {
      return false;
    }

    return true;
  }

  private findMatchingPattern(
    patterns: string[],
    input: string,
  ): string | undefined {
    for (const pattern of patterns) {
      try {
        const regex = new RegExp(pattern, 'i');
        if (regex.test(input)) return pattern;
      } catch {
        // Invalid regex — treat as literal substring match
        if (input.toLowerCase().includes(pattern.toLowerCase())) {
          return pattern;
        }
      }
    }
    return undefined;
  }
}
