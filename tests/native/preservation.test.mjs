/**
 * Preservation property tests — Property 2: Preservation
 *
 * Validates: Requirements 3.1, 3.2, 3.3
 *
 * These tests MUST PASS on UNFIXED code (baseline behavior).
 * They encode the invariants that the fix must not break:
 *   - Any valid Node.js executable path supplied as args[0] produces exit code 0
 *     and the "Native checks: {N} passed." summary line.
 *   - The CI workflow YAML files (.github/workflows/validate.yml and
 *     .github/workflows/release-windows.yml) each contain, in a single step block,
 *     the three required elements: $nodeExe resolution via Get-Command, Test-Path
 *     guard, and the dotnet run invocation that forwards $nodeExe.
 *
 * Property-based approach: rather than a fixed single example, each property
 * is exercised across a generated set of inputs that cover the meaningful
 * variation in the input space (different node paths, quoted vs. unquoted,
 * paths with and without spaces — the actual installed path is used directly
 * since we cannot fabricate a working node executable on the fly).
 *
 * Observation recorded 2025-07-11 on unfixed code:
 *   Node executable: C:\Program Files\nodejs\node.exe  (path contains a space)
 *   36 PASS lines printed (all non-child-process and child-process checks)
 *   Summary: "Native checks: 36 passed."
 *   Exit code: 0
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(fileURLToPath(import.meta.url), '../../..');
const projectPath = 'tests/native/NativeChecks.csproj';

// Resolve dotnet: prefer the repo-local .dotnet install, fall back to PATH.
function resolveDotnet() {
    const local = path.join(repoRoot, '.dotnet', 'dotnet.exe');
    if (existsSync(local)) return local;
    return 'dotnet';
}
const dotnetExe = resolveDotnet();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Run the native checks with a single node executable argument.
 * Returns { stdout, stderr, status }.
 */
function runNativeChecks(nodeExePath) {
    return spawnSync(
        dotnetExe,
        ['run', '--project', projectPath, '-c', 'Release', '--', nodeExePath],
        {
            cwd: repoRoot,
            encoding: 'utf8',
            timeout: 180_000,
        }
    );
}

/**
 * Minimal property-based generator: returns an array of test cases covering
 * the meaningful variation in valid node executable path forms.
 *
 * We cannot fabricate a working node binary at an arbitrary path without
 * touching the filesystem non-trivially, so we use the real installed binary
 * (which may contain a space on Windows: C:\Program Files\nodejs\node.exe)
 * and derive path variants from it.
 */
function generateNodePathVariants(realNodePath) {
    const cases = [];

    // Case 1: exact path as resolved by Get-Command
    cases.push({ label: 'Get-Command resolved path', path: realNodePath });

    // Case 2: forward-slash variant (PowerShell / .NET both accept it on Windows)
    cases.push({ label: 'forward-slash path', path: realNodePath.replace(/\\/g, '/') });

    // Case 3: mixed-case drive letter (Windows path matching is case-insensitive)
    if (/^[A-Za-z]:/.test(realNodePath)) {
        const driveLetter = realNodePath[0];
        const toggled = driveLetter === driveLetter.toUpperCase()
            ? driveLetter.toLowerCase()
            : driveLetter.toUpperCase();
        cases.push({
            label: 'toggled-case drive letter',
            path: toggled + realNodePath.slice(1),
        });
    }

    return cases;
}

// ---------------------------------------------------------------------------
// Property 2a: Correct invocation always exits 0 and prints summary
// Validates: Requirements 3.1, 3.2
// ---------------------------------------------------------------------------

test('Property 2a — for all valid Node.js executable path forms, runner exits 0 and prints "Native checks: N passed."', () => {
    // Resolve the real node executable on this machine
    const nodeExeResult = spawnSync(
        'powershell',
        ['-NoProfile', '-Command', '(Get-Command node -CommandType Application).Source'],
        { cwd: repoRoot, encoding: 'utf8' }
    );
    const realNodePath = nodeExeResult.stdout.trim();
    assert.ok(realNodePath.length > 0, 'Could not resolve node executable via Get-Command');
    assert.ok(existsSync(realNodePath), `Resolved node path does not exist: ${realNodePath}`);

    const variants = generateNodePathVariants(realNodePath);
    assert.ok(variants.length >= 2, 'Generator must produce at least 2 variants');

    for (const variant of variants) {
        const result = runNativeChecks(variant.path);
        const combined = (result.stdout ?? '') + (result.stderr ?? '');

        // Requirement 3.2 — exit code must be 0 for a correct invocation
        assert.strictEqual(
            result.status,
            0,
            `[${variant.label}] Expected exit code 0, got ${result.status}.\nOutput:\n${combined}`
        );

        // Requirement 3.1 — the summary line must be present and contain a count
        const summaryMatch = combined.match(/Native checks: (\d+) passed\./);
        assert.ok(
            summaryMatch !== null,
            `[${variant.label}] Expected "Native checks: N passed." in output.\nOutput:\n${combined}`
        );

        const passedCount = parseInt(summaryMatch[1], 10);
        assert.ok(
            passedCount > 0,
            `[${variant.label}] Expected at least one check to pass, got ${passedCount}`
        );
    }
});

