import { Option, Record as EffectRecord } from "effect";
import type { JsonObject } from "type-fest";
import { z } from "zod";
import type {
  RequirementsQuality,
  RequirementsQualityCriterion,
} from "./RequirementsConfig.ts";
import { RequirementsFingerprint } from "./RequirementsFingerprint.ts";
import { RequirementsGraph } from "./RequirementsGraph.ts";
import type { GraphNeed } from "./RequirementsGraph.ts";

export interface NativeNeed {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly status: Option.Option<string>;
  readonly tags: readonly string[];
  readonly body: string;
}

export interface RelatedNeed extends NativeNeed {
  readonly relation: string;
}

export interface NativeContext {
  readonly anchor: NativeNeed;
  readonly anchors: string;
  readonly fingerprint: string;
  readonly related: readonly RelatedNeed[];
  readonly links: Readonly<Record<string, readonly string[]>>;
}

interface ReviewCriterion {
  readonly key: string;
  readonly max_score: number;
}

interface ReviewCriteria {
  readonly pack: string;
  readonly fingerprint: string;
  readonly axes: readonly ReviewCriterion[];
}

export interface NativeBrief {
  readonly review_needs: readonly string[];
  readonly fingerprints: Readonly<Record<string, string>>;
  readonly criteria: ReviewCriteria;
  readonly verdict_schema: JsonObject;
}

export interface StoredVerdictAxis {
  readonly score: number;
  readonly reason: string;
  readonly suggestion: Option.Option<string>;
}

export interface StoredVerdict {
  readonly schema: 2;
  readonly need: string;
  readonly criteria: string;
  readonly criteria_fingerprint: string;
  readonly reviewed_fingerprint: string;
  readonly axes: Readonly<Record<string, StoredVerdictAxis>>;
  readonly summary: Option.Option<string>;
  readonly agent: Option.Option<string>;
  readonly model: Option.Option<string>;
}

/** @anchor cli-boundary */
export class RequirementsReviewSelection {
  private constructor() {}

  public static readonly types: readonly string[] = [
    "source",
    "interpretation",
    "decision",
    "design",
    "implementation",
    "verification",
  ];

  /**
   * @anchor cli-boundary
   * @throws {import('./Failure.ts').Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  public static ids(graph: RequirementsGraph): readonly string[] {
    return [
      ...new Set(
        RequirementsReviewSelection.types.flatMap(
          /**
           * @throws {import('./Failure.ts').Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
           */
          (type: string): readonly string[] =>
            graph.ofType(type).map((need: GraphNeed): string => need.id),
        ),
      ),
    ].sort((left: string, right: string): number =>
      left.localeCompare(right, "en"),
    );
  }
}

/** @anchor cli-boundary */
export class RequirementsReviewContext {
  private constructor() {}

  /**
   * @anchor cli-boundary
   * @throws {import('./Failure.ts').Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  public static read(graph: RequirementsGraph, id: string): NativeContext {
    const need: GraphNeed = graph.need(id);
    const related: Map<string, RelatedNeed> = new Map();
    for (const targetId of need.implements) {
      if (!graph.has(targetId)) continue;
      const target: GraphNeed = graph.need(targetId);
      if (!related.has(target.id))
        related.set(target.id, {
          id: target.id,
          type: target.type,
          title: target.title,
          status: target.status,
          tags: target.tags,
          body: target.content,
          relation: "implements",
        });
    }
    return {
      anchor: {
        id: need.id,
        type: need.type,
        title: need.title,
        status: need.status,
        tags: need.tags,
        body: need.content,
      },
      anchors: need.anchors,
      fingerprint: RequirementsFingerprint.need({
        ...need,
        content:
          need.anchors.length === 0
            ? need.content
            : need.content + "\n\n" + need.anchors,
      }),
      related: [...related.values()].sort(
        (left: RelatedNeed, right: RelatedNeed): number =>
          left.id.localeCompare(right.id, "en"),
      ),
      links: {
        implements: need.implements,
      },
    };
  }
}

/** @anchor cli-boundary */
export class RequirementsReviewBrief {
  public static readonly VerdictSchema: z.ZodType<StoredVerdict> = z.object({
    schema: z.literal(2),
    need: z.uuidv4(),
    criteria: z.string().min(1),
    criteria_fingerprint: z.string().min(1),
    reviewed_fingerprint: z.string().min(1),
    axes: z.record(
      z.string(),
      z.object({
        score: z.number().int().nonnegative(),
        reason: z.string().min(1),
        suggestion: z
          .string()
          .min(1)
          .nullable()
          .default(null)
          .transform(Option.fromNullishOr),
      }),
    ),
    summary: z
      .string()
      .min(1)
      .nullable()
      .default(null)
      .transform(Option.fromNullishOr),
    agent: z
      .string()
      .min(1)
      .nullable()
      .default(null)
      .transform(Option.fromNullishOr),
    model: z
      .string()
      .min(1)
      .nullable()
      .default(null)
      .transform(Option.fromNullishOr),
  });

