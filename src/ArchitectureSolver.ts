import { Graph } from "@dagrejs/graphlib";
import { Option, Record as EffectRecord } from "effect";
import { DirectedGraph } from "graphology";
import louvain from "graphology-communities-louvain";
import type { LouvainOptions } from "graphology-communities-louvain";
import { z } from "zod";

interface EdgeWeight {
  weight: number;
}

interface Area {
  readonly groups: Map<string, string[]>;
}

interface DependencyModel {
  readonly network: DirectedGraph<Record<string, never>, EdgeWeight>;
  readonly files: ReadonlyMap<string, number>;
  readonly membership: ReadonlyMap<string, string>;
}

interface CandidateProjection {
  readonly paths: ReadonlyMap<string, readonly string[]>;
  readonly membership: ReadonlyMap<string, string>;
}

interface CommunityDetection {
  (
    network: DirectedGraph<Record<string, never>, EdgeWeight>,
    options: LouvainOptions,
  ): Readonly<Record<string, number>>;
}

interface ModuleMetrics {
  readonly components: readonly string[];
  files: number;
  internal: number;
  incoming: number;
  outgoing: number;
  fanIn: number;
  fanOut: number;
}

interface Score {
  readonly points: number;
  readonly cohesion: number;
  readonly balance: number;
  readonly fanIn: number;
  readonly fanOut: number;
  readonly modules: Readonly<Record<string, ModuleMetrics>>;
}

interface Comparison {
  readonly parent: string;
  readonly current: Score;
  readonly best: Score;
  readonly gap: number;
  readonly candidates: number;
  readonly rejected: readonly RejectedCandidate[];
}

interface RejectedCandidate {
  readonly modules: Readonly<Record<string, readonly string[]>>;
  readonly violations: readonly string[];
}

interface CouplingLimits {
  readonly fanIn: number;
  readonly fanOut: number;
}

interface ArchitectureSearch {
  readonly root: string;
  readonly paths: ReadonlyMap<string, readonly string[]>;
  readonly ownerOf: ReadonlyMap<string, string>;
  readonly fileEdges: Graph<string, string, string>;
  readonly limits: CouplingLimits;
  readonly validate: (
    paths: ReadonlyMap<string, readonly string[]>,
  ) => readonly string[];
}

/** @anchor architecture-solver */
export class ArchitectureSolver {
  // NodeNext 把上游的 CommonJS 默认导出声明解析为命名空间。
  private static readonly detector: CommunityDetection = z
    .custom<CommunityDetection>(
      (
        value: Parameters<NonNullable<Parameters<typeof z.custom>[0]>>[0],
      ): boolean => typeof value === "function",
    )
    .parse(louvain);
  private static readonly partition: z.ZodRecord<z.ZodString, z.ZodNumber> =
    z.record(z.string(), z.number());
  public static readonly maximumGap: number = 5;
  public static readonly resolutions: readonly number[] = [
    0.5, 0.75, 1, 1.5, 2, 3, 5,
  ];
  private constructor() {}

  /**
   * @anchor architecture-solver
   * @fallback 首次发现的父组件尚无成员组。
   * @fallback 首次发现的分支尚无成员。
   */
  public static compare(search: ArchitectureSearch): readonly Comparison[] {
    const areas: Map<string, Area> = new Map();
    for (const [owner, path] of search.paths) {
      if (path[0] !== search.root) continue;
      for (let depth: number = 0; depth < path.length - 1; depth++) {
        const parent: string = Option.getOrThrow(
          Option.fromUndefinedOr(path[depth]),
        );
        const child: string = Option.getOrThrow(
          Option.fromUndefinedOr(path[depth + 1]),
        );
        // @fallback 首次发现的父组件和分支没有成员记录。
        const area: Area = areas.get(parent) ?? {
          groups: new Map<string, string[]>(),
        };
        const { groups }: Area = area;
        const members: string[] = groups.get(child) ?? [];
        members.push(owner);
        groups.set(child, members);
        areas.set(parent, area);
      }
    }
    return [...areas.keys()]
      .sort((a: string, b: string): number => a.localeCompare(b, "en"))
      .flatMap((parent: string): readonly Comparison[] => {
        const { groups: current }: Area = Option.getOrThrow(
          Option.fromUndefinedOr(areas.get(parent)),
        );
        if (current.size < 2) return [];
        return [ArchitectureSolver.solve(parent, current, search)];
      });
  }

