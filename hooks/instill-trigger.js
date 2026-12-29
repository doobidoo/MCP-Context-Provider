#!/usr/bin/env node
'use strict';

// One standalone script for Claude Code and Codex. Dynamic imports work both in
// this ESM checkout and when the file is copied into a CommonJS hooks directory.
const CONFIG = {
    correctionWeight: 1.5,
    failureWeight: 0.5,
    combinedThreshold: 3,
};

const CORRECTION_PATTERNS = [
    /^no[,!.]?\s+(?:not |that|i meant|use |please )/i,
    /^(?:that(?:'s| is) (?:not|wrong)|not what i (?:meant|asked|said|wanted))\b/i,
    /^(?:wrong|incorrect|i (?:said|meant|asked|wanted))\b/i,
    /^(?:that |it )?(?:doesn't|didn't) work\b/i,
    /^(?:it's |it is )?still (?:not|broken|failing|missing|wrong|the same (?:error|issue|problem))\b/i,
    /^(?:it |that )isn't working\b/i,
    /^(?:you (?:already|just) (?:did|made|broke)|let's not|please stop)\b/i,
    /^(?:please )?(?:instead,? (?:do|use|try)|always use|never (?:use|do|add)|stop doing|i prefer)\b/i,
    /^(?:please )?don't (?:do|use|add|change|modify|remove)\b/i,
    /^nein[,!. ]+/i,
    /^(?:das |so |es )?(?:stimmt|funktioniert|klappt|geht|passt) (?:immer noch |so |noch )?nicht\b/i,
    /^so (?:funktioniert|geht|stimmt|klappt) das nicht\b/i,
    /^das (?:ist|war) (?:so |wieder |immer noch )?(?:falsch|nicht (?:richtig|korrekt|gemeint|was ich))\b/i,
    /^(?:falsch|ich meinte|ich (?:hatte|habe) (?:doch |schon )?gesagt|so habe ich das nicht gemeint)\b/i,
    /^(?:bitte )?(?:verwende|benutze|nutze) (?:stattdessen|immer|nie)\b/i,
    /^immer noch (?:falsch|kaputt|derselbe|der gleiche)\b/i,
];

function isCorrection(prompt) {
    if (typeof prompt !== 'string') return false;
    // Ignore quoted replies and examples pasted below the request.
    const line = prompt.trim().slice(0, 400).split('\n', 1)[0];
    if (line.length < 8 || line.trimEnd().endsWith('?')) return false;
    if (/^nein[,!. ]+(?:danke|passt|alles gut|brauche ich nicht|das ist (?:ok|richtig))\b/i.test(line)) return false;
    return CORRECTION_PATTERNS.some(pattern => pattern.test(line));
}

function isToolFailure(input) {
    const { tool_name: tool, tool_response: result, hook_event_name: event } = input;
    if (!['Bash', 'Edit', 'Write', 'apply_patch'].includes(tool)) return false;
    if (input.is_interrupt || input.cancelled || result?.interrupted) return false;

    // Claude reports failures separately. Codex can send a structured status
    // or an exit-code header followed by arbitrary (possibly quoted) output.
    const failureEvent = event === 'PostToolUseFailure';
    if (!failureEvent && event !== 'PostToolUse') return false;
    const output = typeof result === 'string' ? result : result?.output || result?.stderr || result?.stdout;
    const text = String(input.error || result?.error || output || '').slice(0, 1600);
    const code = result?.exit_code ?? result?.exitCode ?? input.exit_code ?? input.tool_exit_code
        ?? text.match(/^(?:exit code:?\s*|process exited with code\s+)(-?\d+)\b/i)?.[1];
    const hasCode = code != null && /^-?\d+$/.test(String(code));
    if (hasCode && Number(code) === 0) return false;
    if (/no files found|no such file or directory|already exists|nothing to commit|^up to date\b/i.test(text)) {
        return false;
    }
    return failureEvent || hasCode || result?.isError === true || result?.success === false ||
        Boolean(result?.error) ||
        (tool === 'apply_patch' && /^(?:apply_patch verification failed|failed to (?:read|write) file)/i.test(text));
}

function shouldNudge(signals) {
    let score = 0;
    for (const signal of signals) {
        if (signal === 'C') score += CONFIG.correctionWeight;
        if (signal === 'F') score += CONFIG.failureWeight;
    }
    return score >= CONFIG.combinedThreshold;
}

async function record(client, sessionId, signal) {
    const fs = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { createHash } = await import('node:crypto');
    const id = createHash('sha256').update(client + '\0' + sessionId).digest('hex');
    const dir = join(tmpdir(), 'instill-' + id);
    const signals = join(dir, 'signals');
    const notified = join(dir, 'notified');

    if (signal) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory()) return false;
    if (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077))) return false;

    if (!signal) {
        fs.rmSync(signals, { force: true });
        fs.rmSync(notified, { force: true });
        fs.rmdirSync(dir);
        return false;
    }

    // Concurrent tools append one byte each instead of overwriting a shared
    // counter. Only the first process to create the marker can emit a hint.
    if (fs.existsSync(notified)) return false;
    fs.appendFileSync(signals, signal, { mode: 0o600 });
    if (!shouldNudge(fs.readFileSync(signals, 'utf8'))) return false;
    fs.writeFileSync(notified, '', { flag: 'wx', mode: 0o600 });
    return true;
}

function buildNudgeMessage(client) {
    const skill = client === 'codex' ? '$instill' : '/instill';
    return 'Repeated corrections or tool failures in this session. At a natural pause, suggest ' +
        skill + ' once if a reusable lesson emerged. Ask before saving or activating any rule.';
}

async function main() {
    const client = process.argv[2] ?? 'claude';
    if (!['claude', 'codex'].includes(client)) return;

    let raw = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) {
        if (raw.length + chunk.length > 2_000_000) return;
        raw += chunk;
    }
    const input = JSON.parse(raw);
    const { hook_event_name: event, session_id: id } = input;
    if (typeof id !== 'string' || !id.trim()) return;
    if (event === 'SessionEnd') {
        await record(client, id, null);
        return;
    }

    let signal;
    if (event === 'UserPromptSubmit' && isCorrection(input.prompt)) signal = 'C';
    else if (isToolFailure(input)) signal = 'F';
    else return;

    if (await record(client, id, signal)) {
        process.stdout.write(JSON.stringify({
            hookSpecificOutput: {
                hookEventName: event,
                additionalContext: buildNudgeMessage(client),
            },
        }));
    }
}

// Malformed input, unavailable storage or losing the marker race must never
// block the host or leak event contents to stderr.
const deadline = setTimeout(() => process.exit(0), 1500);
main().catch(() => {
    // Fail open even when the host supplies partial JSON or no writable temp directory.
}).finally(() => clearTimeout(deadline));
