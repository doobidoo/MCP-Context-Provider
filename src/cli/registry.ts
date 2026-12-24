/**
 * Approval Registry — manages instinct lifecycle.
 *
 * Handles approve, reject, tune, and list operations
 * against the YAML instinct files on disk.
 */

import { mkdir, readdir } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { CANONICAL_INSTINCTS_FILE, isStoreSidecar } from '../config/paths.js';
import { InstinctLoader, type RepairAction } from '../engine/instinct-loader.js';
import type { Instinct, InstinctFile, OutcomeEntry } from '../types/instinct.js';

export interface RegistryEntry {
  file: string;
  instinct: Instinct;
}

export interface ListResult {
  entries: RegistryEntry[];
  skipped: Array<{ file: string; error: string }>;
  /**
   * Other `*.instincts.yaml` files sitting in the store directory. They are
   * never read — the canonical file is the one source — but they are named so
   * they can be merged deliberately with `mcp-cp import`.
   */
  unloadedFiles: string[];
}

/** What a caller supplies for a new instinct; the registry sets the rest. */
export type NewInstinct = Pick<
  Instinct,
  'id' | 'rule' | 'domain' | 'tags' | 'trigger_patterns' | 'confidence'
>;

export interface ImportOptions {
  /** Report what would happen without writing anything. */
  dryRun?: boolean;
}

export interface ImportResult {
  /** Absolute path of the source file. */
  source: string;
  /** File inside the store the instincts were written to. */
  target: string;
  /** Ids merged into the store. */
  added: string[];
  /** Ids skipped because the store already has them. */
  skipped: string[];
  /** Shape repairs the loader had to apply to the source file. */
  repairs: RepairAction[];
  /** True when nothing was written to disk. */
  dryRun: boolean;
}

export class Registry {
  private readonly loader: InstinctLoader;

  constructor(private readonly instinctsPath: string) {
    this.loader = new InstinctLoader(instinctsPath);
  }

  // -------------------------------------------------------------------------
  // Read operations
  // -------------------------------------------------------------------------

  /** Load all instincts from all YAML files. */
  async listAll(): Promise<ListResult> {
    const entries: RegistryEntry[] = [];
    const skipped: Array<{ file: string; error: string }> = [];
    const files = await this.yamlFiles();
    const unloadedFiles = await this.unloadedFiles();

    for (const file of files) {
      try {
        const instinctFile = await this.loader.load(file);
        for (const instinct of Object.values(instinctFile.instincts)) {
          entries.push({ file, instinct });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`\x1b[33m⚠\x1b[0m Skipped ${file}: ${message}\n`);
        skipped.push({ file, error: message });
      }
    }

    return { entries, skipped, unloadedFiles };
  }

  /** Find a specific instinct by ID across all files. */
  async find(id: string): Promise<{ file: string; instinctFile: InstinctFile; instinct: Instinct } | null> {
    const files = await this.yamlFiles();

    for (const file of files) {
      try {
        const instinctFile = await this.loader.load(file);
        const instinct = instinctFile.instincts[id];
        if (instinct) {
          return { file, instinctFile, instinct };
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`\x1b[33m⚠\x1b[0m Skipped ${file}: ${message}\n`);
      }
    }

    return null;
  }

  // -------------------------------------------------------------------------
  // Write operations
  // -------------------------------------------------------------------------

  /**
   * Store a new candidate: inactive, approved_by 'auto', until `approve()`.
   * Always the canonical file — the engine reads no other.
   */
  async store(candidate: NewInstinct): Promise<Instinct> {
    await mkdir(this.instinctsPath, { recursive: true });
    return this.loader.withLock(CANONICAL_INSTINCTS_FILE, async () => {
      const instinctFile = await this.loader.loadOrCreate(CANONICAL_INSTINCTS_FILE);
      if (instinctFile.instincts[candidate.id]) {
        throw new Error(`instinct "${candidate.id}" already exists`);
      }

      const now = new Date().toISOString();
      const instinct: Instinct = {
        ...candidate,
        min_confidence: 0.5,
        usage_count: 0,
        approved_by: 'auto',
        outcome_log: [],
        active: false,
        created_at: now,
        updated_at: now,
      };
      instinctFile.instincts[candidate.id] = instinct;
      await this.loader.save(CANONICAL_INSTINCTS_FILE, instinctFile);
      return instinct;
    });
  }

  /** Count one injection for each of these instincts. */
  async recordUsage(ids: string[]): Promise<void> {
    await this.loader.withLock(CANONICAL_INSTINCTS_FILE, async () => {
      const { file: instinctFile, repairs } = await this.loader.loadWithRepairs(
        CANONICAL_INSTINCTS_FILE,
      );
      // Saving would persist the repair, which has its own switch and backup.
      if (repairs.length > 0) return;
      for (const id of ids) {
        const instinct = instinctFile.instincts[id];
        if (instinct) instinct.usage_count += 1;
      }
      await this.loader.save(CANONICAL_INSTINCTS_FILE, instinctFile);
    });
  }

