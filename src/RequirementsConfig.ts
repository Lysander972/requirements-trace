import { Failure } from "./Failure.ts";
import { globSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Option, Record as EffectRecord } from "effect";
import { parse } from "smol-toml";
import { z } from "zod";

export enum RequirementsTraceDirection {
  Up = "up",
  Down = "down",
  Both = "both",
}

interface RequirementsTrace {
  readonly up: string;
  readonly link: string;
  readonly direction: RequirementsTraceDirection;
}

export interface RequirementsStage {
  readonly id: string;
  readonly produces: string;
  readonly dependsOn: readonly string[];
  readonly reviewSkill: Option.Option<string>;
  readonly trace: readonly RequirementsTrace[];
}

export type AuditMode = "off" | "on" | "required";
interface TraceOptions {
  readonly audit: AuditMode;
  readonly bdd: boolean;
}
interface RequirementsWorkflow extends TraceOptions {
  readonly requireAllStaged: boolean;
  readonly exemptStatus: readonly string[];
  readonly releaseDisallowStatus: readonly string[];
  readonly orphanExemptTypes: readonly string[];
  readonly states: readonly string[];
  readonly stages: readonly RequirementsStage[];
}

export interface RequirementsQualityCriterion {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly scoringGuide: string;
  readonly maxScore: number;
}

export interface RequirementsQuality {
  readonly pack: string;
  readonly guidance: string;
  readonly criteria: readonly RequirementsQualityCriterion[];
  readonly required: Readonly<Record<string, number>>;
}

export interface RequirementsConfiguration {
  readonly workflow: RequirementsWorkflow;
  readonly quality: RequirementsQuality;
  readonly types: readonly string[];
  readonly links: readonly string[];
}

interface RawTrace {
  readonly up: string;
  readonly link: string;
  readonly direction: RequirementsTraceDirection;
}

interface RawStage {
  readonly id: string;
  readonly produces: string;
  readonly depends_on: readonly string[];
  readonly review_skill: Option.Option<string>;
  readonly trace: readonly RawTrace[];
}

interface RawLifecycle {
  readonly states: readonly string[];
}

interface RawWorkflow extends TraceOptions {
  readonly require_all_staged: boolean;
  readonly exempt_status: readonly string[];
  readonly release_disallow_status: readonly string[];
  readonly orphan_exempt_types: readonly string[];
  readonly lifecycle: RawLifecycle;
  readonly stages: readonly RawStage[];
}

interface RawCriterion {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly scoring_guide: string;
  readonly max_score: number;
}

interface RawQuality {
  readonly guidance: string;
  readonly criterion: readonly RawCriterion[];
}

interface RawDirective {
  readonly directive: string;
}

interface RawLink {
  readonly outgoing: string;
  readonly incoming: string;
}

interface RawNeeds {
  readonly id_regex?: string;
  readonly types: readonly RawDirective[];
  readonly links: Readonly<Record<string, RawLink>>;
}

interface RawQualityConfig {
  readonly criteria_file: string;
  readonly required: Readonly<Record<string, number>>;
}

export interface RequirementsSource {
  readonly dir: string;
  readonly include: readonly string[];
}

interface RawDocument {
  readonly source: Option.Option<RequirementsSource>;
  readonly needs: RawNeeds;
  readonly workflow: RawWorkflow;
  readonly quality: Option.Option<RawQualityConfig>;
}

/** @anchor cli-boundary */
export class RequirementsConfig {
  // @non-manual-path 正式 RST 项目的固定入口，不是治理源码扫描范围。
  public static readonly projectRelativePath: string = "requirements";
  public static readonly bindingsRelativePath: string =
    RequirementsConfig.projectRelativePath + "/bindings.json";
  private static readonly TRACE_SCHEMA: z.ZodType<RawTrace> = z.object({
    up: z.string().min(1),
    link: z.string().min(1),
    direction: z
      .enum([
        RequirementsTraceDirection.Up,
        RequirementsTraceDirection.Down,
        RequirementsTraceDirection.Both,
      ])
      .default(RequirementsTraceDirection.Both),
  });

  private static readonly STAGE_SCHEMA: z.ZodType<RawStage> = z.object({
    id: z.string().min(1),
    produces: z.string().min(1),
    depends_on: z.array(z.string()).default([]),
    review_skill: z
      .string()
      .min(1)
      .nullable()
      .default(null)
      .transform(Option.fromNullishOr),
    trace: z.array(RequirementsConfig.TRACE_SCHEMA).default([]),
  });

  private static readonly WORKFLOW_SCHEMA: z.ZodType<RawWorkflow> = z.object({
    // Git snapshots predating these settings enforced audit debt and executed BDD.
    audit: z.enum(["off", "on", "required"]).default("required"),
    bdd: z.boolean().default(true),
    require_all_staged: z.boolean().default(true),
    exempt_status: z.array(z.string()).default([]),
    release_disallow_status: z.array(z.string()).default([]),
    orphan_exempt_types: z.array(z.string()).default([]),
    lifecycle: z.object({ states: z.array(z.string()).min(1) }),
    stages: z.array(RequirementsConfig.STAGE_SCHEMA).default([]),
  });

