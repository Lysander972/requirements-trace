import { Failure } from "./Failure.ts";
import { join } from "node:path";
import { Graph, alg } from "@dagrejs/graphlib";
import { cruise } from "dependency-cruiser";
import extractTSConfig from "dependency-cruiser/config-utl/extract-ts-config";
import { Option } from "effect";
import { ArchitectureFiles } from "./ArchitectureFiles.ts";
import {
  ArchitectureEdgeKind,
  ArchitecturePurpose,
} from "./ArchitectureRules.ts";
import { WorkspaceFiles } from "./WorkspaceFiles.ts";
import { ArchitectureSolver } from "./ArchitectureSolver.ts";
import type {
  ICruiseOptions,
  ICruiseResult,
  IReporterOutput,
} from "dependency-cruiser";
import type {
  ArchitectureContainer,
  ArchitectureDeclarations,
  ArchitectureElement,
} from "./ArchitectureRules.ts";
import type { ReadonlyDeep } from "type-fest";

interface FileEdgeCounts {
  internalFileEdges: number;
  outgoingFileEdges: number;
}

interface ComponentMetrics extends Readonly<FileEdgeCounts> {
  readonly id: string;
  readonly depth: number;
  readonly children: readonly string[];
  readonly fanIn: readonly string[];
  readonly fanOut: readonly string[];
}

/** @anchor architecture-model */
export class CheckArchitecture {
  private constructor() {}

  /**
   * @anchor architecture-dependencies
   * @throws {Failure<"check-architecture", {}>} 架构扫描范围没有 TS 源码或依赖检查未返回对象。
   * @throws {Failure<"check-architecture", { relativePath: string; }>} 源码必须且只能属于一个架构容器。
   */
  public static async run(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    repositoryFullPath: string,
    workspaceFiles: readonly string[],
    printMetrics: boolean = false,
    printSolution: boolean = false,
    solverRoot: Option.Option<string> = Option.none(),
  ): Promise<number> {
    const relativeFiles: readonly string[] = WorkspaceFiles.domainTypeScript(
      model,
      workspaceFiles,
    );
    const missingTargetDeclarations: readonly string[] =
      model.containers.flatMap(
        (container: ReadonlyDeep<ArchitectureContainer>): string[] =>
          container.files
            .filter(
              (declaration: string): boolean =>
                !workspaceFiles.some((file: string): boolean =>
                  ArchitectureFiles.matches(file, declaration),
                ),
            )
            .map(
              (declaration: string): string =>
                `${container.id}: 目标源码声明未命中实际文件: ${declaration}`,
            ),
      );
    for (const violation of missingTargetDeclarations)
      process.stderr.write(violation + "\n");
    // Declaration bundles can expose ambient modules through triple-slash
    // references. Keep ownership for all declarations and follow imported types
    // from implementation modules instead of treating every .d.ts as an entry.
    const inputs = relativeFiles.filter((file) => !file.endsWith(".d.ts"));
    if (inputs.length === 0) {
      throw new Failure("check-architecture", "架构扫描范围没有 TS 源码", {});
    }
    const ownerOf: Map<string, string> = CheckArchitecture.ownerOf(
      model,
      relativeFiles,
    );
    const tsConfigFullPath: string = join(repositoryFullPath, "tsconfig.json");
    const { output, exitCode }: IReporterOutput = await cruise(
      inputs,
      {
        baseDir: repositoryFullPath,
        ruleSet: { forbidden: model.dependencyRules() },
        validate: true,
        doNotFollow: {
          path: "(^|/)node_modules/",
          dependencyTypes: [
            "npm",
            "core",
            "npm-dev",
            "npm-optional",
            "npm-peer",
          ],
        },
        tsConfig: { fileName: tsConfigFullPath },
        tsPreCompilationDeps: true,
      } satisfies Omit<ICruiseOptions, "outputType">,
      {
        exportsFields: ["exports"],
        conditionNames: ["import", "node", "default"],
      },
      { tsConfig: extractTSConfig(tsConfigFullPath) },
    );
    if (typeof output === "string")
      throw new Failure("check-architecture", "依赖检查必须返回原生对象", {});
    for (const violation of output.summary.violations) {
      process.stderr.write(
        `${violation.rule.name}: ${violation.from} -> ${violation.to}\n`,
      );
    }
    const fileEdges: Graph<string, string, string> =
      CheckArchitecture.fileEdges(ownerOf, output);
    const edges: Graph<string, string, string> = CheckArchitecture.realEdges(
      ownerOf,
      fileEdges,
    );
    const violations: readonly string[] = [
      ...CheckArchitecture.alignmentViolations(model, edges),
      ...CheckArchitecture.componentViolations(
        model,
        edges,
        ownerOf,
        fileEdges,
        printMetrics,
        printSolution,
        solverRoot,
      ),
    ];
    for (const line of violations) {
      process.stderr.write(line + "\n");
    }
    return output.summary.violations.length > 0 ||
      exitCode !== 0 ||
      missingTargetDeclarations.length > 0 ||
      violations.length > 0
      ? 1
      : 0;
  }

