import { Failure } from "./Failure.ts";

interface CommandDiagnostics {
  readonly diagnostics: readonly string[];
}

export class CommandDiagnosticsFailure extends Failure<
  string,
  CommandDiagnostics
> {
  declare private readonly commandDiagnosticsBrand: never;

  public constructor(code: string, diagnostics: readonly string[]) {
    super(code, "检查失败", { diagnostics });
  }
}
