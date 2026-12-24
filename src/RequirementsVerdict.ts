import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Option, Record as EffectRecord } from "effect";
import { z } from "zod";
import type { RequirementsConfiguration } from "./RequirementsConfig.ts";
import { RequirementsFingerprint } from "./RequirementsFingerprint.ts";
import { RequirementsGraph } from "./RequirementsGraph.ts";
import {
  RequirementsReviewBrief,
  RequirementsReviewSelection,
  RequirementsReviewContext,
} from "./RequirementsReviewBrief.ts";
import type {
  StoredVerdict,
  StoredVerdictAxis,
} from "./RequirementsReviewBrief.ts";

enum VerdictAxesStatus {
  Unverifiable,
  Malformed,
  Failing,
  Passing,
}

export interface VerdictLowScore {
  readonly axis: string;
  readonly score: number;
}

export interface VerdictResult {
  readonly missing: readonly string[];
  readonly failing: readonly string[];
  readonly corrections: ReadonlyMap<string, readonly string[]>;
  readonly lowScores: ReadonlyMap<string, readonly VerdictLowScore[]>;
  readonly outdated: readonly string[];
  readonly unverifiable: readonly string[];
  readonly malformed: number;
  readonly warnings: readonly string[];
}

/** @anchor cli-boundary */
export class RequirementsVerdict {
  private constructor() {}

  /**
   * @anchor cli-boundary
   * @throws {import('./Failure.ts').Failure<"requirements-graph", {}>} 需求图不存在条目。
   */
  public static check(
    configuration: RequirementsConfiguration,
    graph: RequirementsGraph,
    requirementsFullPath: string,
  ): VerdictResult {
    const targets: readonly string[] =
      configuration.workflow.audit === "off"
        ? []
        : RequirementsReviewSelection.ids(graph);
    const verdictsFullPath: string = join(
      requirementsFullPath,
      ".pharaoh/verdicts",
    );
    const missing: string[] = [];
    const failing: string[] = [];
    const corrections: Map<string, readonly string[]> = new Map();
    const lowScores: Map<string, readonly VerdictLowScore[]> = new Map();
    const outdated: string[] = [];
    const warnings: string[] = [];
    const unverifiable: string[] = [];
    let malformed: number = 0;
    const criteriaFingerprint: string =
      configuration.workflow.audit === "off"
        ? ""
        : RequirementsFingerprint.criteria(configuration.quality);

    for (const id of targets) {
      const body: Option.Option<string> = RequirementsVerdict.readVerdict(
        join(verdictsFullPath, id + ".json"),
      );
      if (Option.isNone(body)) {
        missing.push(id);
        continue;
      }
      const parsed: Option.Option<StoredVerdict> = RequirementsVerdict.parse(
        body.value,
      );
      if (Option.isNone(parsed) || parsed.value.need !== id) {
        malformed += 1;
        continue;
      }
      const verdict: StoredVerdict = parsed.value;
      if (verdict.criteria_fingerprint !== criteriaFingerprint) {
        outdated.push(id);
        continue;
      }
      if (
        verdict.reviewed_fingerprint !==
        RequirementsReviewContext.read(graph, id).fingerprint
      )
        outdated.push(id);
      const findings: string[] = [];
      const scores: VerdictLowScore[] = [];
      const status: VerdictAxesStatus = RequirementsVerdict.checkAxes(
        configuration,
        verdict,
        findings.push.bind(findings),
        warnings.push.bind(warnings),
        (score: VerdictLowScore): void => {
          scores.push(score);
        },
      );
      switch (status) {
        case VerdictAxesStatus.Unverifiable:
          unverifiable.push(id);
          break;
        case VerdictAxesStatus.Malformed:
          malformed += 1;
          failing.push(id);
          break;
        case VerdictAxesStatus.Failing:
          corrections.set(id, findings);
          lowScores.set(id, scores);
          failing.push(id);
          break;
        case VerdictAxesStatus.Passing:
          break;
      }
    }

    for (const ids of [missing, failing, outdated, unverifiable]) {
      ids.sort((left: string, right: string): number =>
        left.localeCompare(right, "en"),
      );
    }
    return {
      missing,
      failing,
      corrections,
      lowScores,
      outdated,
      unverifiable,
      malformed,
      warnings,
    };
  }

  private static readVerdict(verdictFullPath: string): Option.Option<string> {
    try {
      return Option.some(readFileSync(verdictFullPath, "utf8"));
    } catch (error: unknown) {
      if (z.object({ code: z.literal("ENOENT") }).safeParse(error).success)
        return Option.none();
      throw error;
    }
  }

  private static checkAxes(
    configuration: RequirementsConfiguration,
    verdict: StoredVerdict,
    appendFinding: (finding: string) => void,
    appendWarning: (warning: string) => void,
    appendScore: (score: VerdictLowScore) => void,
  ): VerdictAxesStatus {
    if (configuration.quality.criteria.length === 0)
      return VerdictAxesStatus.Unverifiable;
    let failed: boolean = false;
    for (const criterion of configuration.quality.criteria) {
      const axis: Option.Option<StoredVerdictAxis> = EffectRecord.get<
        string,
        StoredVerdictAxis
      >(verdict.axes, criterion.id);
      if (Option.isNone(axis)) return VerdictAxesStatus.Unverifiable;
      if (axis.value.score > criterion.maxScore)
        return VerdictAxesStatus.Malformed;
      const minimum: Option.Option<number> = EffectRecord.get<string, number>(
        configuration.quality.required,
        criterion.id,
      );
      if (axis.value.score === criterion.maxScore) continue;
      if (Option.isNone(axis.value.suggestion))
        return VerdictAxesStatus.Malformed;
      appendWarning(
        `WARN ${verdict.need}/${criterion.id} ${axis.value.score}/${criterion.maxScore}：${axis.value.reason}；建议：${axis.value.suggestion.value}`,
      );
      if (Option.isSome(minimum) && axis.value.score < minimum.value) {
        failed = true;
        appendScore({ axis: criterion.id, score: axis.value.score });
        appendFinding(
          criterion.id +
            " " +
            String(axis.value.score) +
            "/" +
            String(criterion.maxScore) +
            "，放行线 " +
            String(minimum.value) +
            "：" +
            axis.value.reason +
            "；纠偏：" +
            axis.value.suggestion.value,
        );
      }
    }
    return failed ? VerdictAxesStatus.Failing : VerdictAxesStatus.Passing;
  }

  private static parse(body: string): Option.Option<StoredVerdict> {
    try {
      const result: ReturnType<
        typeof RequirementsReviewBrief.VerdictSchema.safeParse
      > = RequirementsReviewBrief.VerdictSchema.safeParse(
        z.json().parse(JSON.parse(body)),
      );
      return result.success ? Option.some(result.data) : Option.none();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return Option.none();
      throw error;
    }
  }
}