  private static solve(
    parent: string,
    currentGroups: ReadonlyMap<string, readonly string[]>,
    { paths, ownerOf, fileEdges, limits, validate }: ArchitectureSearch,
  ): Comparison {
    const graph: DependencyModel = ArchitectureSolver.model(
      currentGroups,
      ownerOf,
      fileEdges,
    );
    const current: Score = ArchitectureSolver.score(
      currentGroups,
      graph.membership,
      graph,
      limits,
    );
    let best: Score = current;
    const rejected: RejectedCandidate[] = [];
    const seen: Set<string> = new Set([
      ArchitectureSolver.partitionKey(currentGroups),
    ]);
    for (const groups of ArchitectureSolver.candidates(parent, graph.network)) {
      const key: string = ArchitectureSolver.partitionKey(groups);
      if (seen.has(key)) continue;
      seen.add(key);
      const candidate: CandidateProjection = ArchitectureSolver.project(
        parent,
        groups,
        paths,
      );
      const violations: readonly string[] = validate(candidate.paths);
      if (violations.length > 0) {
        rejected.push({ modules: Object.fromEntries(groups), violations });
        continue;
      }
      const score: Score = ArchitectureSolver.score(
        groups,
        candidate.membership,
        graph,
        limits,
      );
      if (score.points > best.points) best = score;
    }
    return {
      parent,
      current,
      best,
      gap: best.points - current.points,
      candidates: seen.size,
      rejected,
    };
  }

  private static project(
    parent: string,
    groups: ReadonlyMap<string, readonly string[]>,
    paths: ReadonlyMap<string, readonly string[]>,
  ): CandidateProjection {
    const projected: Map<string, readonly string[]> = new Map(paths);
    const membership: Map<string, string> = new Map();
    for (const [group, members] of groups) {
      for (const member of members) {
        const path: readonly string[] = Option.getOrThrow(
          Option.fromUndefinedOr(paths.get(member)),
        );
        const ancestors: readonly string[] = path.slice(
          0,
          path.indexOf(parent) + 1,
        );
        membership.set(member, group);
        projected.set(
          member,
          members.length === 1
            ? [...ancestors, member]
            : [...ancestors, group, member],
        );
      }
    }
    return { paths: projected, membership };
  }

  private static model(
    currentGroups: ReadonlyMap<string, readonly string[]>,
    ownerOf: ReadonlyMap<string, string>,
    fileEdges: Graph<string, string, string>,
  ): DependencyModel {
    const files: Map<string, number> = new Map();
    const network: DirectedGraph<
      Record<string, never>,
      EdgeWeight
    > = new DirectedGraph();
    const groupOf: Map<string, string> = new Map();
    for (const [group, members] of currentGroups)
      for (const member of members) groupOf.set(member, group);
    for (const member of [...groupOf.keys()].sort(
      (a: string, b: string): number => a.localeCompare(b, "en"),
    )) {
      network.addNode(member);
      files.set(member, 0);
    }
    for (const owner of ownerOf.values())
      if (files.has(owner))
        files.set(
          owner,
          Option.getOrThrow(Option.fromUndefinedOr(files.get(owner))) + 1,
        );
    for (const { v, w } of fileEdges.edges()) {
      const source: string = Option.getOrThrow(
        Option.fromUndefinedOr(ownerOf.get(v)),
      );
      const target: string = Option.getOrThrow(
        Option.fromUndefinedOr(ownerOf.get(w)),
      );
      if (network.hasNode(source) && network.hasNode(target))
        network.updateEdge(
          source,
          target,
          (attributes: Partial<EdgeWeight>): EdgeWeight => ({
            // @fallback 该有向组件对首次出现时边权从零累加。
            weight:
              Option.getOrElse(
                Option.fromUndefinedOr(attributes.weight),
                (): number => 0,
              ) + 1,
          }),
        );
    }
    return { network, files, membership: groupOf };
  }

