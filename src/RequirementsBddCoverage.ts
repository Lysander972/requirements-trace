import { Option } from "effect";
import type { GraphNeed, RequirementsGraph } from "./RequirementsGraph.ts";

export class BddDesign {
  declare private readonly nominal: never;

  public constructor(
    public readonly id: string,
    public readonly location: string,
    public readonly exempt: boolean,
    public readonly scenarios: number,
  ) {}

  /**
   * @throws {import('./Failure.ts').Failure<"requirements-graph", {}>} 需求图不存在条目。
   * @fallback 未登记 Gherkin 块的设计具有零个可执行场景。
   */
  public static fromGraph(
    graph: RequirementsGraph,
    scenarios: ReadonlyMap<string, number>,
  ): readonly BddDesign[] {
    return graph
      .ofType("design")
      .filter(
        (need: GraphNeed): boolean =>
          !need.isImport && !Option.contains(need.status, "retired"),
      )
      .map(
        (need: GraphNeed): BddDesign =>
          new BddDesign(
            need.id,
            `requirements/${Option.getOrThrow(need.docname)}.rst:${String(Option.getOrThrow(need.lineno))} [${need.id}] ${need.title}`,
            need.tags.includes("bdd-exempt"),
            Option.getOrElse(
              Option.fromUndefinedOr(scenarios.get(need.id)),
              (): number => 0,
            ),
          ),
      );
  }
}

interface BddCoverageCounts {
  readonly covered: number;
  readonly eligible: number;
}

export class RequirementsBddCoverage {
  private constructor() {}

  public static summary(designs: readonly BddDesign[]): string {
    const { covered, eligible }: BddCoverageCounts =
      RequirementsBddCoverage.counts(designs);
    return `${String(covered)}/${String(eligible)} 个设计`;
  }

  private static counts(designs: readonly BddDesign[]): BddCoverageCounts {
    return {
      covered: designs.filter(
        (design: BddDesign): boolean => design.scenarios > 0,
      ).length,
      eligible: designs.filter(
        (design: BddDesign): boolean => !design.exempt || design.scenarios > 0,
      ).length,
    };
  }

  public static regressions(
    current: readonly BddDesign[],
    baseline: readonly BddDesign[],
  ): readonly string[] {
    const before: ReadonlyMap<string, BddDesign> = new Map(
      baseline.map((design: BddDesign): readonly [string, BddDesign] => [
        design.id,
        design,
      ]),
    );
    const failures: string[] = [];
    for (const design of current) {
      const previous: Option.Option<BddDesign> = Option.fromUndefinedOr(
        before.get(design.id),
      );
      if (design.scenarios === 0 && !design.exempt && Option.isNone(previous))
        failures.push(`${design.location}: 新增设计缺少可执行 BDD 场景`);
      if (
        design.scenarios === 0 &&
        !design.exempt &&
        Option.exists(previous, (item: BddDesign): boolean => item.exempt)
      )
        failures.push(`${design.location}: 设计退出 BDD 豁免时缺少可执行场景`);
      if (
        Option.isSome(previous) &&
        design.scenarios < previous.value.scenarios
      )
        failures.push(
          `${design.location}: BDD 场景减少（${String(previous.value.scenarios)} → ${String(design.scenarios)}）`,
        );
    }
    const prior: BddCoverageCounts = RequirementsBddCoverage.counts(baseline);
    const next: BddCoverageCounts = RequirementsBddCoverage.counts(current);
    if (next.covered * prior.eligible < prior.covered * next.eligible)
      failures.push(
        `BDD 覆盖率倒退（${RequirementsBddCoverage.summary(baseline)} → ${RequirementsBddCoverage.summary(current)}）`,
      );
    return failures;
  }
}
