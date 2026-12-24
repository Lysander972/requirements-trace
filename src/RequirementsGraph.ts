import { Failure } from "./Failure.ts";
import { readFileSync } from "node:fs";
import { Option, Record as EffectRecord } from "effect";
import { z } from "zod";

interface GraphNeedFields {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly status: Option.Option<string>;
  readonly tags: readonly string[];
  readonly content: string;
  readonly anchors: string;
  readonly source: Option.Option<string>;
  readonly implements: readonly string[];
  readonly docname: Option.Option<string>;
  readonly lineno: Option.Option<number>;
}

export interface GraphNeed extends GraphNeedFields {
  readonly isImport: boolean;
  readonly implementsBack: readonly string[];
}

interface RawNeed extends GraphNeedFields {
  readonly is_import: boolean;
  readonly implements_back: readonly string[];
}

interface GraphVersion {
  readonly needs: ReadonlyMap<string, RawNeed>;
}

interface GraphDocument {
  readonly current_version: string;
  readonly versions: ReadonlyMap<string, GraphVersion>;
}

/** @anchor cli-boundary */
export class RequirementsGraphReader {
  private static readonly RAW_NEED_SCHEMA: z.ZodType<RawNeed> = z.object({
    id: z.string().min(1),
    type: z.string().min(1),
    title: z.string(),
    status: z.string().nullable().default(null).transform(Option.fromNullishOr),
    tags: z.array(z.string()).default([]),
    content: z.string().default(""),
    anchors: z.string().default(""),
    source: z.string().nullable().default(null).transform(Option.fromNullishOr),
    is_import: z.boolean().default(false),
    implements: z.array(z.string()).default([]),
    implements_back: z.array(z.string()).default([]),
    docname: z
      .string()
      .nullable()
      .default(null)
      .transform(Option.fromNullishOr),
    lineno: z
      .number()
      .int()
      .nullable()
      .default(null)
      .transform(Option.fromNullishOr),
  });

  private static readonly DOCUMENT_SCHEMA: z.ZodType<GraphDocument> = z.object({
    current_version: z.string(),
    versions: z
      .record(
        z.string(),
        z.object({
          needs: z
            .record(z.string(), RequirementsGraphReader.RAW_NEED_SCHEMA)
            .transform(
              (needs: Record<string, RawNeed>): ReadonlyMap<string, RawNeed> =>
                new Map(EffectRecord.toEntries(needs)),
            ),
        }),
      )
      .transform(
        (
          versions: Record<string, GraphVersion>,
        ): ReadonlyMap<string, GraphVersion> =>
          new Map(EffectRecord.toEntries(versions)),
      ),
  });

  private constructor() {}

  /**
   * @anchor cli-boundary
   * @throws {Failure<"requirements-graph", { current_version: string; }>} needs.json 缺少 current_version。
   * @throws {Failure<"requirements-graph", { key: string; }>} needs.json 的 need 键与 id 不一致。
   */
  public static load(needsJsonFullPath: string): RequirementsGraph {
    const document: GraphDocument =
      RequirementsGraphReader.DOCUMENT_SCHEMA.parse(
        JSON.parse(readFileSync(needsJsonFullPath, "utf8")),
      );
    const version: Option.Option<GraphVersion> = Option.fromNullishOr(
      document.versions.get(document.current_version),
    );
    if (Option.isNone(version))
      throw new Failure(
        "requirements-graph",
        "needs.json 缺少 current_version：" + document.current_version,
        { current_version: document.current_version },
      );
    const needs: Map<string, GraphNeed> = new Map();
    for (const [key, raw] of version.value.needs) {
      if (key !== raw.id)
        throw new Failure(
          "requirements-graph",
          "needs.json 的 need 键与 id 不一致：" + key,
          {
            key,
          },
        );
      const {
        is_import: isImport,
        implements_back: implementsBack,
        ...fields
      }: RawNeed = raw;
      needs.set(raw.id, { ...fields, isImport, implementsBack });
    }
    return new RequirementsGraph(needs);
  }
}

/** @anchor cli-boundary */
export class RequirementsGraph {
  private readonly needs: ReadonlyMap<string, GraphNeed>;
  private readonly typed: ReadonlyMap<string, readonly string[]>;

  /**
   * @fallback 首次遇到某个需求类型时创建对应索引桶。
   */
  public constructor(needs: ReadonlyMap<string, GraphNeed>) {
    this.needs = needs;
    const typed: Map<string, string[]> = new Map();
    for (const need of needs.values()) {
      const bucket: string[] = typed.get(need.type) ?? [];
      bucket.push(need.id);
      typed.set(need.type, bucket);
    }
    for (const bucket of typed.values())
      bucket.sort((left: string, right: string): number =>
        left.localeCompare(right),
      );
    this.typed = typed;
  }

  /**
   * @anchor cli-boundary
   * @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  public need(id: string): GraphNeed {
    const need: Option.Option<GraphNeed> = Option.fromNullishOr(
      this.needs.get(id),
    );
    if (Option.isNone(need))
      throw new Failure("requirements-graph", "需求图不存在条目：" + id, {
        id,
      });
    return need.value;
  }

  /**
   * @passthrough-exempt 只读判断 need 是否存在，供关系上下文跳过缺失目标。
   * @anchor cli-boundary
   */
  public has(id: string): boolean {
    return this.needs.has(id);
  }

  /** @anchor cli-boundary */
  public ids(): readonly string[] {
    return [...this.needs.keys()].sort((left: string, right: string): number =>
      left.localeCompare(right, "en"),
    );
  }

  /**
   * @anchor cli-boundary
   * @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  public all(): readonly GraphNeed[] {
    return this.ids().map(
      /**
       * @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
       */
      (id: string): GraphNeed => this.need(id),
    );
  }

  /**
   * @anchor cli-boundary
   * @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  public ofType(type: string): readonly GraphNeed[] {
    const ids: Option.Option<readonly string[]> = Option.fromUndefinedOr(
      this.typed.get(type),
    );
    return Option.toArray(ids)
      .flat()
      .map(
        /** @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。 */
        (id: string): GraphNeed => this.need(id),
      );
  }
}
