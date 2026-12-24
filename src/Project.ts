import { AsyncLocalStorage } from "node:async_hooks";
import { posix } from "node:path";
import { Option } from "effect";
import { Failure } from "./Failure.ts";
import type { SourceFragment, SourceRange } from "./source-text.ts";
import type { GherkinBlock } from "./ExecutableRequirements.ts";

export interface ArchitectureElement {
  readonly id: string;
  readonly parentId: Option.Option<string>;
  readonly purpose: string;
  readonly files: readonly string[];
}
export interface ArchitectureContainer extends ArchitectureElement {
  readonly sourceRelativePath: string;
}
export interface ArchitectureSpecificationLink {
  readonly source: string;
  readonly target: string;
}
export interface ArchitectureReviewLocation extends SourceRange {
  readonly key: string;
  readonly values: readonly string[];
}
export interface ArchitectureReviewTarget {
  readonly relativePath: string;
  readonly fragments: readonly SourceFragment[];
}
export interface ArchitectureDeclarations {
  readonly elements: readonly ArchitectureElement[];
  readonly containers: readonly ArchitectureContainer[];
  readonly edges: readonly ArchitectureSpecificationLink[];
  readonly specificationLinks: readonly ArchitectureSpecificationLink[];
  reviewTargets(): Promise<
    ReadonlyMap<string, readonly ArchitectureReviewTarget[]>
  >;
  reviewLocations(): ReadonlyMap<string, readonly ArchitectureReviewLocation[]>;
}
export interface ArchitectureSnapshot {
  readonly model: ArchitectureDeclarations;
  readonly files: readonly string[];
}
export interface TraceProject {
  architecture(
    repositoryFullPath: string,
    revision: Option.Option<string>,
  ): Promise<ArchitectureSnapshot>;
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
  async architecture() {
    return {
      files: [],
      model: {
        elements: [],
        containers: [],
        edges: [],
        specificationLinks: [],
        async reviewTargets() {
          return new Map();
        },
        reviewLocations() {
          return new Map();
        },
      },
    };
  },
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
export function matchesFile(relativePath: string, pattern: string): boolean {
  return pattern.endsWith("/")
    ? relativePath.startsWith(pattern)
    : posix.matchesGlob(relativePath, pattern);
}
export class ArchitectureReachability {
  private readonly successors: Map<string, Set<string>> = new Map();

  public connect(source: string, target: string): void {
    const targets: Option.Option<Set<string>> = Option.fromUndefinedOr(
      this.successors.get(source),
    );
    if (Option.isSome(targets)) targets.value.add(target);
    else this.successors.set(source, new Set([target]));
  }

  public expand(seeds: ReadonlySet<string>): Set<string> {
    const reachable: Set<string> = new Set(seeds);
    const pending: string[] = [...seeds];
    for (let cursor: number = 0; cursor < pending.length; cursor += 1) {
      const source: string = Option.getOrThrowWith(
        Option.fromUndefinedOr(pending[cursor]),
        (): Error =>
          new Failure("derive-rules", "架构图队列缺少节点: " + String(cursor), {
            cursor,
          }),
      );
      const targets: Option.Option<Set<string>> = Option.fromUndefinedOr(
        this.successors.get(source),
      );
      if (Option.isNone(targets)) continue;
      for (const target of targets.value) {
        if (reachable.has(target)) continue;
        reachable.add(target);
        pending.push(target);
      }
    }
    return reachable;
  }
}
