# Missing Node.exe Argument for Native Tests Bugfix Design

## Overview

The native C# test runner at `tests/native/Program.cs` has an argument-count guard at line 61 that throws `Supply the Node.js executable for child-process checks.` when it is not invoked with exactly one command-line argument (the Node.js executable path). The guard exists because every child-process check (stream capture, output bounding, deadline enforcement, cancellation) spawns `node` via `ProcessStartInfo(args[0])`. The bug is that invocation sites (CI scripts, developer commands, and any wrapper scripts) invoke `dotnet run --project tests/native/NativeChecks.csproj` without appending `-- $nodeExe`, so `args.Length` is 0 and the runner crashes before any child-process check executes, even though all non-child-process checks already passed.

The fix is two-part, defense in depth:

1. **Invocation sites**: Ensure every place that runs the native tests passes `-- <nodeExe>` on the `dotnet run` command line, where `<nodeExe>` is the Node.js executable path resolved via PowerShell's `Get-Command node -CommandType Application` (i.e. `$nodeExe`).
2. **Guard usability**: Improve the guard so the failure is self-explanatory: when `args.Length != 1`, the runner prints the exact command line the caller should use (including the `-- $nodeExe` suffix and how to resolve `$nodeExe`) instead of a bare exception, and exits with a clear error code. This turns a silent mystery crash into an actionable message for any future invocation site that forgets the argument.

The two CI workflows in the repository (`.github/workflows/validate.yml` and `.github/workflows/release-windows.yml`) already contain the correct invocation pattern (`$nodeExe = (Get-Command node -CommandType Application).Source` followed by `dotnet run ... -- $nodeExe`), so the fix verifies those remain intact and corrects any other invocation sites (developer docs, local scripts, any new wrappers) that omit the argument.

## Glossary

- **Bug_Condition (C)**: The condition that triggers the bug - the native test runner is invoked without the Node.js executable path argument, so `args.Length != 1` at the `Program.cs` guard
- **Property (P)**: The desired behavior for buggy inputs - the invocation includes the resolved Node.js executable path as `args[0]`, or the runner reports a self-descriptive error with the correct invocation; with a valid `args[0]` all child-process checks execute and pass
- **Preservation**: All behavior when the argument is correctly supplied (non-child-process checks, exit code 0, CI workflow structure) that must remain unchanged
- **[Program.cs]**: Top-level program in `tests/native/Program.cs` that executes all native checks; line 61 holds the argument guard
- **NativeChecks.csproj**: `tests/native/NativeChecks.csproj`, the project file for the native test runner
- **$nodeExe**: The PowerShell variable holding the Node.js executable path, resolved via `(Get-Command node -CommandType Application).Source`
- **Child-process checks**: The checks after the guard that spawn Node.js child processes: stream capture, output bounding (32768-byte cap), deadline timeout, and cancellation
- **Non-child-process checks**: The checks before the guard: origin validation, gateway separation, engine authentication, failure message parsing, port checks, settings persistence
- **HostStartup.Run**: The `Run` method on `ScreenShare.Host.HostStartup` that launches a child process (using the supplied executable path) and returns its captured streams and exit code

## Bug Details

### Bug Condition

The bug manifests when any invocation site (CI job, developer shell, wrapper script) runs the native test runner without appending `-- $nodeExe` to the `dotnet run` command. At the `Program.cs` guard (line 61), `args.Length` is 0 (or greater than 1), so the program throws before the child-process section. The invocation site is either omitting the argument entirely, passing the wrong variable, or the variable `$nodeExe` is not being forwarded across a step/script boundary in CI.

**Formal Specification:**
```
FUNCTION isBugCondition(invocation)
  INPUT: invocation of type NativeTestInvocation
         with fields:
           - commandLine: the full "dotnet run" command string
           - nodeExeResolved: boolean, whether the caller resolved the
             Node.js executable path via Get-Command and validated it
           - forwardedToRunner: boolean, whether the resolved path is
             appended as "-- <nodeExe>" on the dotnet run command line

  OUTPUT: boolean

  RETURN invocation.commandLine targets tests/native/NativeChecks.csproj
         AND (
           NOT invocation.forwardedToRunner
           OR NOT invocation.nodeExeResolved
         )
         AND throws SupplyTheNodeExeException  // args.Length != 1 at Program.cs line 61
END FUNCTION
```

### Examples

