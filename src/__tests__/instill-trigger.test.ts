import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const hook = fileURLToPath(new URL('../../hooks/instill-trigger.js', import.meta.url));
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'instill-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

// Exercise the actual entry point, with its package type and the host's stdin protocol.
function send(client: string, event: object | string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [hook, ...(client ? [client] : [])], {
      env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir },
      timeout: 4000,
    }, (error, stdout, stderr) => {
      if (error || stderr) reject(error ?? new Error(stderr));
      else resolve(stdout);
    });
    child.stdin!.end(typeof event === 'string' ? event : JSON.stringify({ session_id: 'test', ...event }));
  });
}

const prompt = (text: string) => ({ hook_event_name: 'UserPromptSubmit', prompt: text });
const bash = (response: unknown) => ({
  hook_event_name: 'PostToolUse', tool_name: 'Bash',
  tool_input: { command: 'private-command' }, tool_response: response,
});
const failed = { hook_event_name: 'PostToolUseFailure', tool_name: 'Edit', error: 'private-error' };
const end = { hook_event_name: 'SessionEnd' };

function expectHint(output: string, event: string, skill: string) {
  expect(JSON.parse(output)).toEqual({
    hookSpecificOutput: { hookEventName: event, additionalContext: expect.stringContaining(skill) },
  });
  expect(output).not.toContain('private-');
}

describe('instill trigger', () => {
  it('keeps no-argument Claude installs working and only suggests once', async () => {
    expect(await send('', prompt("That's not what I wanted."))).toBe('');
    expectHint(await send('', prompt('Still broken.')), 'UserPromptSubmit', '/instill');
    expect(await send('', prompt('I meant something else.'))).toBe('');
  });

  it('separates clients and sessions, including when a session ends', async () => {
    const correction = prompt('Nein, das ist falsch.');
    expect(await send('codex', correction)).toBe('');
    expect(await send('claude', correction)).toBe('');
    expect(await send('codex', { ...correction, session_id: 'other' })).toBe('');
    expect(await send('codex', end)).toBe('');
    expect(await send('codex', correction)).toBe('');
    expectHint(await send('claude', prompt('So funktioniert das nicht.')), 'UserPromptSubmit', '/instill');
    expectHint(await send('codex', prompt('Das stimmt noch nicht.')), 'UserPromptSubmit', '$instill');
  });

  it('ignores questions, quotes, invalid input and missing session IDs', async () => {
    for (const input of [
      'bad json', 'null', { ...failed, session_id: null }, { ...failed, session_id: '  ' },
      prompt('Nein danke!'), prompt('Was ist hier falsch?'), prompt('> That is wrong.'),
      prompt("What's wrong with this?"), prompt('Please explain the error.'),
    ]) expect(await send('claude', input)).toBe('');
    expect(await readdir(dir)).toEqual([]);
  });

  it('uses real failure events and ignores interrupted or benign calls', async () => {
    expect(await send('claude', prompt('Ich meinte die andere Datei.'))).toBe('');
    for (const event of [
      { ...failed, is_interrupt: true }, { ...failed, tool_name: 'Read' },
      { ...failed, error: 'No such file or directory' },
      { ...failed, hook_event_name: 'PostToolUse', tool_response: 'error handling' },
      failed, failed,
    ]) expect(await send('claude', event)).toBe('');
    expectHint(await send('claude', failed), 'PostToolUseFailure', '/instill');
  });

  it('distinguishes Codex exit status from text that mentions errors', async () => {
    expect(await send('codex', prompt('I meant the other file.'))).toBe('');
    for (const event of [
      bash({ exitCode: 0, stdout: 'error: failed', error: null }),
      bash('Exit code: 0\nOutput:\nExit code: 1\n3 errors'),
      bash({ output: '0 errors, 0 failed' }), bash({ exit_code: 1 }),
      bash('Exit code: 2\nOutput:\nfailed to compile'),
    ]) expect(await send('codex', event)).toBe('');
    expectHint(await send('codex', {
      ...bash('apply_patch verification failed: missing line'), tool_name: 'apply_patch',
    }), 'PostToolUse', '$instill');
  });

  it('counts six parallel failures exactly once at the threshold', async () => {
    const outputs = await Promise.all(Array.from({ length: 6 }, () => send('codex', bash({ exitCode: 1 }))));
    const hints = outputs.filter(Boolean);
    expect(hints).toHaveLength(1);
    expectHint(hints[0]!, 'PostToolUse', '$instill');
    expect(await send('codex', bash({ exitCode: 1 }))).toBe('');
  });

  it('keeps prompt text, command arguments and session IDs out of state and hints', async () => {
    const session_id = 'private-id/../../outside';
    const events = [prompt('That is wrong, private-prompt'), bash({ exitCode: 1 }), failed, failed];
    const outputs = [];
    for (const event of events) outputs.push(await send('claude', { ...event, session_id }));
    expectHint(outputs[3]!, 'PostToolUseFailure', '/instill');
    const files = await readdir(dir, { recursive: true, withFileTypes: true });
    expect(files.some(f => f.isFile())).toBe(true);
    for (const file of files) {
      expect(file.name).not.toContain('private-');
      if (file.isFile()) {
        expect(await readFile(join(file.parentPath, file.name), 'utf8')).not.toContain('private-');
      }
    }
    await send('claude', { ...end, session_id });
    expect(await readdir(dir)).toEqual([]);
  });
});