  /**
   * @anchor architecture-dependencies
   * @throws {Failure<"check-architecture", { relativePath: string; }>} 源码必须且只能属于一个架构容器。
   */
  private static ownerOf(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    relativeFiles: readonly string[],
  ): Map<string, string> {
    const ownerOf: Map<string, string> = new Map<string, string>();
    for (const relativePath of relativeFiles) {
      const owners: readonly ReadonlyDeep<ArchitectureContainer>[] =
        model.containers.filter(
          (container: ReadonlyDeep<ArchitectureContainer>): boolean =>
            container.files.some((fileRelativePath: string): boolean =>
              ArchitectureFiles.matches(relativePath, fileRelativePath),
            ),
        );
      if (owners.length !== 1) {
        throw new Failure(
          "check-architecture",
          `${relativePath}: 必须且只能属于一个架构容器`,
          {
            relativePath,
          },
        );
      }
      ownerOf.set(
        relativePath,
        Option.getOrThrow(Option.fromNullishOr(owners[0])).id,
      );
    }
    return ownerOf;
  }

  private static fileEdges(
    ownerOf: ReadonlyMap<string, string>,
    output: ReadonlyDeep<ICruiseResult>,
  ): Graph<string, string, string> {
    const edges: Graph<string, string, string> = new Graph({ directed: true });
    for (const { source, dependencies } of output.modules) {
      if (!ownerOf.has(source)) continue;
      for (const { resolved } of dependencies)
        if (source !== resolved && ownerOf.has(resolved))
          edges.setEdge(source, resolved);
    }
    return edges;
  }

  /** @anchor edge-alignment */
  private static realEdges(
    ownerOf: ReadonlyMap<string, string>,
    fileEdges: Graph<string, string, string>,
  ): Graph<string, string, string> {
    const edges: Graph<string, string, string> = new Graph({ directed: true });
    for (const { v, w } of fileEdges.edges()) {
      const from: string = Option.getOrThrow(
        Option.fromUndefinedOr(ownerOf.get(v)),
      );
      const to: string = Option.getOrThrow(
        Option.fromUndefinedOr(ownerOf.get(w)),
      );
      if (from !== to) edges.setEdge(from, to);
    }
    return edges;
  }

  /** @anchor edge-alignment */
  private static alignmentViolations(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    realEdges: Graph<string, string, string>,
  ): readonly string[] {
    const containerIds: ReadonlySet<string> = new Set(
      model.containers.map(
        (container: ReadonlyDeep<ArchitectureContainer>): string =>
          container.id,
      ),
    );
    const violations: string[] = [];
    for (const edge of model.edges) {
      if (!containerIds.has(edge.source) || !containerIds.has(edge.target))
        continue;
      const pair: string = `${edge.source}->${edge.target}`;
      if (
        edge.kind !== ArchitectureEdgeKind.Runtime &&
        !realEdges.hasEdge(edge.source, edge.target)
      )
        violations.push(
          `${pair}: 声明依赖边缺少真实代码依赖；pending 不能豁免缺失实现`,
        );
      if (
        edge.kind === ArchitectureEdgeKind.Runtime &&
        realEdges.hasEdge(edge.source, edge.target)
      )
        violations.push(`${pair}: 已有静态依赖，runtime 交互形式与源码不一致`);
    }
    return violations;
  }

  /**
   * @fallback 首次发现父组件时还没有已登记的子组件。
   */
  private static componentMetrics(
    levels: ReadonlyMap<number, Graph<string, string, string>>,
    paths: ReadonlyMap<string, readonly string[]>,
    counts: ReadonlyMap<string, FileEdgeCounts>,
  ): readonly ComponentMetrics[] {
    const components: Map<string, number> = new Map();
    const children: Map<string, Set<string>> = new Map();
    for (const path of paths.values()) {
      for (const [depth, id] of path.entries()) {
        components.set(id, depth);
        if (depth === 0) continue;
        const parent: string = Option.getOrThrow(
          Option.fromUndefinedOr(path[depth - 1]),
        );
        // @fallback 每个父组件首次出现时没有已登记的子组件。
        const siblings: Set<string> = children.get(parent) ?? new Set();
        siblings.add(id);
        children.set(parent, siblings);
      }
    }
    return [...components]
      .sort(([a]: [string, number], [b]: [string, number]): number =>
        a.localeCompare(b, "en"),
      )
      .map(([id, depth]: [string, number]): ComponentMetrics => {
        const level: Graph<string, string, string> = Option.getOrThrow(
          Option.fromUndefinedOr(levels.get(depth)),
        );
        return {
          id,
          depth,
          children: [
            ...Option.getOrElse(
              Option.fromUndefinedOr(children.get(id)),
              (): Set<string> => new Set(),
            ),
          ].sort(),
          ...Option.getOrElse(
            Option.fromUndefinedOr(counts.get(id)),
            (): FileEdgeCounts => ({
              internalFileEdges: 0,
              outgoingFileEdges: 0,
            }),
          ),
          fanIn: Option.getOrThrow(
            Option.fromUndefinedOr(level.predecessors(id)),
          ).sort(),
          fanOut: Option.getOrThrow(
            Option.fromUndefinedOr(level.successors(id)),
          ).sort(),
        };
      });
  }

