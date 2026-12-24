import { Record as EffectRecord } from "effect";
import { CommandDiagnosticsFailure } from "./CommandDiagnosticsFailure.ts";
import { Option } from "effect";
import type {
  RequirementsConfiguration,
  RequirementsQualityCriterion,
  RequirementsStage,
} from "./RequirementsConfig.ts";

/** @anchor cli-boundary */
export class RequirementsDoctor {
  private constructor() {}

  /**
   * @anchor cli-boundary
   * @throws {CommandDiagnosticsFailure} 需求配置不合法。
   */
  public static validate(configuration: RequirementsConfiguration): void {
    const errors: string[] = [];
    const types: ReadonlySet<string> = new Set(configuration.types);
    const links: ReadonlySet<string> = new Set(configuration.links);
    const states: ReadonlySet<string> = new Set(configuration.workflow.states);

    if (types.size !== configuration.types.length)
      errors.push("needs.types 存在重复 directive");
    if (links.size !== configuration.links.length)
      errors.push("needs.links 存在重复名称");

    for (const state of configuration.workflow.exemptStatus)
      if (!states.has(state)) errors.push("exempt_status 未登记状态：" + state);
    for (const state of configuration.workflow.releaseDisallowStatus)
      if (!states.has(state))
        errors.push("release_disallow_status 未登记状态：" + state);
    for (const type of configuration.workflow.orphanExemptTypes)
      if (!types.has(type))
        errors.push("orphan_exempt_types 未登记类型：" + type);

    RequirementsDoctor.validateStages(
      configuration,
      types,
      links,
      errors.push.bind(errors),
    );
    if (configuration.workflow.audit !== "off")
      RequirementsDoctor.validateQuality(
        configuration,
        errors.push.bind(errors),
      );

    if (errors.length > 0)
      throw new CommandDiagnosticsFailure(
        "requirements-doctor-diagnostics",
        errors,
      );
  }

  private static validateStages(
    configuration: RequirementsConfiguration,
    types: ReadonlySet<string>,
    links: ReadonlySet<string>,
    appendErrors: (value: string) => void,
  ): void {
    const stageIds: ReadonlySet<string> = new Set(
      configuration.workflow.stages.map(
        (stage: RequirementsStage): string => stage.id,
      ),
    );
    if (stageIds.size !== configuration.workflow.stages.length)
      appendErrors("workflow.stages 存在重复 id");

    for (const stage of configuration.workflow.stages) {
      if (!types.has(stage.produces))
        appendErrors(stage.id + ": produces 未登记类型：" + stage.produces);
      for (const dependency of stage.dependsOn)
        if (!stageIds.has(dependency))
          appendErrors(stage.id + ": depends_on 未登记阶段：" + dependency);
      RequirementsDoctor.validateTrace(stage, types, links, appendErrors);
    }
  }

  private static validateTrace(
    stage: RequirementsStage,
    types: ReadonlySet<string>,
    links: ReadonlySet<string>,
    appendErrors: (value: string) => void,
  ): void {
    for (const trace of stage.trace) {
      if (!types.has(trace.up))
        appendErrors(stage.id + ": trace.up 未登记类型：" + trace.up);
      if (!links.has(trace.link))
        appendErrors(stage.id + ": trace.link 未登记链接：" + trace.link);
    }
  }

  private static validateQuality(
    configuration: RequirementsConfiguration,
    appendErrors: (value: string) => void,
  ): void {
    const criterionIds: ReadonlySet<string> = new Set(
      configuration.quality.criteria.map(
        (criterion: RequirementsQualityCriterion): string => criterion.id,
      ),
    );
    if (criterionIds.size !== configuration.quality.criteria.length)
      appendErrors("quality criterion id 重复");
    for (const [key, minimum] of EffectRecord.toEntries(
      configuration.quality.required,
    )) {
      const criterion: Option.Option<RequirementsQualityCriterion> =
        Option.fromNullishOr(
          configuration.quality.criteria.find(
            (candidate: RequirementsQualityCriterion): boolean =>
              candidate.id === key,
          ),
        );
      if (Option.isNone(criterion)) {
        appendErrors("quality.required 未登记评分轴：" + key);
        continue;
      }
      if (minimum > criterion.value.maxScore)
        appendErrors(key + ": quality.required 超过 max_score");
    }
  }
}
