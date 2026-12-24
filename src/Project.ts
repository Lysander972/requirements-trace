import { AsyncLocalStorage } from "node:async_hooks";
import type { GherkinBlock } from "./ExecutableRequirements.ts";

export interface TraceProject {
  glossary(
    repositoryFullPath: string,
    documents: readonly string[],
  ): readonly string[];
  execute(
    repositoryFullPath: string,
    blocks: readonly GherkinBlock[],
  ): Promise<number>;
}
const scope = new AsyncLocalStorage<TraceProject>();
export function withProject<T>(host: TraceProject, operation: () => T): T {
  return scope.run(host, operation);
}
const standalone: TraceProject = {
  glossary() {
    return [];
  },
  async execute(repositoryFullPath, blocks) {
    const { pathToFileURL } = await import("node:url");
    const { resolve } = await import("node:path");
    const { ExecutableRequirements } =
      await import("./ExecutableRequirements.ts");
    const steps = await import(
      pathToFileURL(resolve(repositoryFullPath, "requirements/steps.mjs")).href
    );
    return ExecutableRequirements.execute(
      repositoryFullPath,
      blocks,
      steps.register,
    );
  },
};
export function project(): TraceProject {
  return scope.getStore() ?? standalone;
}