  private constructor() {}

  /**
   * @anchor cli-boundary
   * @throws {import('./Failure.ts').Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  public static brief(
    graph: RequirementsGraph,
    context: NativeContext,
    quality: RequirementsQuality,
  ): NativeBrief {
    const fingerprints: Map<string, string> = new Map([
      [context.anchor.id, context.fingerprint],
    ]);
    for (const related of context.related)
      fingerprints.set(
        related.id,
        RequirementsFingerprint.need(graph.need(related.id)),
      );
    return {
      review_needs: [context.anchor.id],
      fingerprints: Object.fromEntries(fingerprints),
      criteria: {
        pack: quality.pack,
        fingerprint: RequirementsFingerprint.criteria(quality),
        axes: quality.criteria.map(
          (
            criterion: RequirementsQuality["criteria"][number],
          ): ReviewCriterion => ({
            key: criterion.id,
            max_score: criterion.maxScore,
          }),
        ),
      },
      verdict_schema: RequirementsReviewBrief.verdictSchema(quality),
    };
  }

  private static verdictSchema(quality: RequirementsQuality): JsonObject {
    const axes: Map<string, JsonObject> = new Map();
    for (const criterion of quality.criteria)
      axes.set(criterion.id, {
        type: "object",
        additionalProperties: false,
        required: ["score", "reason"],
        properties: {
          score: { type: "integer", minimum: 0, maximum: criterion.maxScore },
          reason: { type: "string", minLength: 1 },
          suggestion: { type: "string", minLength: 1 },
        },
      });
    return {
      type: "object",
      additionalProperties: false,
      required: [
        "schema",
        "need",
        "criteria",
        "criteria_fingerprint",
        "reviewed_fingerprint",
        "axes",
      ],
      properties: {
        schema: { const: 2 },
        need: {
          type: "string",
          pattern:
            "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
        },
        criteria: { type: "string", minLength: 1 },
        criteria_fingerprint: { type: "string", minLength: 1 },
        reviewed_fingerprint: { type: "string", minLength: 1 },
        axes: {
          type: "object",
          additionalProperties: false,
          required: quality.criteria.map(
            (criterion: RequirementsQualityCriterion): string => criterion.id,
          ),
          properties: Object.fromEntries(axes),
        },
        summary: { type: "string", minLength: 1 },
        agent: { type: "string", minLength: 1 },
        model: { type: "string", minLength: 1 },
      },
    };
  }

  public static submissionSchema(quality: RequirementsQuality): JsonObject {
    const schema: JsonObject = RequirementsReviewBrief.verdictSchema(quality);
    const generatedFields: readonly string[] = [
      "schema",
      "need",
      "criteria",
      "criteria_fingerprint",
      "reviewed_fingerprint",
    ];
    schema.required = z
      .array(z.string())
      .parse(schema.required)
      .filter((field: string): boolean => !generatedFields.includes(field));
    schema.properties = Object.fromEntries(
      EffectRecord.toEntries(
        z.record(z.string(), z.json()).parse(schema.properties),
      ).filter(
        ([field]: [string, z.output<z.ZodJSONSchema>]): boolean =>
          !generatedFields.includes(field),
      ),
    );
    return schema;
  }
}
