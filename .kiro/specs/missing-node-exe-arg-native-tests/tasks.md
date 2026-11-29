# Implementation Plan

- [x] 1. Write bug condition exploration test
  - **Property 1: Bug Condition** - Node.exe Argument Missing from Native Runner Invocation
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Surface counterexamples that demonstrate the bug exists
  - **Scoped PBT Approach**: For deterministic bugs, scope the property to the concrete failing case: invoking the native test runner without `-- $nodeExe` (zero-argument invocation)
  - Run `dotnet run --project tests/native/NativeChecks.csproj -c Release` (no `-- $nodeExe` suffix) and assert that the fixed runner emits an actionable error message containing the corrected command shape (from Bug Condition in design: `isBugCondition` where `args.Length != 1`) rather than the bare exception
  - The test assertion should match the Expected Behavior Properties from design: the fixed runner prints the corrected invocation to stderr and exits non-zero; the unfixed runner throws `System.Exception: Supply the Node.js executable for child-process checks.`
  - Run test on UNFIXED code
  - **EXPECTED OUTCOME**: Test FAILS (this is correct - it proves the bug exists; the bare exception message does not contain the corrected command shape)
  - Document counterexamples found (e.g., "exit code 1, message is 'Supply the Node.js executable for child-process checks.' with no command guidance")
  - Mark task complete when test is written, run, and failure is documented
  - _Requirements: 1.1, 1.2_

- [x] 2. Write preservation property tests (BEFORE implementing fix)
  - **Property 2: Preservation** - Correct Invocation Behavior Unchanged
  - **IMPORTANT**: Follow observation-first methodology
  - Observe: on UNFIXED code, run `$nodeExe = (Get-Command node -CommandType Application).Source; dotnet run --project tests/native/NativeChecks.csproj -c Release -- $nodeExe` and record actual output (e.g., all non-child-process check PASS lines, child-process check PASS lines, `Native checks: N passed.`, exit code 0)
  - Observe: confirm non-child-process checks (origin validation, gateway separation, engine authentication, failure message parsing, port checks, settings persistence) all appear in output before child-process checks
  - Write property-based tests (from Preservation Requirements in design): for all valid Node.js executable paths passed as `args[0]` - including paths with spaces when quoted - the runner completes with exit code 0 and prints `Native checks: {passed} passed.`
  - Write a property test: for all YAML workflow invocations that already include `-- $nodeExe`, the resolution step (`Get-Command`), validation step (`Test-Path -LiteralPath`), and invocation step are present and in the same step block
  - Verify tests PASS on UNFIXED code (baseline behavior confirmed)
  - _Requirements: 3.1, 3.2, 3.3_

