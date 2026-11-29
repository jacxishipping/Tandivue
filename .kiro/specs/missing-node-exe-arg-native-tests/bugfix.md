# Bugfix Requirements Document

## Introduction

The native C# test runner (`tests/native/Program.cs`) crashes immediately with an unhandled exception when it is not given the Node.js executable path as a command-line argument. The CI scripts resolve the Node.js executable path with PowerShell (`$nodeExe = (Get-Command node ...).Source`) but fail to forward that value to the `dotnet run` invocation, so `args.Length` is 0 instead of 1 and the program throws before any child-process checks can run.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the CI script invokes `dotnet run --project tests/native/NativeChecks.csproj -c Release` without appending `-- $nodeExe` THEN the system throws `System.Exception: Supply the Node.js executable for child-process checks.` and exits with code 1

1.2 WHEN `args.Length` is not equal to 1 at the guard check in `Program.cs` line 61 THEN the system aborts all subsequent child-process tests (capture streams, output bounding, deadline, cancellation) without executing them

### Expected Behavior (Correct)

2.1 WHEN the CI script invokes `dotnet run --project tests/native/NativeChecks.csproj -c Release` THEN the system SHALL append `-- $nodeExe` so that the resolved Node.js executable path is passed as `args[0]` to the C# program

2.2 WHEN `args[0]` contains the Node.js executable path THEN the system SHALL proceed past the guard check and execute all child-process checks without throwing

### Unchanged Behavior (Regression Prevention)

3.1 WHEN the Node.js executable path is supplied as `args[0]` THEN the system SHALL CONTINUE TO run the full suite of non-child-process checks (origin validation, engine authentication, failure message parsing, port checks, settings persistence) before reaching the child-process section

3.2 WHEN the native test suite completes with all checks passing THEN the system SHALL CONTINUE TO exit with code 0 so that the CI job succeeds

3.3 WHEN `$nodeExe` resolves to a valid path and `Test-Path` confirms it exists THEN the system SHALL CONTINUE TO validate the path before passing it to `dotnet run`, preserving the existing guard against a missing Node.js installation