  private static requireBudget(
    component: ComponentMetrics,
    model: ReadonlyDeep<ArchitectureDeclarations>,
    addViolation: (value: string) => void,
  ): void {
    const { id, depth, children, fanIn, fanOut }: ComponentMetrics = component;
    if (
      Option.isSome(model.componentDependencyLimit) &&
      fanOut.length > model.componentDependencyLimit.value
    )
      addViolation(
        `component-dependency-budget: ${id} 对外依赖 ${String(fanOut.length)} 条，上限 ${String(model.componentDependencyLimit.value)}：${fanOut.join("、")}`,
      );
    if (
      Option.isSome(model.componentFanInLimit) &&
      fanOut.length > 0 &&
      fanIn.length > model.componentFanInLimit.value
    )
      addViolation(
        `component-fan-in-budget: ${id} 被 ${String(fanIn.length)} 个组件依赖，上限 ${String(model.componentFanInLimit.value)}：${fanIn.join("、")}`,
      );
    if (
      Option.isSome(model.componentWidthLimit) &&
      children.length > model.componentWidthLimit.value
    )
      addViolation(
        `component-width-budget: ${id} 有 ${String(children.length)} 个直属分支，上限 ${String(model.componentWidthLimit.value)}：${children.join("、")}`,
      );
    if (
      Option.isSome(model.componentDepthLimit) &&
      depth > model.componentDepthLimit.value
    )
      addViolation(
        `component-depth-budget: ${id} 深度 ${String(depth)}，上限 ${String(model.componentDepthLimit.value)}`,
      );
  }

  /**
   * @fallback 首次遇到某个深度时创建该层的有向图。
   */
  private static dependencyLevels(
    edges: Graph<string, string, string>,
    paths: ReadonlyMap<string, readonly string[]>,
  ): ReadonlyMap<number, Graph<string, string, string>> {
    const levels: Map<number, Graph<string, string, string>> = new Map();
    for (const path of paths.values()) {
      for (const [depth, component] of path.entries()) {
        const level: Graph<string, string, string> =
          levels.get(depth) ?? new Graph({ directed: true });
        levels.set(depth, level);
        level.setNode(component);
      }
    }
    for (const edge of edges.edges()) {
      const from: Option.Option<readonly string[]> = Option.fromUndefinedOr(
        paths.get(edge.v),
      );
      const to: Option.Option<readonly string[]> = Option.fromUndefinedOr(
        paths.get(edge.w),
      );
      if (Option.isNone(from) || Option.isNone(to)) continue;
      for (const [depth, level] of levels) {
        const component: string = Option.getOrThrow(
          Option.fromUndefinedOr(
            from.value.at(Math.min(depth, from.value.length - 1)),
          ),
        );
        const target: string = Option.getOrThrow(
          Option.fromUndefinedOr(
            to.value.at(Math.min(depth, to.value.length - 1)),
          ),
        );
        if (component === target) continue;
        level.setEdge(component, target);
      }
    }
    return levels;
  }