  /** Approve an instinct: set approved_by to 'human', activate it. */
  async approve(id: string): Promise<Instinct> {
    return this.change(id, (instinct) => {
      instinct.approved_by = 'human';
      instinct.active = true;
    });
  }

  /** Reject an instinct: deactivate and drop confidence. */
  async reject(id: string): Promise<Instinct> {
    return this.change(id, (instinct) => {
      instinct.active = false;
      instinct.confidence = Math.max(0, instinct.confidence - 0.3);
      // Lower the threshold along with it: approving a rejected instinct again
      // means "use it", and it would stay dormant below its old threshold.
      instinct.min_confidence = Math.min(instinct.min_confidence, instinct.confidence);
      instinct.outcome_log.push({
        timestamp: new Date().toISOString(),
        result: 'negative',
        delta_confidence: -0.3,
        note: 'Rejected via CLI',
      });
    });
  }

  /** Tune an instinct's parameters. */
  async tune(
    id: string,
    updates: {
      confidence?: number;
      min_confidence?: number;
      rule?: string;
      tags?: string[];
      trigger_patterns?: string[];
      active?: boolean;
    },
  ): Promise<Instinct> {
    return this.change(id, (instinct) => {
      if (updates.confidence !== undefined) instinct.confidence = updates.confidence;
      if (updates.min_confidence !== undefined) instinct.min_confidence = updates.min_confidence;
      if (updates.rule !== undefined) instinct.rule = updates.rule;
      if (updates.tags !== undefined) instinct.tags = updates.tags;
      if (updates.trigger_patterns !== undefined) instinct.trigger_patterns = updates.trigger_patterns;
      if (updates.active !== undefined) instinct.active = updates.active;
    });
  }

  /** Delete an instinct entirely. */
  async remove(id: string): Promise<void> {
    await this.change(id, (_instinct, instinctFile) => {
      delete instinctFile.instincts[id];
    });
  }

  /** Record an outcome for an instinct. */
  async recordOutcome(
    id: string,
    result: 'positive' | 'negative' | 'neutral',
    delta: number,
    note?: string,
  ): Promise<Instinct> {
    return this.change(id, (instinct) => {
      const outcome: OutcomeEntry = {
        timestamp: new Date().toISOString(),
        result,
        delta_confidence: delta,
        note,
      };
      instinct.outcome_log.push(outcome);
      instinct.confidence = Math.max(0, Math.min(1, instinct.confidence + delta));
    });
  }

  /**
   * Merge a YAML instinct file into this store, skipping ids the store
   * already has. Accepts legacy top-level array files: the loader normalizes
   * them on read and the applied fixes are reported back as `repairs`.
   *
   * Existing instincts are never overwritten — a merge only ever adds.
   */
  async importFrom(
    sourcePath: string,
    options: ImportOptions = {},
  ): Promise<ImportResult> {
    // Always the canonical file: importing into any other name would produce a
    // file the engine never reads.
    const filename = CANONICAL_INSTINCTS_FILE;
    const dryRun = options.dryRun === true;
    const absoluteSource = resolve(sourcePath);

    const sourceLoader = new InstinctLoader(dirname(absoluteSource));
    const { file: source, repairs } = await sourceLoader.loadWithRepairs(
      basename(absoluteSource),
    );

    const merge = async (): Promise<ImportResult> => {
      // Throws on a store that exists but cannot be loaded. Starting from an
      // empty one here would replace every instinct in it with the import.
      const target = await this.loader.loadOrCreate(filename);

      const added: string[] = [];
      const skipped: string[] = [];
      for (const [id, instinct] of Object.entries(source.instincts)) {
        if (target.instincts[id]) {
          skipped.push(id);
          continue;
        }
        target.instincts[id] = instinct;
        added.push(id);
      }

      if (!dryRun && added.length > 0) await this.loader.save(filename, target);
      return { source: absoluteSource, target: filename, added, skipped, repairs, dryRun };
    };

    if (dryRun) return merge();
    await mkdir(this.instinctsPath, { recursive: true });
    return this.loader.withLock(filename, merge);
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  /** Load the store, change one instinct in it, save — as one locked step. */
  private async change(
    id: string,
    apply: (instinct: Instinct, file: InstinctFile) => void,
  ): Promise<Instinct> {
    return this.loader.withLock(CANONICAL_INSTINCTS_FILE, async () => {
      const entry = await this.find(id);
      if (!entry) throw new Error(`Instinct not found: ${id}`);

      const { file, instinctFile, instinct } = entry;
      apply(instinct, instinctFile);
      instinct.updated_at = new Date().toISOString();
      await this.loader.save(file, instinctFile);
      return instinct;
    });
  }

  /** The one file instincts are read from. */
  private async yamlFiles(): Promise<string[]> {
    try {
      const files = await readdir(this.instinctsPath);
      return files.filter((f) => f === CANONICAL_INSTINCTS_FILE);
    } catch {
      return [];
    }
  }

  /** Other instinct files in the store directory — present but never read. */
  private async unloadedFiles(): Promise<string[]> {
    try {
      const files = await readdir(this.instinctsPath);
      return files.filter((f) => !isStoreSidecar(f)).sort();
    } catch {
      return [];
    }
  }
}
