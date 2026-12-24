import { createContext, runInContext } from 'node:vm';

const sandbox = createContext({ work: undefined as unknown });

/**
 * Run synchronous work, and stop it after `ms`.
 *
 * For regexes that come from data. One bad pattern backtracks for hours, and
 * with a single thread that is the whole server. A timer cannot interrupt it;
 * the timeout of node:vm can. It is used for that only, not as a sandbox.
 */
export function withTimeLimit<T>(ms: number, work: () => T, onTimeout: () => T): T {
  sandbox['work'] = work;
  try {
    return runInContext('work()', sandbox, { timeout: ms }) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw e;
    return onTimeout();
  }
}
