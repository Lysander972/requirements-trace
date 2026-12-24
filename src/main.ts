#!/usr/bin/env node
import { RequirementsCli } from "./RequirementsCli.ts";
import { CommandDiagnosticsFailure } from "./CommandDiagnosticsFailure.ts";
try {
  process.exitCode = await RequirementsCli.run(
    process.cwd(),
    process.argv.slice(2),
  );
} catch (error) {
  console.error(
    error instanceof CommandDiagnosticsFailure
      ? error.details.diagnostics.join("\n")
      : error,
  );
  process.exitCode = 1;
}