- [x] 3. Fix for missing Node.js executable argument in native test runner invocation

  - [x] 3.1 Improve `Program.cs` argument guard to emit actionable error message
    - Open `tests/native/Program.cs` and locate the guard at line 61 (`args.Length != 1`)
    - Replace the bare `throw new Exception("Supply the Node.js executable for child-process checks.")` with a code path that writes a self-descriptive message to stderr including: the number of arguments actually received, the expected invocation shape (`dotnet run --project tests/native/NativeChecks.csproj -c Release -- (Get-Command node -CommandType Application).Source`), and a note that `$nodeExe` must be resolved and forwarded in the same step
    - Keep `args.Length != 1` as the trigger (do not loosen to `args.Length == 0`) so over-quoted or multi-argument invocations are also caught and the message surfaces the space-in-path splitting case
    - Exit via `Environment.Exit(1)` (or equivalent non-zero return) so CI still fails loudly
    - _Bug_Condition: isBugCondition(invocation) where invocation.commandLine targets NativeChecks.csproj AND NOT invocation.forwardedToRunner (args.Length != 1 at Program.cs line 61)_
    - _Expected_Behavior: runner prints corrected command shape to stderr and exits non-zero; with args[0] valid, runner proceeds past guard and executes all child-process checks_
    - _Preservation: non-child-process checks run first in same order; correct invocations continue to pass with exit code 0 and "Native checks: N passed." output_
    - _Requirements: 2.1, 2.2, 3.1, 3.2_

  - [x] 3.2 Apply quoting hardening to `.github/workflows/validate.yml`
    - Locate the Windows native checks step in `.github/workflows/validate.yml`
    - Change the `dotnet run` invocation from `-- $nodeExe` to `-- "$nodeExe"` so that a Node.js installation path containing spaces (e.g., `C:\Program Files\nodejs\node.exe`) is passed as a single argument rather than splitting into multiple arguments
    - Verify the existing `$nodeExe` resolution line (`$nodeExe = (Get-Command node -CommandType Application).Source`) and `Test-Path -LiteralPath $nodeExe` guard remain intact and in the same step as the invocation
    - _Bug_Condition: space-in-path case where unquoted $nodeExe splits into args.Length > 1_
    - _Preservation: resolution, Test-Path guard, and invocation remain in the same step block; no cross-step variable forwarding introduced_
    - _Requirements: 2.1, 3.3_

  - [x] 3.3 Apply quoting hardening to `.github/workflows/release-windows.yml`
    - Locate the native checks step in `.github/workflows/release-windows.yml`
    - Apply the identical change: `-- $nodeExe` → `-- "$nodeExe"`
    - Confirm the `$nodeExe` resolution and `Test-Path` lines remain in the same step as the `dotnet run` invocation (no cross-step variable forwarding)
    - _Bug_Condition: same space-in-path splitting risk as validate.yml_
    - _Preservation: CI workflow structure unchanged; only quoting of $nodeExe argument modified_
    - _Requirements: 2.1, 3.3_

  - [x] 3.4 Update `README.md` local validation command
    - Locate the documented local native-checks command (around line 140)
    - Ensure the documented command includes the mandatory `-- (Get-Command node -CommandType Application).Source` suffix
    - Add a brief note that the suffix is required and the runner will emit an actionable message if omitted
    - _Preservation: README command accuracy preserved; no other sections modified_
    - _Requirements: 2.1, 2.2_

  - [x] 3.5 Grep repository for all `NativeChecks.csproj` invocation sites and confirm coverage
    - Search the entire repository for any occurrence of `NativeChecks.csproj` in scripts, Makefiles, documentation, or other workflow files
    - Verify every invocation site appends a Node.js executable argument (quoted); apply the same `-- "$nodeExe"` fix to any site found that omits it
    - _Requirements: 2.1_

  - [x] 3.6 Verify bug condition exploration test now passes
    - **Property 1: Expected Behavior** - Node.exe Argument Missing from Native Runner Invocation
    - **IMPORTANT**: Re-run the SAME test from task 1 - do NOT write a new test
    - The test from task 1 encodes the expected behavior (actionable error message with corrected command shape)
    - Run bug condition exploration test from step 1 against fixed code
    - **EXPECTED OUTCOME**: Test PASSES (confirms the guard now emits the corrected command shape instead of a bare exception, so a caller without the argument receives actionable guidance)
    - _Requirements: 2.1, 2.2_

  - [x] 3.7 Verify preservation tests still pass
    - **Property 2: Preservation** - Correct Invocation Behavior Unchanged
    - **IMPORTANT**: Re-run the SAME tests from task 2 - do NOT write new tests
    - Run preservation property tests from step 2 against fixed code
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions: correct invocations still produce exit code 0 and full check output; workflow YAML structure unchanged except for `"$nodeExe"` quoting)
    - Confirm all tests still pass after fix (no regressions)

- [x] 4. Checkpoint - Ensure all tests pass
  - Re-run both the bug condition exploration test and the preservation property tests
  - Confirm exit codes: zero-argument invocation → non-zero with actionable message; correct invocation → 0 with `Native checks: N passed.`
  - Confirm quoting change is in both `.github/workflows/validate.yml` and `.github/workflows/release-windows.yml`
  - Confirm `README.md` documents the mandatory suffix
  - Ensure all tests pass; ask the user if questions arise