- **CI invocation without argument**: `dotnet run --project tests/native/NativeChecks.csproj -c Release` (no `-- $nodeExe`). Expected: the runner receives the Node.js path as `args[0]` and runs all checks. Actual: `System.Exception: Supply the Node.js executable for child-process checks.`, exit code 1, and the four child-process checks (capture streams, output bounding, deadline, cancellation) never execute.
- **$nodeExe not forwarded across a step boundary**: the workflow resolves `$nodeExe` in one `pwsh` step and invokes `dotnet run` in a later step without re-resolving or forwarding the variable, so the later step expands `$nodeExe` to empty and the command becomes `dotnet run ... --` (argument lost). Expected: the invocation in each step includes the resolved path. Actual: `args.Length == 0`, guard throws.
- **Developer local run from README**: `dotnet run --project tests/native/NativeChecks.csproj` (developer forgets the `-- (Get-Command node -CommandType Application).Source` suffix documented in `README.md` line 140). Expected: either the run succeeds with the argument supplied, or the runner prints an actionable message telling the developer the exact command to use. Actual: bare exception message with no guidance.
- **Correct invocation (non-buggy, edge reference)**: `$nodeExe = (Get-Command node -CommandType Application).Source; dotnet run --project tests/native/NativeChecks.csproj -c Release -- $nodeExe`. `args.Length == 1`, guard passes, all checks including child-process checks execute. This is the target state.
- **Wrong nodeExe value (edge case)**: `$nodeExe` resolves to a directory or a non-executable path. The `Test-Path -LiteralPath $nodeExe` guard in the workflow validates existence but not executability; the child-process checks would then fail at process spawn. This is out of scope for this bug (the guard exists to catch absence, and `Get-Command -CommandType Application` filters to application paths).

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- All non-child-process checks (origin validation, gateway separation, engine authentication, failure message parsing, port checks, settings persistence) must continue to run and pass before the child-process section, in the same order
- When the runner is invoked correctly (with `-- $nodeExe`), the four child-process checks (capture both streams and exit code, bound process output without deadlock at 32768 bytes, process deadline terminates child, process cancellation terminates child) must continue to pass
- When all checks pass, the runner must continue to print `Native checks: {passed} passed.` and exit with code 0 so the CI job succeeds
- The CI workflows' existing correct invocation pattern (`$nodeExe` resolution, `Test-Path` validation, `-- $nodeExe` suffix) must remain intact in `.github/workflows/validate.yml` and `.github/workflows/release-windows.yml`
- The `Test-Path -LiteralPath $nodeExe` guard against a missing Node.js installation must be preserved before the `dotnet run` invocation
- The `npm test` and `./scripts/node-runtime.test.ps1` steps that precede the native checks in CI must remain unchanged

**Scope:**
All inputs that do NOT involve invoking the native test runner without the Node.js executable argument should be completely unaffected by this fix. This includes:
- `dotnet run` invocations of the native test runner that already include `-- $nodeExe` (CI workflows, documented README command)
- All other `dotnet build` / `dotnet publish` commands in the workflows
- The `gateway` and `web` CI jobs (Linux) that do not touch the native runner
- The `npm test` and node-runtime test suites
- The `HostStartup.Run` child-process execution logic itself (spawn, capture, bounding, deadline, cancellation) - the fix supplies its input, it does not alter it

## Hypothesized Root Cause

Based on the bug report and code analysis, the most likely issues are:

1. **Invocation sites omit the argument**: A caller (local script, developer command, or a workflow step variant) runs `dotnet run --project tests/native/NativeChecks.csproj -c Release` without appending `-- $nodeExe`, leaving `args` empty at the guard
   - Both repository workflows currently contain the correct suffix, so the defect reproduces from ad-hoc invocations or from a workflow/script variant that lost the suffix
   - The README documents the correct local command (line 140), but developers copying a shorter form hit the crash

2. **`$nodeExe` not forwarded across a boundary**: PowerShell variables do not survive across CI step boundaries; a step that resolves `$nodeExe` and a later step that uses it in `dotnet run` would expand to empty, dropping the argument
   - In `validate.yml` the resolution and invocation share one step (correct); in `release-windows.yml` they also share one step (correct) - a future refactor that splits them would reintroduce the bug

3. **Guard is not self-descriptive**: the bare exception string `Supply the Node.js executable for child-process checks.` does not show the expected command shape, so callers cannot self-correct; this is why the bug keeps recurring at new invocation sites
   - The guard also treats `args.Length > 1` (extra arguments) identically to `args.Length == 0`, which can mask what the caller actually passed