  private static readonly DOCUMENT_SCHEMA: z.ZodType<RawDocument> = z.object({
    source: z
      .object({ dir: z.string(), include: z.array(z.string()) })
      .optional()
      .transform(Option.fromUndefinedOr),
    needs: z
      .object({
        id_regex: z.string().optional(),
        types: z.array(z.object({ directive: z.string().min(1) })).default([]),
        links: z
          .record(
            z.string(),
            z.object({ outgoing: z.string(), incoming: z.string() }),
          )
          .default({}),
      })
      .default({ types: [], links: {} }),
    workflow: RequirementsConfig.WORKFLOW_SCHEMA,
    quality: z
      .object({
        criteria_file: z.string().min(1),
        required: z
          .record(z.string(), z.number().int().nonnegative())
          .default({}),
      })
      .optional()
      .transform(Option.fromUndefinedOr),
  });

  private static readonly CRITERION_SCHEMA: z.ZodType<RawCriterion> = z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().min(1),
    scoring_guide: z.string().min(1),
    max_score: z.number().int().positive(),
  });

  private static readonly QUALITY_SCHEMA: z.ZodType<RawQuality> = z.object({
    guidance: z.string().min(1),
    criterion: z.array(RequirementsConfig.CRITERION_SCHEMA).min(1),
  });

  private constructor() {}

  /** @anchor cli-boundary */
  public static load(
    requirementsFullPath: string,
    includeAudit = true,
  ): RequirementsConfiguration {
    const document: RawDocument =
      RequirementsConfig.readDocument(requirementsFullPath);
    const audit: AuditMode = includeAudit ? document.workflow.audit : "off";
    const quality: RequirementsQuality =
      audit === "off"
        ? { pack: "", guidance: "", criteria: [], required: {} }
        : RequirementsConfig.readQuality(
            requirementsFullPath,
            Option.getOrThrowWith(
              document.quality,
              () =>
                new Failure(
                  "requirements-config",
                  "启用审计时需要 [quality]",
                  {},
                ),
            ),
          );
    return {
      workflow: {
        audit,
        bdd: document.workflow.bdd,
        requireAllStaged: document.workflow.require_all_staged,
        exemptStatus: document.workflow.exempt_status,
        releaseDisallowStatus: document.workflow.release_disallow_status,
        orphanExemptTypes: document.workflow.orphan_exempt_types,
        states: document.workflow.lifecycle.states,
        stages: document.workflow.stages.map(
          (stage: RawStage): RequirementsStage => ({
            id: stage.id,
            produces: stage.produces,
            dependsOn: stage.depends_on,
            reviewSkill: stage.review_skill,
            trace: stage.trace.map((trace: RawTrace): RequirementsTrace => ({
              up: trace.up,
              link: trace.link,
              direction: trace.direction,
            })),
          }),
        ),
      },
      quality,
      types: document.needs.types.map(
        (type: RawDirective): string => type.directive,
      ),
      links: EffectRecord.keys(document.needs.links),
    };
  }

  private static readQuality(
    requirementsFullPath: string,
    settings: RawQualityConfig,
  ): RequirementsQuality {
    const quality: RawQuality = RequirementsConfig.QUALITY_SCHEMA.parse(
      parse(
        readFileSync(
          join(requirementsFullPath, settings.criteria_file),
          "utf8",
        ),
      ),
    );
    return {
      pack: basename(settings.criteria_file, ".toml"),
      guidance: quality.guidance,
      criteria: quality.criterion.map(
        (criterion: RawCriterion): RequirementsQualityCriterion => ({
          id: criterion.id,
          name: criterion.name,
          description: criterion.description,
          scoringGuide: criterion.scoring_guide,
          maxScore: criterion.max_score,
        }),
      ),
      required: settings.required,
    };
  }

  public static source(requirementsFullPath: string): RequirementsSource {
    return Option.getOrThrowWith(
      RequirementsConfig.readDocument(requirementsFullPath).source,
      (): Error =>
        new Failure(
          "requirements-config",
          "ubproject.toml 缺少 source 配置",
          {},
        ),
    );
  }

  public static files(requirementsFullPath: string): readonly string[] {
    const source: RequirementsSource =
      RequirementsConfig.source(requirementsFullPath);
    return globSync([...source.include], {
      cwd: join(requirementsFullPath, source.dir),
    })
      .sort()
      .map((file: string): string =>
        join(source.dir, file).replaceAll("\\", "/"),
      );
  }

  public static readDocument(requirementsFullPath: string): RawDocument {
    return RequirementsConfig.parseDocument(
      readFileSync(join(requirementsFullPath, "ubproject.toml"), "utf8"),
    );
  }

  public static parseDocument(text: string): RawDocument {
    return RequirementsConfig.DOCUMENT_SCHEMA.parse(parse(text));
  }
}
