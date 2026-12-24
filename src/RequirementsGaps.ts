import { CommandDiagnosticsFailure } from "./CommandDiagnosticsFailure.ts";
import { Option } from "effect";
import {
  type RequirementsConfiguration,
  type RequirementsStage,
  RequirementsTraceDirection,
} from "./RequirementsConfig.ts";
import { RequirementsGraph } from "./RequirementsGraph.ts";
import type { GraphNeed } from "./RequirementsGraph.ts";
import { RequirementsReviewSelection } from "./RequirementsReviewBrief.ts";

export interface RequirementsGap {
  readonly id: string;
  readonly category: string;
  readonly link: string;
  readonly have: number;
}

/** @anchor cli-boundary */
export class RequirementsGaps {
  private constructor() {}

  /**
   * 工作流硬规则：违反即拒绝，不进入欠账基线。
   * @anchor cli-boundary
   * @throws {CommandDiagnosticsFailure} 工作流硬规则违反。
   * @throws {import('./Failure.ts').Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  public static validate(
    configuration: RequirementsConfiguration,
    graph: RequirementsGraph,
  ): void {
    const errors: string[] = [];
    const exempt: (need: GraphNeed) => boolean =
      RequirementsGaps.exempt(configuration);
    const needs: readonly GraphNeed[] = graph.all();
    RequirementsGaps.validateLinks(
      configuration,
      graph,
      needs,
      errors.push.bind(errors),
    );

    for (const need of needs) {
      if (exempt(need)) continue;
      if (
        Option.isSome(need.status) &&
        configuration.workflow.releaseDisallowStatus.includes(need.status.value)
      )
        errors.push(
          need.id + ": release-status: 发布范围不允许状态 " + need.status.value,
        );
    }

    if (errors.length > 0)
      throw new CommandDiagnosticsFailure(
        "requirements-gaps-diagnostics",
        errors,
      );
  }

  private static exempt(
    configuration: RequirementsConfiguration,
  ): (need: GraphNeed) => boolean {
    return (need: GraphNeed): boolean =>
      Option.exists(need.status, (status: string): boolean =>
        configuration.workflow.exemptStatus.includes(status),
      );
  }

  /**
   * @throws {import('./Failure.ts').Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  private static validateLinks(
    configuration: RequirementsConfiguration,
    graph: RequirementsGraph,
    needs: readonly GraphNeed[],
    appendErrors: (value: string) => void,
  ): void {
    for (const need of needs) {
      if (!configuration.types.includes(need.type))
        appendErrors(need.id + ": 未登记 need 类型 " + need.type);
      if (!configuration.links.includes("implements"))
        appendErrors(need.id + ": 未登记 implements 链接");
      for (const target of need.implements)
        if (!graph.has(target))
          appendErrors(need.id + ": implements 目标不存在 " + target);
    }
    if (
      configuration.workflow.stages.some(
        (stage) =>
          stage.produces === "interpretation" &&
          stage.trace.some(
            (trace) => trace.up === "source" && trace.link === "implements",
          ),
      )
    )
      RequirementsGaps.validateSourceRelationships(
        configuration,
        graph,
        needs,
        appendErrors,
      );
  }

  /**
   * @throws {import('./Failure.ts').Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  private static validateSourceRelationships(
    configuration: RequirementsConfiguration,
    graph: RequirementsGraph,
    needs: readonly GraphNeed[],
    appendErrors: (value: string) => void,
  ): void {
    const active: (need: GraphNeed) => boolean = (need: GraphNeed): boolean =>
      Option.getOrNull(need.status) === "active";
    const exempt: (need: GraphNeed) => boolean =
      RequirementsGaps.exempt(configuration);
    const covered: readonly GraphNeed[] = needs.filter(
      (need: GraphNeed): boolean => active(need) && !exempt(need),
    );
    for (const need of covered) {
      if (need.type !== "source") continue;
      const count: number = need.implementsBack.filter(
        /**
         * @throws {import('./Failure.ts').Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
         */
        (id: string): boolean => {
          const candidate: GraphNeed = graph.need(id);
          return active(candidate) && candidate.type === "interpretation";
        },
      ).length;
      if (count !== 1)
        appendErrors(
          need.id +
            ": one-active-interpretation: 有效原文必须且只能有一个有效解读，实际 " +
            String(count),
        );
    }

    for (const need of covered) {
      if (need.type !== "interpretation") continue;
      if (need.implements.length === 0)
        appendErrors(need.id + ": interpretation-has-source: 缺少有效原文");
      for (const target of need.implements) {
        const source: GraphNeed = graph.need(target);
        if (!active(source) || source.type !== "source")
          appendErrors(
            need.id + ": interpretation-has-source: 目标不是有效原文 " + target,
          );
      }
    }
  }

  /**
   * @anchor cli-boundary
   * @throws {import('./Failure.ts').Failure<"requirements-graph", {}>} 需求图不存在条目。
   */
  public static gaps(
    configuration: RequirementsConfiguration,
    graph: RequirementsGraph,
    validReviewIds: ReadonlySet<string>,
  ): readonly RequirementsGap[] {
    const gaps: RequirementsGap[] = [];
    const exempt: (need: GraphNeed) => boolean =
      RequirementsGaps.exempt(configuration);
    const orphanExempt: (need: GraphNeed) => boolean = (
      need: GraphNeed,
    ): boolean => configuration.workflow.orphanExemptTypes.includes(need.type);
    const reviewTypes: ReadonlySet<string> = new Set(
      RequirementsReviewSelection.types,
    );

    RequirementsGaps.collectTraceGaps(
      configuration,
      graph,
      reviewTypes,
      exempt,
      orphanExempt,
      (gap: RequirementsGap): void => {
        gaps.push(gap);
      },
    );

    const producedTypes: ReadonlySet<string> = new Set(
      configuration.workflow.stages.map(
        (stage: RequirementsStage): string => stage.produces,
      ),
    );
    for (const need of graph.all()) {
      if (!reviewTypes.has(need.type) || exempt(need) || orphanExempt(need))
        continue;
      if (!producedTypes.has(need.type)) continue;
      if (need.implements.length === 0 && need.implementsBack.length === 0)
        gaps.push({ id: need.id, category: "orphan", link: "", have: 0 });
    }

    if (configuration.workflow.audit !== "off")
      for (const id of RequirementsReviewSelection.ids(graph)) {
        if (validReviewIds.has(id)) continue;
        gaps.push({ id, category: "review", link: "review", have: 0 });
      }

    return gaps.sort(
      (left: RequirementsGap, right: RequirementsGap): number => {
        const byId: number = left.id.localeCompare(right.id, "en");
        if (byId !== 0) return byId;
        const byCategory: number = left.category.localeCompare(
          right.category,
          "en",
        );
        if (byCategory !== 0) return byCategory;
        return left.link.localeCompare(right.link, "en");
      },
    );
  }

  /**
   * @throws {import('./Failure.ts').Failure<"requirements-graph", {}>} 需求图不存在条目。
   */
  private static collectTraceGaps(
    configuration: RequirementsConfiguration,
    graph: RequirementsGraph,
    reviewTypes: ReadonlySet<string>,
    exempt: (need: GraphNeed) => boolean,
    orphanExempt: (need: GraphNeed) => boolean,
    appendGaps: (value: RequirementsGap) => void,
  ): void {
    for (const stage of configuration.workflow.stages) {
      if (!reviewTypes.has(stage.produces)) continue;
      const produced: readonly GraphNeed[] = graph
        .ofType(stage.produces)
        .filter((need: GraphNeed): boolean => !exempt(need));
      for (const trace of stage.trace) {
        if (trace.direction !== RequirementsTraceDirection.Down) {
          RequirementsGaps.missingTrace(
            graph,
            produced,
            trace.up,
            trace.link,
            RequirementsTraceDirection.Up,
          ).forEach(appendGaps);
        }
        if (trace.direction !== RequirementsTraceDirection.Up) {
          const upstream: readonly GraphNeed[] = graph
            .ofType(trace.up)
            .filter(
              (need: GraphNeed): boolean =>
                reviewTypes.has(need.type) &&
                !exempt(need) &&
                !orphanExempt(need),
            );
          RequirementsGaps.missingTrace(
            graph,
            upstream,
            stage.produces,
            trace.link,
            RequirementsTraceDirection.Down,
          ).forEach(appendGaps);
        }
      }
    }
  }

  /**
   * @throws {import('./Failure.ts').Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  private static missingTrace(
    graph: RequirementsGraph,
    needs: readonly GraphNeed[],
    targetType: string,
    link: string,
    direction: RequirementsTraceDirection,
  ): readonly RequirementsGap[] {
    const backward: boolean = direction === RequirementsTraceDirection.Down;
    const category: string = backward ? "trace_backward" : "trace_forward";
    const gaps: RequirementsGap[] = [];
    for (const need of needs) {
      const targets: readonly string[] = backward
        ? need.implementsBack
        : need.implements;
      if (
        !targets.some(
          /**
           * @throws {import('./Failure.ts').Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
           */
          (id: string): boolean => graph.need(id).type === targetType,
        )
      )
        gaps.push({ id: need.id, category, link, have: 0 });
    }
    return gaps;
  }
}
