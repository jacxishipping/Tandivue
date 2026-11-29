/**
 * Bug condition exploration test — Property 1: Bug Condition
 *
 * Validates: Requirements 1.1, 1.2
 *
 * CRITICAL: This test is EXPECTED TO FAIL on unfixed code.
 * Failure confirms the bug exists: the native runner throws a bare exception
 * with no actionable guidance when invoked without the Node.js executable argument.
 *
 * Expected behavior after the fix:
 *   - stderr contains the corrected invocation shape (the `-- $nodeExe` suffix)
 *   - exit code is non-zero
 *
 * Bug condition (unfixed behavior):
 *   - stderr contains only: "Supply the Node.js executable for child-process checks."
 *   - No corrected command shape is shown → caller cannot self-correct
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(fileURLToPath(import.meta.url), '../../..');
const projectPath = 'tests/native/NativeChecks.csproj';

// Resolve a dotnet executable that has an SDK: prefer the repo-local .dotnet
// install, then the system PATH, so the test does not fail on SDK-less hosts.
function resolveDotnet() {
    const local = path.join(repoRoot, '.dotnet', 'dotnet.exe');
    if (existsSync(local)) return local;
    return 'dotnet';
}
const dotnetExe = resolveDotnet();

test('zero-argument invocation exits non-zero with an actionable error containing the corrected command shape', () => {
    // Run the native test runner WITHOUT -- $nodeExe (the bug condition)
    const result = spawnSync(
        dotnetExe,
        ['run', '--project', projectPath, '-c', 'Release'],
        {
            cwd: repoRoot,
            encoding: 'utf8',
            timeout: 120_000,
        }
    );

    const combinedOutput = (result.stdout ?? '') + (result.stderr ?? '');
    const exitCode = result.status;

    // The runner must exit non-zero when no argument is supplied
    assert.notEqual(exitCode, 0,
        `Expected non-zero exit code when invoked without -- $nodeExe, got ${exitCode}`
    );

    // PROPERTY 1 (Expected Behavior after fix):
    // The error message must contain the corrected invocation shape so the caller
    // can self-correct. The fixed runner emits something like:
    //   "dotnet run --project tests/native/NativeChecks.csproj -c Release -- ..."
    //
    // On UNFIXED code the message is:
    //   "Supply the Node.js executable for child-process checks."
    // which contains no command shape → this assertion FAILS → bug confirmed.
    assert.ok(
        combinedOutput.includes('NativeChecks.csproj'),
        `Expected the error output to contain the corrected command shape including "NativeChecks.csproj".\n` +
        `Actual output:\n${combinedOutput}\n\n` +
        `Counterexample: exit code ${exitCode}, ` +
        `message is "${combinedOutput.trim()}" with no command guidance — bug confirmed.`
    );
});