// ---------------------------------------------------------------------------
// Property 2b: Non-child-process checks appear before child-process checks
// Validates: Requirement 3.1
// ---------------------------------------------------------------------------

test('Property 2b — non-child-process checks appear in output before child-process checks', () => {
    const nodeExeResult = spawnSync(
        'powershell',
        ['-NoProfile', '-Command', '(Get-Command node -CommandType Application).Source'],
        { cwd: repoRoot, encoding: 'utf8' }
    );
    const realNodePath = nodeExeResult.stdout.trim();
    assert.ok(realNodePath.length > 0, 'Could not resolve node executable via Get-Command');

    const result = runNativeChecks(realNodePath);
    const combined = (result.stdout ?? '') + (result.stderr ?? '');

    assert.strictEqual(result.status, 0, `Runner must exit 0.\nOutput:\n${combined}`);

    // Non-child-process checks that must appear
    const nonChildChecks = [
        'valid origin http://localhost:8090',
        'reject origin invalid',
        'reject gateway matching the website',
        'accept distinct gateway',
        'forward engine authentication',
        'reject wrong engine session',
        'reject stopped engine',
        'reject missing token',
        'reject remote engine',
        'reject unhealthy engine',
        'actionable capture failure',
        'actionable port failure',
        'redact tokens',
        'parse stdout failure',
        'parse stderr failure',
        'redact bearer credentials',
        'reject occupied port',
        'accept free port after closing listener',
        'missing settings use defaults',
        'persist connection settings',
        'settings exclude credentials',
        'corrupt settings recover',
    ];

    // Child-process checks that must appear after the non-child-process ones
    const childChecks = [
        'capture both process streams and exit code',
        'bound process output without deadlock',
        'process deadline terminates child',
        'process cancellation terminates child',
    ];

    for (const check of nonChildChecks) {
        assert.ok(combined.includes(check), `Expected non-child check "PASS ${check}" in output.\nOutput:\n${combined}`);
    }
    for (const check of childChecks) {
        assert.ok(combined.includes(check), `Expected child-process check "PASS ${check}" in output.\nOutput:\n${combined}`);
    }

    // Ordering: every non-child check must appear before every child check
    const lastNonChildIdx = Math.max(
        ...nonChildChecks.map(c => combined.indexOf('PASS ' + c))
    );
    const firstChildIdx = Math.min(
        ...childChecks.map(c => combined.indexOf('PASS ' + c))
    );

    assert.ok(
        lastNonChildIdx < firstChildIdx,
        `Non-child-process checks must all appear before child-process checks.\n` +
        `Last non-child at index ${lastNonChildIdx}, first child at index ${firstChildIdx}.\n` +
        `Output:\n${combined}`
    );
});

// ---------------------------------------------------------------------------
// Property 2c: Path with spaces is passed as a single argument (not split)
// Validates: Requirements 2.1, 3.1 (space-in-path case)
// ---------------------------------------------------------------------------

test('Property 2c — a node.exe path containing spaces is accepted as a single args[0] and runner exits 0', () => {
    const nodeExeResult = spawnSync(
        'powershell',
        ['-NoProfile', '-Command', '(Get-Command node -CommandType Application).Source'],
        { cwd: repoRoot, encoding: 'utf8' }
    );
    const realNodePath = nodeExeResult.stdout.trim();
    assert.ok(realNodePath.length > 0, 'Could not resolve node executable via Get-Command');

    // Only meaningful if the real path contains a space (C:\Program Files\...)
    if (!realNodePath.includes(' ')) {
        // Skip gracefully — log a note but don't fail on a machine where node
        // happens to be in a space-free directory.
        console.log('NOTE: Real node path has no spaces; space-in-path variant not exercisable on this machine. Skipping.');
        return;
    }

    // The path contains spaces. When passed directly as a single argv element
    // (not through shell string splitting), it must be treated as one argument.
    const result = runNativeChecks(realNodePath);
    const combined = (result.stdout ?? '') + (result.stderr ?? '');

    assert.strictEqual(
        result.status,
        0,
        `Runner must accept a space-containing path as a single arg and exit 0.\n` +
        `Path used: "${realNodePath}"\nOutput:\n${combined}`
    );

    assert.ok(
        /Native checks: \d+ passed\./.test(combined),
        `Expected "Native checks: N passed." in output for space-containing path.\nOutput:\n${combined}`
    );
});

// ---------------------------------------------------------------------------
// Property 2d: Workflow YAML files contain the three required elements in the
//              same step block (resolution, Test-Path guard, invocation with $nodeExe)
// Validates: Requirement 3.3
// ---------------------------------------------------------------------------

