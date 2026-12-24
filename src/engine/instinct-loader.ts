/**
 * Load and validate instinct YAML files from disk.
 *
 * Resilient loader: accepts both the canonical `{version, instincts}` object
 * form and legacy top-level arrays produced by earlier versions of the
 * `/instill` skill (see issue #10). When a malformed but recoverable file is
 * encountered the loader auto-corrects in memory, tracks every change in a
 * `RepairAction[]` report, and — via `repair(filename)` — can persist the
 * canonical form back to disk with a `.bak` copy of the original.
 */

import { randomUUID } from 'node:crypto';
import { open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import { InstinctFileSchema } from '../schema/instinct.schema.js';
import type { Instinct, InstinctFile } from '../types/instinct.js';

// ---------------------------------------------------------------------------
// Repair reporting
// ---------------------------------------------------------------------------

export type RepairKind =
  | 'shape_array_to_object'
  | 'version_normalized'
  | 'id_synthesized'
  | 'id_collision_resolved'
  | 'entry_skipped';

export interface RepairAction {
  kind: RepairKind;
  detail: string;
}

export interface LoadResult {
  file: InstinctFile;
  repairs: RepairAction[];
}

// ---------------------------------------------------------------------------
// Loader
// ---------------------------------------------------------------------------

/** A lock older than this was left behind by a process that died. */
const LOCK_STALE_MS = 10_000;
/** Longer than LOCK_STALE_MS, so a dead lock is cleared before we give up. */
const LOCK_TIMEOUT_MS = 15_000;
const LOCK_RETRY_MS = 15;

export class InstinctLoader {
  constructor(private readonly basePath: string) {}

  /**
   * Load and validate an instinct YAML file.
   * Silently auto-corrects shape issues; throws on unrecoverable content
   * errors. Use `loadWithRepairs()` if you need the repair report.
   */
  async load(filename: string): Promise<InstinctFile> {
    const { file } = await this.loadWithRepairs(filename);
    return file;
  }

  /**
   * Load + validate + return the repair report describing every auto-fix
   * applied during shape normalization.
   */
  async loadWithRepairs(filename: string): Promise<LoadResult> {
    const filepath = `${this.basePath}/${filename}`;
    const raw = await readFile(filepath, 'utf-8');
    const parsed: unknown = parse(raw);
    const repairs: RepairAction[] = [];
    const normalized = this.normalizeShape(parsed, repairs);
    const file = InstinctFileSchema.parse(normalized);
    return { file, repairs };
  }

  /**
   * Load a file, apply repairs, and if any were needed, persist the canonical
   * form back to disk after making a `.bak` copy of the original. Returns the
   * list of repair actions performed (empty array if nothing needed fixing).
   */
  async repair(filename: string): Promise<RepairAction[]> {
    return this.withLock(filename, async () => {
      const { file, repairs } = await this.loadWithRepairs(filename);
      if (repairs.length === 0) return [];

      const filepath = `${this.basePath}/${filename}`;
      const raw = await readFile(filepath, 'utf-8');
      await writeFile(`${filepath}.bak`, raw, 'utf-8');
      await this.save(filename, file);
      return repairs;
    });
  }

  /**
   * Run a load-change-save cycle with nobody else in the middle of one.
   *
   * `save()` is atomic, the cycle around it is not: two writers that loaded
   * the same version each save their own change, and the first one is gone.
   * The lock is a file, so it covers parallel tool calls in one server as well
   * as the CLI and other sessions' servers working on the same store. Not
   * reentrant.
   */
  async withLock<T>(filename: string, work: () => Promise<T>): Promise<T> {
    const lockPath = `${this.basePath}/${filename}.lock`;
    const deadline = Date.now() + LOCK_TIMEOUT_MS;

    for (;;) {
      try {
        await (await open(lockPath, 'wx')).close();
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        // No store directory: nothing to protect, let `work` report it.
        if (code === 'ENOENT') return work();
        if (code !== 'EEXIST') throw err;
      }

      // ponytail: two waiters can both judge a dead lock stale and one may
      // remove the other's fresh one. Needs a crash plus a dead heat; use a
      // lock with an owner id if that ever shows up.
      const age = await stat(lockPath).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > LOCK_STALE_MS) {
        await unlink(lockPath).catch(() => undefined);
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${lockPath}; remove it if no other process is using the store`);
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }

    try {
      return await work();
    } finally {
      await unlink(lockPath).catch(() => undefined);
    }
  }

  /**
   * Save an instinct file to disk as YAML.
   *
   * Written to a temporary file and renamed into place, so an interrupted or
   * concurrent write can never leave a half-written store on disk for the next
   * load to choke on. Validation happens before anything touches the disk.
   */
  async save(filename: string, file: InstinctFile): Promise<void> {
    const filepath = `${this.basePath}/${filename}`;
    const validated = InstinctFileSchema.parse(file);
    const yamlStr = stringify(validated, { lineWidth: 100 });

    const tmpPath = `${filepath}.tmp-${randomUUID()}`;
    try {
      await writeFile(tmpPath, yamlStr, 'utf-8');
      await rename(tmpPath, filepath);
    } catch (err) {
      await unlink(tmpPath).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Append a new instinct to an existing file, creating the file only if it
   * does not exist yet.
   *
   * A file that exists but cannot be read or parsed is an error, never a
   * reason to start from an empty one: the save that followed would replace
   * the whole store. That is not hypothetical — a 232-instinct store was
   * wiped down to a single entry this way.
   */
  async append(filename: string, instinct: Instinct): Promise<InstinctFile> {
    return this.withLock(filename, async () => {
      const file = await this.loadOrCreate(filename);
      file.instincts[instinct.id] = instinct;
      await this.save(filename, file);
      return file;
    });
  }

  /**
   * Load a file, or return an empty one if — and only if — it does not exist.
   * Any other failure propagates.
   */
  async loadOrCreate(filename: string): Promise<InstinctFile> {
    try {
      return await this.load(filename);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { version: '1.0', instincts: {} };
      }
      throw new Error(
        `Refusing to write ${filename}: the existing file could not be loaded ` +
          `(${err instanceof Error ? err.message : String(err)}). ` +
          'Fix or move the file first — overwriting it would discard every ' +
          'instinct it holds.',
        { cause: err },
      );
    }
  }

  // -------------------------------------------------------------------------
  // Internals — shape normalization
  // -------------------------------------------------------------------------

  /**
   * Normalize legacy array-form YAML into the canonical object form.
   * Mutates `repairs` with a record of every fix applied.
   *
   * Legacy files from earlier `/instill` versions look like:
   *   - id: foo
   *     rule: ...
   *   - id: bar
   *     rule: ...
   *
   * We convert to:
   *   version: "1.0"
   *   instincts:
   *     foo: { id: foo, rule: ... }
   *     bar: { id: bar, rule: ... }
   *
   * Entries missing an `id` get one synthesized from the first few words of
   * their rule text. Collisions are resolved with a numeric suffix.
   */
  private normalizeShape(parsed: unknown, repairs: RepairAction[]): unknown {
    // Three shapes seen in the wild:
    //   1. canonical  { version: "1.0", instincts: { id: {...} } }
    //   2. legacy     [ {...}, {...} ]                     (issue #10)
    //   3. hybrid     { instincts: [ {...}, {...} ] }       (issue #1)
    let entries: unknown[] | null = null;
    let where = 'top-level array';
    let version: unknown = '1.0';

    if (Array.isArray(parsed)) {
      entries = parsed;
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      version = obj.version;
      if (Array.isArray(obj.instincts)) {
        entries = obj.instincts;
        where = 'instincts array';
      }
    }

    if (entries === null) {
      // Shape is already canonical — only the version literal may need a nudge.
      return this.normalizeVersion(parsed, repairs);
    }

    repairs.push({
      kind: 'shape_array_to_object',
      detail: `converted ${where} (${entries.length} entries) to object form`,
    });

    const instincts: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < entries.length; i++) {
      const raw = entries[i];
      if (!raw || typeof raw !== 'object') {
        repairs.push({
          kind: 'entry_skipped',
          detail: `array[${i}]: not an object`,
        });
        continue;
      }
      const entry = raw as Record<string, unknown>;

      let id = typeof entry.id === 'string' ? entry.id.trim() : '';

      if (!id) {
        const synthesized = this.synthesizeId(entry, instincts);
        if (!synthesized) {
          repairs.push({
            kind: 'entry_skipped',
            detail: `array[${i}]: missing id and rule text insufficient to synthesize one`,
          });
          continue;
        }
        entry.id = synthesized;
        id = synthesized;
        repairs.push({
          kind: 'id_synthesized',
          detail: `array[${i}] → '${synthesized}'`,
        });
      } else if (instincts[id]) {
        const resolved = this.resolveCollision(id, instincts);
        entry.id = resolved;
        repairs.push({
          kind: 'id_collision_resolved',
          detail: `'${id}' → '${resolved}'`,
        });
        id = resolved;
      }

      instincts[id] = entry;
    }

    if (version !== undefined && version !== '1.0') {
      repairs.push({
        kind: 'version_normalized',
        detail: `version ${JSON.stringify(version)} → "1.0"`,
      });
    }

    return { version: '1.0', instincts };
  }

  /**
   * Canonical-shape files whose `version` is missing or unknown get it set to
   * "1.0" rather than failing the schema literal.
   */
  private normalizeVersion(parsed: unknown, repairs: RepairAction[]): unknown {
    if (!parsed || typeof parsed !== 'object') return parsed;
    const obj = parsed as Record<string, unknown>;
    if (obj.version === '1.0') return parsed;

    repairs.push({
      kind: 'version_normalized',
      detail: `version ${JSON.stringify(obj.version)} → "1.0"`,
    });
    return { ...obj, version: '1.0' };
  }

  /**
   * Build a kebab-case id from the first few words of an entry's rule text.
   * Returns empty string if no usable slug can be produced (too short, no
   * alphanumerics). Handles collisions via `resolveCollision()`.
   */
  private synthesizeId(
    entry: Record<string, unknown>,
    existing: Record<string, unknown>,
  ): string {
    const rule = typeof entry.rule === 'string' ? entry.rule : '';
    if (!rule) return '';

    const slug = rule
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 4)
      .join('-')
      .replace(/^-+|-+$/g, '');

    // kebab-case schema requires 2+ chars, starting/ending alphanumeric
    if (slug.length < 2) return '';
    if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(slug)) return '';

    if (!existing[slug]) return slug;
    return this.resolveCollision(slug, existing);
  }

  private resolveCollision(
    id: string,
    existing: Record<string, unknown>,
  ): string {
    let n = 2;
    while (existing[`${id}-${n}`]) n++;
    return `${id}-${n}`;
  }
}