4. **Quoting/spacing on Windows**: a path with spaces passed unquoted after `--` could split into multiple arguments, making `args.Length > 1` and tripping the same guard even though the caller intended a single path
   - The workflows use `$nodeExe` unquoted; typical `C:\Program Files\nodejs\node.exe` paths contain a space, so this is a plausible recurrence path

## Correctness Properties

Property 1: Bug Condition - Node.exe Argument Supplied to Native Runner

_For any_ invocation of the native test runner where the bug condition holds (the resolved Node.js executable path is not forwarded to the `dotnet run` command line, so `args.Length != 1` at the `Program.cs` guard), the fixed system SHALL ensure the invocation site appends `-- $nodeExe` (the path resolved via `Get-Command node -CommandType Application`) so that the runner receives it as `args[0]`, proceeds past the guard, and executes all child-process checks (capture streams, output bounding, deadline, cancellation) without throwing; and where a caller still omits the argument, the runner SHALL emit an actionable error message containing the exact corrected command shape before exiting.

**Validates: Requirements 2.1, 2.2**

Property 2: Preservation - Correct Invocation Behavior Unchanged

_For any_ invocation where the bug condition does NOT hold (the Node.js executable path is already supplied as `args[0]`, or the command targets something other than the native test runner), the fixed system SHALL produce exactly the same behavior as the original: all non-child-process checks run first and pass, all child-process checks pass, `Native checks: {passed} passed.` is printed, the process exits with code 0, and the existing CI workflows' resolution (`$nodeExe` via `Get-Command`), validation (`Test-Path -LiteralPath`), and invocation (`-- $nodeExe`) pattern is preserved.

**Validates: Requirements 3.1, 3.2, 3.3**

## Fix Implementation

### Changes Required

Assuming our root cause analysis is correct:

**File**: `tests/native/Program.cs`

**Function**: top-level program (the argument guard at line 61)

**Specific Changes**:

1. **Make the guard self-descriptive**: Replace the bare `throw new Exception("Supply the Node.js executable for child-process checks.")` with a code path that prints the expected invocation to stderr, for example:
   - `Missing Node.js executable argument. Invoke as: dotnet run --project tests/native/NativeChecks.csproj -c Release -- (Get-Command node -CommandType Application).Source`
   - Exit via a non-zero return/exception so CI still fails loudly, but the message now tells the caller exactly what to do

2. **Preserve the arity check**: Keep `args.Length != 1` as the trigger (do not loosen it to `args.Length == 0`), so an over-quoted or multi-argument invocation is still rejected, but now with the descriptive message that includes the arguments actually received, which surfaces the space-in-path splitting case

3. **File**: `.github/workflows/validate.yml` (windows job, native checks step)

4. **Quoting hardening**: Change the invocation to quote the path: `dotnet run --project tests/native/NativeChecks.csproj -c Release -- "$nodeExe"` so a Node installation under `C:\Program Files\...` cannot split into multiple arguments; verify the existing `$nodeExe` resolution and `Test-Path` guard lines remain intact

5. **File**: `.github/workflows/release-windows.yml` (native checks step)

6. **Same quoting hardening**: Apply the identical `-- "$nodeExe"` change; confirm the resolution and `Test-Path` lines stay in the same step as the invocation (no cross-step variable forwarding)

7. **File**: `README.md` (local validation commands, around line 140)

8. **Document the argument as mandatory**: Ensure the documented local command keeps the `-- (Get-Command node -CommandType Application).Source` suffix and add a note that the suffix is required (the native runner exits with guidance if omitted)

9. **Verify all invocation sites**: Grep the repository for `NativeChecks.csproj` invocations and confirm every one appends the Node executable path; any new wrapper scripts found get the same suffix

## Testing Strategy

### Validation Approach

The testing strategy follows a two-phase approach: first, surface counterexamples that demonstrate the bug on unfixed code, then verify the fix works correctly and preserves existing behavior.

### Exploratory Bug Condition Checking

**Goal**: Surface counterexamples that demonstrate the bug BEFORE implementing the fix. Confirm or refute the root cause analysis. If we refute, we will need to re-hypothesize.

**Test Plan**: Run the native test runner from an invocation that omits `-- $nodeExe` and observe the crash; also grep all invocation sites to enumerate which ones omit the argument. Run these on the UNFIXED code to observe failures and understand the root cause.