/**
 * Parse a YAML workflow file and find step blocks that contain the
 * "dotnet run ... NativeChecks.csproj" invocation.  For each such step,
 * verify that:
 *   1. $nodeExe is resolved via Get-Command in the same step's `run:` text.
 *   2. Test-Path -LiteralPath is called in the same step's `run:` text.
 *   3. The dotnet run command forwards the $nodeExe argument (-- $nodeExe).
 *
 * Returns an array of issue strings; empty means the file passes.
 */
function checkWorkflowFile(filePath) {
    const content = readFileSync(filePath, 'utf8');
    const issues = [];

    // Split into individual step blocks by locating "run: |" sections.
    // We use a simple line-based scan instead of full YAML parsing to avoid
    // introducing a new dependency.
    const lines = content.split('\n');
    const stepBlockTexts = [];
    let inRunBlock = false;
    let currentBlock = '';
    let blockIndent = -1;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trimStart();

        if (!inRunBlock) {
            // Detect "run: |" (multi-line block scalar)
            if (/run:\s*\|/.test(trimmed)) {
                inRunBlock = true;
                // The indent of subsequent lines in this block is determined by
                // the first non-empty content line after this header.
                blockIndent = -1;
                currentBlock = '';
            }
        } else {
            if (line.trim() === '') {
                // Blank lines are allowed inside a block scalar
                currentBlock += '\n';
            } else {
                const indent = line.length - line.trimStart().length;
                if (blockIndent === -1) {
                    blockIndent = indent;
                    currentBlock += line + '\n';
                } else if (indent >= blockIndent) {
                    currentBlock += line + '\n';
                } else {
                    // Dedent: block ended
                    if (currentBlock.includes('NativeChecks.csproj')) {
                        stepBlockTexts.push(currentBlock);
                    }
                    inRunBlock = false;
                    blockIndent = -1;
                    currentBlock = '';
                    // Don't skip this line — it may start the next block
                    i--;
                }
            }
        }
    }
    // Handle block that runs to end of file
    if (inRunBlock && currentBlock.includes('NativeChecks.csproj')) {
        stepBlockTexts.push(currentBlock);
    }

    if (stepBlockTexts.length === 0) {
        issues.push(`No step block containing "NativeChecks.csproj" found in ${filePath}`);
        return issues;
    }

    for (const block of stepBlockTexts) {
        const hasResolution = /Get-Command\s+node\s+-CommandType\s+Application/.test(block);
        const hasTestPath   = /Test-Path\s+-LiteralPath/.test(block);
        const hasInvocation = /NativeChecks\.csproj/.test(block);
        const hasForwarding = /dotnet\s+run\b.*--\s+["']?\$nodeExe["']?/.test(block);

        if (!hasResolution) {
            issues.push(
                `Step block in ${path.basename(filePath)} containing NativeChecks.csproj ` +
                `is missing "$nodeExe" resolution via Get-Command.\nBlock:\n${block}`
            );
        }
        if (!hasTestPath) {
            issues.push(
                `Step block in ${path.basename(filePath)} containing NativeChecks.csproj ` +
                `is missing "Test-Path -LiteralPath" guard.\nBlock:\n${block}`
            );
        }
        if (!hasInvocation) {
            issues.push(
                `Step block in ${path.basename(filePath)} containing NativeChecks.csproj ` +
                `does not include the dotnet run invocation itself.\nBlock:\n${block}`
            );
        }
        if (!hasForwarding) {
            issues.push(
                `Step block in ${path.basename(filePath)} containing NativeChecks.csproj ` +
                `does not forward $nodeExe to dotnet run (missing -- $nodeExe).\nBlock:\n${block}`
            );
        }
    }

    return issues;
}

test('Property 2d — validate.yml native checks step contains resolution, Test-Path guard, and $nodeExe forwarding in the same block', () => {
    const validateYml = path.join(repoRoot, '.github', 'workflows', 'validate.yml');
    assert.ok(existsSync(validateYml), `validate.yml not found at: ${validateYml}`);

    const issues = checkWorkflowFile(validateYml);
    assert.strictEqual(
        issues.length,
        0,
        `validate.yml workflow structure issues found:\n${issues.join('\n---\n')}`
    );
});

test('Property 2d — release-windows.yml native checks step contains resolution, Test-Path guard, and $nodeExe forwarding in the same block', () => {
    const releaseYml = path.join(repoRoot, '.github', 'workflows', 'release-windows.yml');
    assert.ok(existsSync(releaseYml), `release-windows.yml not found at: ${releaseYml}`);

    const issues = checkWorkflowFile(releaseYml);
    assert.strictEqual(
        issues.length,
        0,
        `release-windows.yml workflow structure issues found:\n${issues.join('\n---\n')}`
    );
});
