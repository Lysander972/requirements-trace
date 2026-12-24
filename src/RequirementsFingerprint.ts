import { createHash } from "node:crypto";
import { Option } from "effect";
import type {
  RequirementsQuality,
  RequirementsQualityCriterion,
} from "./RequirementsConfig.ts";
import type { GraphNeed } from "./RequirementsGraph.ts";

/** @anchor cli-boundary */
export class RequirementsFingerprint {
  private static readonly NEED_DOMAIN: string = "requirements-fingerprint-v1\n";
  private static readonly CRITERIA_DOMAIN: string =
    "requirements-criteria-v1\n";
  private static readonly COVERAGE_DOMAIN: string =
    "requirements-coverage-v1\n";

  private constructor() {}

  /**
   * @anchor cli-boundary
   * @fallback 没有工作流状态的条目沿用指纹协议规定的空状态编码。
   */
  public static need(need: GraphNeed): string {
    return RequirementsFingerprint.digest(RequirementsFingerprint.NEED_DOMAIN, {
      id: need.id,
      type: need.type,
      title: need.title,
      status: Option.getOrNull(need.status) ?? "",
      tags: [...need.tags].sort((left: string, right: string): number =>
        left.localeCompare(right, "en"),
      ),
      content: need.content,
      implements: [...need.implements].sort(
        (left: string, right: string): number =>
          left.localeCompare(right, "en"),
      ),
    });
  }

  /** @anchor cli-boundary */
  public static coverage(value: object): string {
    return RequirementsFingerprint.digest(
      RequirementsFingerprint.COVERAGE_DOMAIN,
      value,
    );
  }

  public static criteria(quality: RequirementsQuality): string {
    return RequirementsFingerprint.digest(
      RequirementsFingerprint.CRITERIA_DOMAIN,
      {
        guidance: quality.guidance,
        criteria: [...quality.criteria]
          .sort(
            (
              left: RequirementsQualityCriterion,
              right: RequirementsQualityCriterion,
            ): number => left.id.localeCompare(right.id, "en"),
          )
          .map((criterion: RequirementsQualityCriterion): object => ({
            id: criterion.id,
            name: criterion.name,
            description: criterion.description,
            scoringGuide: criterion.scoringGuide,
            maxScore: criterion.maxScore,
          })),
      },
    );
  }

  private static digest(domain: string, value: object): string {
    return createHash("sha256")
      .update(domain)
      .update(JSON.stringify(value))
      .digest("hex");
  }
}