  /**
   * @fallback 首次发现的候选社区尚无成员。
   */
  private static candidates(
    parent: string,
    network: DirectedGraph<Record<string, never>, EdgeWeight>,
  ): readonly ReadonlyMap<string, readonly string[]>[] {
    const solutions: readonly ReadonlyMap<string, number>[] =
      network.size === 0
        ? []
        : ArchitectureSolver.resolutions.map(
            (resolution: number): ReadonlyMap<string, number> =>
              ArchitectureSolver.communities(network, {
                resolution,
                randomWalk: false,
              }),
          );
    const proposals: ReadonlyMap<string, readonly string[]>[] = [
      new Map(
        network.nodes().map((id: string): [string, string[]] => [id, [id]]),
      ),
    ];
    for (const solution of solutions) {
      const proposal: Map<string, string[]> = new Map();
      for (const member of network.nodes()) {
        const key: string =
          parent +
          ".candidate_" +
          String(
            Option.getOrThrow(Option.fromUndefinedOr(solution.get(member))) + 1,
          );
        // @fallback 首次出现的候选社区从空成员集合开始。
        const members: string[] = proposal.get(key) ?? [];
        members.push(member);
        proposal.set(key, members);
      }
      if (proposal.size > 1)
        proposals.push(
          new Map(
            [...proposal].map(
              ([key, members]: [string, string[]]): [string, string[]] => [
                members.length === 1
                  ? Option.getOrThrow(Option.fromUndefinedOr(members[0]))
                  : key,
                members,
              ],
            ),
          ),
        );
    }
    return proposals;
  }

  private static communities(
    network: DirectedGraph<Record<string, never>, EdgeWeight>,
    options: LouvainOptions,
  ): ReadonlyMap<string, number> {
    return new Map(
      EffectRecord.toEntries(
        ArchitectureSolver.partition.parse(
          ArchitectureSolver.detector(network, options),
        ),
      ),
    );
  }

  private static partitionKey(
    groups: ReadonlyMap<string, readonly string[]>,
  ): string {
    const compare: (a: string, b: string) => number = (
      a: string,
      b: string,
    ): number => a.localeCompare(b, "en");
    return JSON.stringify(
      [...groups.values()]
        .map((members: readonly string[]): string =>
          JSON.stringify(members.toSorted(compare)),
        )
        .sort(compare),
    );
  }

  private static score(
    groups: ReadonlyMap<string, readonly string[]>,
    membership: ReadonlyMap<string, string>,
    { files, network }: DependencyModel,
    limits: CouplingLimits,
  ): Score {
    const modules: Map<string, ModuleMetrics> = new Map();
    const quotient: Graph<string, string, string> = new Graph({
      directed: true,
    });
    for (const [group, members] of groups) {
      const size: number = members.reduce(
        (total: number, id: string): number =>
          total + Option.getOrThrow(Option.fromUndefinedOr(files.get(id))),
        0,
      );
      modules.set(group, {
        components: members,
        files: size,
        internal: 0,
        incoming: 0,
        outgoing: 0,
        fanIn: 0,
        fanOut: 0,
      });
      quotient.setNode(group);
    }
    network.forEachEdge(
      (_id: string, { weight }: EdgeWeight, v: string, w: string): void => {
        const source: string = Option.getOrThrow(
          Option.fromUndefinedOr(membership.get(v)),
        );
        const target: string = Option.getOrThrow(
          Option.fromUndefinedOr(membership.get(w)),
        );
        const from: ModuleMetrics = Option.getOrThrow(
          Option.fromUndefinedOr(modules.get(source)),
        );
        if (source === target) {
          from.internal += weight;
          return;
        }
        from.outgoing += weight;
        Option.getOrThrow(
          Option.fromUndefinedOr(modules.get(target)),
        ).incoming += weight;
        quotient.setEdge(source, target);
      },
    );
    let cohesionSum: number = 0;
    let sizeSum: number = 0;
    let squaredSizes: number = 0;
    let squaredFanIn: number = 0;
    let squaredFanOut: number = 0;
    for (const [group, module] of modules) {
      module.fanIn = Option.getOrThrow(
        Option.fromUndefinedOr(quotient.predecessors(group)),
      ).length;
      module.fanOut = Option.getOrThrow(
        Option.fromUndefinedOr(quotient.successors(group)),
      ).length;
      const interactions: number =
        2 * module.internal + module.incoming + module.outgoing;
      if (interactions > 0) cohesionSum += (2 * module.internal) / interactions;
      sizeSum += module.files;
      squaredSizes += module.files ** 2;
      squaredFanIn += (module.fanIn / limits.fanIn) ** 2;
      squaredFanOut += (module.fanOut / limits.fanOut) ** 2;
    }
    const cohesion: number = cohesionSum / modules.size;
    const balance: number = sizeSum ** 2 / (modules.size * squaredSizes);
    const fanIn: number =
      1 - Math.min(1, Math.sqrt(squaredFanIn / modules.size));
    const fanOut: number =
      1 - Math.min(1, Math.sqrt(squaredFanOut / modules.size));
    return {
      points: 25 * (cohesion + balance + fanIn + fanOut),
      cohesion,
      balance,
      fanIn,
      fanOut,
      modules: Object.fromEntries(modules),
    };
  }
}