  private static componentViolations(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    edges: Graph<string, string, string>,
    ownerOf: ReadonlyMap<string, string>,
    fileEdges: Graph<string, string, string>,
    printMetrics: boolean,
    printSolution: boolean,
    solverRoot: Option.Option<string>,
  ): readonly string[] {
    const elements: ReadonlyMap<
      string,
      ReadonlyDeep<ArchitectureElement>
    > = ArchitectureFiles.indexElements(model.elements);
    const paths: Map<string, readonly string[]> = new Map();
    for (const { id } of model.containers) {
      let element: ReadonlyDeep<ArchitectureElement> = Option.getOrThrow(
        Option.fromUndefinedOr(elements.get(id)),
      );
      if (element.purpose === ArchitecturePurpose.Test) continue;
      const path: string[] = [id];
      while (Option.isSome(element.parentId)) {
        element = Option.getOrThrow(
          Option.fromUndefinedOr(elements.get(element.parentId.value)),
        );
        path.push(element.id);
      }
      paths.set(id, path.reverse());
    }
    const levels: ReadonlyMap<
      number,
      Graph<string, string, string>
    > = CheckArchitecture.dependencyLevels(edges, paths);
    const metrics: readonly ComponentMetrics[] =
      CheckArchitecture.componentMetrics(
        levels,
        paths,
        printMetrics
          ? CheckArchitecture.countFileEdges(ownerOf, fileEdges, paths)
          : new Map(),
      );
    if (printMetrics)
      process.stdout.write(JSON.stringify(metrics, null, 2) + "\n");
    const fileCycles: readonly string[] = alg
      .findCycles(edges)
      .map(
        (cycle: readonly string[]): string =>
          `component-dependency-cycle: ${cycle.toSorted().join("、")}`,
      );
    const violations: string[] = [
      ...CheckArchitecture.projectionViolations(
        model,
        levels,
        metrics,
        fileCycles,
      ),
    ];
    if (
      Option.isNone(solverRoot) ||
      ![...paths.values()].some(
        (path: readonly string[]): boolean => path[0] === solverRoot.value,
      )
    )
      return violations;

    const results: ReturnType<typeof ArchitectureSolver.compare> =
      ArchitectureSolver.compare({
        root: solverRoot.value,
        paths,
        ownerOf,
        fileEdges,
        limits: {
          fanIn: Option.getOrThrow(
            Option.fromUndefinedOr(
              Option.getOrThrow(model.componentFanInLimit),
            ),
          ),
          fanOut: Option.getOrThrow(
            Option.fromUndefinedOr(
              Option.getOrThrow(model.componentDependencyLimit),
            ),
          ),
        },
        validate: (
          candidate: ReadonlyMap<string, readonly string[]>,
        ): readonly string[] => {
          const projected: ReadonlyMap<
            number,
            Graph<string, string, string>
          > = CheckArchitecture.dependencyLevels(edges, candidate);
          const components: readonly ComponentMetrics[] =
            CheckArchitecture.componentMetrics(projected, candidate, new Map());
          return [
            ...CheckArchitecture.projectionViolations(
              model,
              projected,
              components,
              fileCycles,
            ),
          ];
        },
      });
    if (printSolution) {
      process.stdout.write(
        JSON.stringify(
          {
            maximumGap: ArchitectureSolver.maximumGap,
            resolutions: ArchitectureSolver.resolutions,
            comparisons: results,
          },
          null,
          2,
        ) + "\n",
      );
    }
    for (const { parent, current, best, gap } of results)
      if (gap > ArchitectureSolver.maximumGap)
        violations.push(
          `architecture-score-gap: ${parent} 当前 ${current.points.toFixed(2)}，候选最佳 ${best.points.toFixed(2)}，分差 ${gap.toFixed(2)}，上限 ${String(ArchitectureSolver.maximumGap)}`,
        );
    return violations;
  }

  private static projectionViolations(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    levels: ReadonlyMap<number, Graph<string, string, string>>,
    metrics: readonly ComponentMetrics[],
    fileCycles: readonly string[],
  ): ReadonlySet<string> {
    const violations: Set<string> = new Set(fileCycles);
    for (const level of levels.values()) {
      for (const cycle of alg.findCycles(level)) {
        violations.add(
          `component-dependency-cycle: ${cycle.toSorted().join("、")}`,
        );
      }
    }
    for (const component of metrics)
      CheckArchitecture.requireBudget(
        component,
        model,
        violations.add.bind(violations),
      );
    return violations;
  }
  /**
   * @fallback 组件首次遇到文件边时从零累加内外依赖。
   */
  private static countFileEdges(
    ownerOf: ReadonlyMap<string, string>,
    fileEdges: Graph<string, string, string>,
    paths: ReadonlyMap<string, readonly string[]>,
  ): ReadonlyMap<string, FileEdgeCounts> {
    const counts: Map<string, FileEdgeCounts> = new Map();
    for (const { v, w } of fileEdges.edges()) {
      const sourceOwner: string = Option.getOrThrow(
        Option.fromUndefinedOr(ownerOf.get(v)),
      );
      const targetOwner: string = Option.getOrThrow(
        Option.fromUndefinedOr(ownerOf.get(w)),
      );
      const source: Option.Option<readonly string[]> = Option.fromUndefinedOr(
        paths.get(sourceOwner),
      );
      const target: Option.Option<readonly string[]> = Option.fromUndefinedOr(
        paths.get(targetOwner),
      );
      if (Option.isNone(source) || Option.isNone(target)) continue;
      for (const id of source.value) {
        // @fallback 组件首次遇到文件依赖时从零计数。
        const count: FileEdgeCounts = counts.get(id) ?? {
          internalFileEdges: 0,
          outgoingFileEdges: 0,
        };
        if (target.value.includes(id)) count.internalFileEdges++;
        else count.outgoingFileEdges++;
        counts.set(id, count);
      }
    }
    return counts;
  }
}