**Test Cases**:
1. **Bare invocation**: `dotnet run --project tests/native/NativeChecks.csproj -c Release` (will fail on unfixed code with the bare exception, exit code 1)
2. **Empty $nodeExe**: resolve nothing (simulate `$nodeExe` empty) and run `dotnet run ... -- $nodeExe` (will fail on unfixed code: argument expands to nothing, `args.Length == 0`)
3. **Space-in-path invocation**: set `$nodeExe` to a quoted path containing a space and invoke unquoted (will fail on unfixed code: `args.Length > 1` or spawn failure)
4. **CI workflow inspection**: verify `validate.yml` and `release-windows.yml` native steps on unfixed code contain the resolution + suffix (expected to pass; if a step is missing the suffix, that is the confirmed counterexample)

**Expected Counterexamples**:
- `System.Exception: Supply the Node.js executable for child-process checks.` with exit code 1 after the non-child-process checks pass
- Possible causes: argument omitted at invocation site, `$nodeExe` empty at expansion, path with spaces split into multiple arguments, variable not forwarded across step boundary

### Fix Checking

**Goal**: Verify that for all inputs where the bug condition holds, the fixed function produces the expected behavior.

**Pseudocode:**
```
FOR ALL invocation WHERE isBugCondition(invocation) DO
  result := runNativeChecks_fixed(invocation)
  ASSERT result passesGuard
         AND (result.executesChildProcessChecks
              OR result.errorMessage contains corrected command shape)
END FOR
```

### Preservation Checking

**Goal**: Verify that for all inputs where the bug condition does NOT hold, the fixed function produces the same result as the original function.

**Pseudocode:**
```
FOR ALL invocation WHERE NOT isBugCondition(invocation) DO
  ASSERT runNativeChecks_original(invocation) = runNativeChecks_fixed(invocation)
END FOR
```

**Testing Approach**: Property-based testing is recommended for preservation checking because:
- It generates many test cases automatically across the input domain (various valid Node executable paths, quoted/unquoted, with/without spaces)
- It catches edge cases that manual unit tests might miss (unusual install locations, symlinked shims)
- It provides strong guarantees that behavior is unchanged for all non-buggy inputs

**Test Plan**: Observe behavior on UNFIXED code first for correct invocations (full suite passes, exit 0), then write tests capturing that behavior.

**Test Cases**:
1. **Correct invocation preservation**: Run with `-- "$nodeExe"` resolved from `Get-Command` on unfixed code (all checks pass, exit 0); after the fix, the same run must produce identical output and exit code
2. **Non-child-process checks preservation**: Confirm the pre-guard checks (origin, gateway, engine, failure parsing, ports, settings) produce identical PASS lines before and after the guard change
3. **Workflow structure preservation**: Diff the workflow YAML before/after to confirm only the quoting of `$nodeExe` changed (resolution, `Test-Path`, step layout, other jobs untouched)

### Unit Tests

- Argument handling: invoke the runner entry with zero arguments and one valid argument; assert the descriptive error appears for zero and the guard passes for one (zero-argument case requires the message to include the corrected command shape)
- Path with spaces: pass `args[0]` as a single quoted path containing a space; assert `args.Length == 1` and the child-process checks still spawn Node correctly
- Exit codes: zero-argument invocation exits non-zero; correct invocation (all checks pass) exits 0

### Property-Based Tests

- Generate random valid Node executable path strings (varying drive letters, directories with/without spaces, casing) and verify each is accepted as a single `args[0]` when quoted, and that the child-process spawn uses exactly that path
- Generate random invocation strings for `dotnet run` and verify: whenever the `-- <nodeExe>` suffix is present and resolvable, the runner passes the guard; whenever absent, the runner (fixed) produces the actionable error
- Generate random permutations of workflow step layouts (resolution and invocation in same vs. different steps) and verify the same-step layout always forwards the variable while the split-step layout is flagged by the descriptive error rather than a mystery crash

### Integration Tests

- Full CI simulation: run the `windows` job's step sequence locally (resolve `$nodeExe`, `Test-Path`, `dotnet run ... -- "$nodeExe"`) and assert `Native checks: N passed.` with exit 0
- Regression simulation: remove the `-- "$nodeExe"` suffix from the simulated step and assert the runner's new error message appears (not the bare exception) and the job fails with a non-zero exit
- Release workflow path: simulate the `release-windows.yml` native checks step with the quoted invocation and assert the same pass result as the validate workflow
