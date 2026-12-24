import { Failure } from "./Failure.ts";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute, join, posix } from "node:path";
import { Option, Record as EffectRecord } from "effect";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import { Git } from "./Git.ts";
import {
  project,
  matchesFile,
  ArchitectureReachability,
  type ArchitectureSnapshot,
  type ArchitectureContainer,
  type ArchitectureElement,
  type ArchitectureReviewLocation,
  type ArchitectureReviewTarget,
  type ArchitectureSpecificationLink,
  type ArchitectureDeclarations,
} from "./Project.ts";
import { SourceText, type SourceFragment } from "./source-text.ts";
import ts from "typescript";
import { TypeScriptProjection } from "./TypeScriptProjection.ts";
import { RequirementsFingerprint } from "./RequirementsFingerprint.ts";
import { RequirementsConfig } from "./RequirementsConfig.ts";

interface TextBinding {
  readonly kind: SourceBindingKind.Typescript;
  readonly relativePath: string;
  readonly selector: string;
}

interface ArchitectureBinding {
  readonly kind: SourceBindingKind.Architecture;
  readonly element: string;
}

enum SourceBindingKind {
  Typescript = "typescript",
  Architecture = "architecture",
  File = "file",
}
enum SourceNeedType {
  Source = "source",
  Design = "design",
  Implementation = "implementation",
  Verification = "verification",
}

interface SourceBinding {
  readonly kind: SourceBindingKind;
  readonly target: string;
  readonly selector: string;
}

interface SourceNeed {
  readonly id: string;
  readonly type: SourceNeedType;
  readonly title: string;
  readonly status: string;
  readonly implements: readonly string[];
  readonly content: string;
}

interface SourceNeedFields {
  readonly id: z.ZodUUID;
  readonly type: z.ZodType<SourceNeedType>;
  readonly title: z.ZodString;
  readonly status: z.ZodString;
  readonly implements: z.ZodArray<z.ZodUUID>;
  readonly content: z.ZodString;
}

interface BoundNeed extends SourceNeed {
  readonly original: Option.Option<string>;
  readonly bindings: readonly SourceBinding[];
}

interface ParsedBoundNeed extends SourceNeed {
  readonly source: Option.Option<string>;
}

interface HistoricalFileBinding {
  readonly kind: "file";
  readonly relativePath: string;
}

interface HistoricalNeed extends SourceNeed {
  readonly bindings: readonly SourceBinding[];
}

interface BindingEnvelope {
  readonly current_version: string;
  readonly versions: object;
}

interface HistoricalBindingVersion {
  readonly needs: ReadonlyMap<string, BoundNeed>;
}

interface HistoricalBindingVersions {
  readonly "1": HistoricalBindingVersion;
}

interface HistoricalBindingDocument {
  readonly current_version: "1";
  readonly versions: HistoricalBindingVersions;
}

interface BindingVersion {
  readonly needs: ReadonlyMap<string, BoundNeed>;
  readonly designs: ReadonlyMap<string, readonly SourceBinding[]>;
  readonly historical: boolean;
}

interface BindingDocument {
  readonly current_version: string;
  readonly versions: ReadonlyMap<string, BindingVersion>;
}

interface RequirementsSlice {
  readonly relativePath: string;
  readonly kind: SourceBindingKind;
  readonly selector: string;
  readonly fragments: readonly SourceFragment[];
}

interface ProjectionRelocation {
  readonly paths: ReadonlyMap<string, string>;
  readonly locations: ReadonlyMap<string, readonly SourceFragment[]>;
}

interface ProjectionFingerprints {
  readonly projectionFingerprints: ReadonlyMap<string, string>;
}

export interface RequirementsInventorySlice extends RequirementsSlice {
  readonly body: string;
}

interface RequirementsSubject {
  readonly relativePath: string;
  readonly domains: readonly string[];
}

export interface RequirementsOwnership {
  readonly unassigned: readonly string[];
  readonly pending: readonly string[];
  readonly pendingFiles: readonly string[];
}

export interface RequirementsCoverage extends RequirementsOwnership {
  readonly unbound: readonly string[];
  readonly subjects: readonly RequirementsSubject[];
}

interface CoverageScope {
  readonly domains: ReadonlySet<string>;
  readonly parents: ArchitectureReachability;
  readonly pendingCode: ReadonlySet<string>;
  readonly required: ReadonlySet<string>;
  readonly architecture: ReadonlySet<string>;
}

/** @anchor cli-boundary */
export class RequirementsSources {
  private constructor(
    private readonly repositoryFullPath: string,
    private readonly revision: Option.Option<string>,
    private readonly bindings: BindingVersion,
    private readonly model: ArchitectureDeclarations,
    private readonly files: readonly string[],
    private readonly reviewTargets: ReadonlyMap<
      string,
      readonly ArchitectureReviewTarget[]
    >,
  ) {}

  public static projectionFingerprints(
    sourcesFullPath: string,
  ): ReadonlyMap<string, string> {
    const schema: z.ZodType<ProjectionFingerprints> = z.object({
      projectionFingerprints: z
        .record(z.string(), z.string())
        .transform(
          (entries: Record<string, string>): ReadonlyMap<string, string> =>
            new Map(EffectRecord.toEntries(entries)),
        ),
    });
    const document: ProjectionFingerprints = schema.parse(
      JSON.parse(readFileSync(sourcesFullPath, "utf8")),
    );
    return document.projectionFingerprints;
  }

  /**
   * @throws {Failure<"architecture-model", { models: string[]; }>} LikeC4 项目必须包含唯一的 model.c4。
   * @throws {Failure<string, object>} 架构模型解析失败。
   * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  public static async load(
    repositoryFullPath: string,
    revision: Option.Option<string>,
  ): Promise<RequirementsSources> {
    const version: BindingVersion = RequirementsSources.version(
      repositoryFullPath,
      revision,
    );
    const { model, files }: ArchitectureSnapshot = await project().architecture(
      repositoryFullPath,
      revision,
    );
    return new RequirementsSources(
      repositoryFullPath,
      revision,
      version,
      model,
      files,
      await model.reviewTargets(),
    );
  }

  public ownership(): RequirementsOwnership {
    return this.ownershipOf(
      this.files,
      RequirementsSources.coverageScope(this.model),
    );
  }

  /**
   * @throws {Failure<"requirements-sources", { target: string; selector: string; }>} 切片不存在。
   * @throws {Failure<"requirements-sources", { target: string; }>} 架构锚定目标不存在。
   * @throws {Failure<"requirements-sources", { relativePath: string; }>} 不属于审计正文受管格式。
   * @throws {Failure<"typescript-source-invalid", { diagnostics: readonly ts.Diagnostic[]; }>} TypeScript 源码解析失败。
   * @throws {Failure<"typescript-source", {}>} 切片选择器歧义。
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  public coverage(): RequirementsCoverage {
    const {
      repositoryFullPath,
      revision,
      bindings: version,
      model,
    }: RequirementsSources = this;
    const paths: readonly string[] = this.files;
    const bound: ReadonlySet<string> = new Set(
      [
        ...[...version.designs.values()],
        ...[...version.needs.values()].map(
          (need: BoundNeed): readonly SourceBinding[] => need.bindings,
        ),
      ].flatMap((bindings: readonly SourceBinding[]): readonly string[] =>
        bindings.map(
          (binding: SourceBinding): string =>
            binding.kind + ":" + binding.target + "#" + binding.selector,
        ),
      ),
    );
    const scope: CoverageScope = RequirementsSources.coverageScope(model);
    const { domains, parents, required, architecture }: CoverageScope = scope;
    const declarations: readonly string[] = model.elements
      .filter((element: ArchitectureElement): boolean =>
        required.has(element.id),
      )
      .flatMap(
        (element: ArchitectureElement): readonly string[] => element.files,
      );
    const expected: readonly string[] = paths.filter(
      (relativePath: string): boolean =>
        (relativePath.startsWith("tools/") && relativePath.endsWith(".c4")) ||
        ([".ts", ".tsx"].some((extension: string): boolean =>
          relativePath.endsWith(extension),
        ) &&
          declarations.some((declaration: string): boolean =>
            matchesFile(relativePath, declaration),
          )),
    );
    const available: readonly RequirementsSlice[] = RequirementsSources.slices(
      expected,
      RequirementsSources.readMany(
        repositoryFullPath,
        expected.filter(
          (relativePath: string): boolean => !relativePath.endsWith(".c4"),
        ),
        revision,
      ),
      Option.some(this.reviewTargets),
    ).filter(
      (slice: RequirementsSlice): boolean =>
        slice.kind !== SourceBindingKind.Architecture ||
        architecture.has(slice.selector),
    );
    const boundSlices: readonly RequirementsSlice[] = available.filter(
      (slice: RequirementsSlice): boolean =>
        bound.has(
          slice.kind +
            ":" +
            (slice.kind === SourceBindingKind.Architecture
              ? slice.selector
              : slice.relativePath) +
            "#" +
            slice.selector,
        ),
    );
    return {
      unbound: [
        ...new Set(
          available
            .filter(
              (slice: RequirementsSlice): boolean =>
                !(slice.kind === SourceBindingKind.Typescript
                  ? slice.fragments.every((fragment: SourceFragment): boolean =>
                      boundSlices.some(
                        (boundSlice: RequirementsSlice): boolean =>
                          boundSlice.kind === SourceBindingKind.Typescript &&
                          boundSlice.relativePath === slice.relativePath &&
                          boundSlice.fragments.some(
                            (boundFragment: SourceFragment): boolean =>
                              boundFragment.start <= fragment.start &&
                              fragment.end <= boundFragment.end,
                          ),
                      ),
                    )
                  : bound.has(
                      "architecture:" + slice.selector + "#" + slice.selector,
                    )) &&
                !(
                  version.historical &&
                  (bound.has(
                    "file:" + slice.relativePath + "#" + slice.relativePath,
                  ) ||
                    bound.has(
                      "architecture:" + slice.selector + "#" + slice.selector,
                    ))
                ),
            )
            .map(
              (slice: RequirementsSlice): string =>
                slice.relativePath + "#" + slice.selector,
            ),
        ),
      ],
      ...this.ownershipOf(paths, scope),
      subjects: expected.map((relativePath: string): RequirementsSubject => {
        const owners: ArchitectureElement[] = model.elements.filter(
          (element: ArchitectureElement): boolean =>
            element.files.some((declaration: string): boolean =>
              matchesFile(relativePath, declaration),
            ),
        );
        const related: Set<string> = new Set(
          owners.map((element: ArchitectureElement): string => element.id),
        );
        for (const edge of model.edges)
          if (related.has(edge.source) && required.has(edge.target))
            related.add(edge.target);
        const ancestors: ReadonlySet<string> = parents.expand(related);
        const linked: ReadonlySet<string> = new Set(
          model.specificationLinks
            .filter(
              (edge: ArchitectureSpecificationLink): boolean =>
                ancestors.has(edge.source) && domains.has(edge.target),
            )
            .map((edge: ArchitectureSpecificationLink): string => edge.target),
        );
        return {
          relativePath,
          domains: model.elements
            .filter((element: ArchitectureElement): boolean =>
              linked.has(element.id),
            )
            .flatMap(
              (element: ArchitectureElement): readonly string[] =>
                element.files,
            ),
        };
      }),
    };
  }

  private ownershipOf(
    paths: readonly string[],
    { domains, pendingCode, required }: CoverageScope,
  ): RequirementsOwnership {
    const { bindings, model }: RequirementsSources = this;
    const typescriptPaths: readonly string[] = paths.filter(
      (relativePath: string): boolean =>
        relativePath.endsWith(".ts") || relativePath.endsWith(".tsx"),
    );
    const pendingDeclarations: readonly string[] = model.elements
      .filter((element: ArchitectureElement): boolean =>
        pendingCode.has(element.id),
      )
      .flatMap(
        (element: ArchitectureElement): readonly string[] => element.files,
      );
    const boundTargets: ReadonlySet<string> = new Set(
      [...bindings.designs.values()].flatMap(
        (design: readonly SourceBinding[]): readonly string[] =>
          design.map((binding: SourceBinding): string => binding.target),
      ),
    );
    return {
      unassigned: model.containers
        .filter(
          (container: ArchitectureContainer): boolean =>
            !required.has(container.id) &&
            !pendingCode.has(container.id) &&
            typescriptPaths.some((relativePath: string): boolean =>
              relativePath.startsWith(container.sourceRelativePath + "/"),
            ),
        )
        .map((container: ArchitectureContainer): string => container.id),
      pending: model.elements
        .filter((element: ArchitectureElement): boolean =>
          model.specificationLinks.some(
            (edge: ArchitectureSpecificationLink): boolean =>
              edge.target === element.id && !domains.has(edge.target),
          ),
        )
        .flatMap(
          (element: ArchitectureElement): readonly string[] => element.files,
        ),
      pendingFiles: typescriptPaths.filter(
        (relativePath: string): boolean =>
          !boundTargets.has(relativePath) &&
          pendingDeclarations.some((declaration: string): boolean =>
            matchesFile(relativePath, declaration),
          ),
      ),
    };
  }

  private static connectReviewScope(
    model: ArchitectureDeclarations,
    pendingReach: ArchitectureReachability,
    requiredReach: ArchitectureReachability,
    pendingSeeds: ReadonlySet<string>,
    testContainers: ReadonlySet<string>,
    tests: ReadonlySet<string>,
  ): ReadonlySet<string> {
    for (const edge of model.edges)
      if (testContainers.has(edge.source))
        pendingReach.connect(edge.target, edge.source);
    const pendingCode: ReadonlySet<string> = pendingReach.expand(pendingSeeds);
    const blockedTests: Set<string> = new Set();
    for (const edge of model.edges)
      if (pendingCode.has(edge.target)) blockedTests.add(edge.source);
    for (const edge of model.edges)
      if (tests.has(edge.source) && !blockedTests.has(edge.source))
        requiredReach.connect(edge.target, edge.source);
    return pendingCode;
  }

  private static coverageScope(model: ArchitectureDeclarations): CoverageScope {
    const domains: ReadonlySet<string> = new Set(
      model.elements
        .filter((element: ArchitectureElement): boolean =>
          element.files.some((relativePath: string): boolean =>
            relativePath.startsWith("requirements/sources/"),
          ),
        )
        .map((element: ArchitectureElement): string => element.id),
    );
    const requiredSeeds: ReadonlySet<string> = new Set(
      model.specificationLinks
        .filter((edge: ArchitectureSpecificationLink): boolean =>
          domains.has(edge.target),
        )
        .map((edge: ArchitectureSpecificationLink): string => edge.source),
    );
    const pendingSeeds: ReadonlySet<string> = new Set(
      model.specificationLinks
        .filter(
          (edge: ArchitectureSpecificationLink): boolean =>
            !domains.has(edge.target),
        )
        .map((edge: ArchitectureSpecificationLink): string => edge.source),
    );
    const testContainers: ReadonlySet<string> = new Set(
      model.containers
        .filter((container: ArchitectureContainer): boolean =>
          container.sourceRelativePath.startsWith("test/"),
        )
        .map((container: ArchitectureContainer): string => container.id),
    );
    const tests: ReadonlySet<string> = new Set([
      ...testContainers,
      ...model.elements
        .filter(
          (element: ArchitectureElement): boolean => element.purpose === "test",
        )
        .map((element: ArchitectureElement): string => element.id),
    ]);
    const parents: ArchitectureReachability = new ArchitectureReachability();
    const pendingReach: ArchitectureReachability =
      new ArchitectureReachability();
    const requiredReach: ArchitectureReachability =
      new ArchitectureReachability();
    for (const element of model.elements) {
      if (Option.isSome(element.parentId)) {
        parents.connect(element.id, element.parentId.value);
        pendingReach.connect(element.parentId.value, element.id);
        requiredReach.connect(element.parentId.value, element.id);
      }
    }
    const pendingCode: ReadonlySet<string> =
      RequirementsSources.connectReviewScope(
        model,
        pendingReach,
        requiredReach,
        pendingSeeds,
        testContainers,
        tests,
      );
    const required: ReadonlySet<string> = requiredReach.expand(requiredSeeds);
    const architecture: Set<string> = parents.expand(
      new Set([...required, ...domains]),
    );
    for (const edge of model.edges)
      if (architecture.has(edge.source))
        architecture.add("relation::" + edge.source + "->" + edge.target);
    return { domains, parents, pendingCode, required, architecture };
  }

  /**
   * @anchor cli-boundary
   * @throws {Failure<"requirements-sources", { id: string; }>} 需求绑定 key 与 id 不一致。
   * @throws {Failure<"requirements-sources", { target: string; selector: string; }>} 切片不存在。
   * @throws {Failure<"requirements-sources", { target: string; }>} 架构锚定目标不存在。
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   * @throws {Failure<"typescript-source-invalid", { diagnostics: readonly ts.Diagnostic[]; }>} TypeScript 源码解析失败。
   * @throws {Failure<"typescript-source", {}>} 切片选择器歧义。
   * @fallback 只有登记了设计投影的条目才有锚定正文，其余条目的锚定正文为空。
   */
  public async generate(
    outputRelativePath: string,
    relocatedPaths: ReadonlyMap<string, string> = new Map(),
  ): Promise<void> {
    const {
      repositoryFullPath,
      revision,
      bindings: version,
      reviewTargets,
    }: RequirementsSources = this;
    const relocation: ProjectionRelocation = {
      paths: relocatedPaths,
      locations: new Map(
        [...this.model.reviewLocations()].map(
          ([relativePath, fields]: [
            string,
            readonly ArchitectureReviewLocation[],
          ]): [string, readonly SourceFragment[]] => [
            relativePath,
            RequirementsSources.architectureLocations(
              fields,
              this.files,
              relocatedPaths,
            ),
          ],
        ),
      ),
    };
    const needs: Map<string, SourceNeed> = new Map();
    const originalPaths: readonly string[] = [
      ...new Set(
        [...version.needs.values()].flatMap(
          (need: BoundNeed): readonly string[] => [
            ...Option.toArray(need.original),
            ...need.bindings
              .filter(
                (binding: SourceBinding): boolean =>
                  binding.kind === SourceBindingKind.File,
              )
              .map((binding: SourceBinding): string => binding.target),
          ],
        ),
      ),
    ];
    const originals: Map<string, string> = RequirementsSources.readMany(
      repositoryFullPath,
      originalPaths,
      revision,
    );
    for (const [relativePath, content] of originals)
      originals.set(
        relativePath,
        content.replaceAll("\r\n", "\n").replaceAll("\r", "\n"),
      );
    const boundRelativePaths: readonly string[] = [
      ...new Set(
        [...version.designs.values()].flatMap(
          (bindings: readonly SourceBinding[]): readonly string[] =>
            bindings
              .filter(
                (binding: SourceBinding): boolean =>
                  binding.kind !== SourceBindingKind.Architecture,
              )
              .map((binding: SourceBinding): string => binding.target),
        ),
      ),
    ];
    const projectionPaths: readonly string[] = [
      ...new Set([
        ...boundRelativePaths,
        ...Array.from(reviewTargets.values()).flatMap(
          (targets: readonly ArchitectureReviewTarget[]): readonly string[] =>
            targets.map(
              (target: ArchitectureReviewTarget): string => target.relativePath,
            ),
        ),
      ]),
    ];
    const sources: ReadonlyMap<string, string> = RequirementsSources.readMany(
      repositoryFullPath,
      projectionPaths,
      revision,
    );
    const slices: ReadonlyMap<string, readonly RequirementsSlice[]> =
      Map.groupBy(
        RequirementsSources.slices(boundRelativePaths, sources, Option.none()),
        (slice: RequirementsSlice): string => slice.relativePath,
      );
    const anchors: Map<string, string> = new Map();
    const projectionFingerprints: Map<string, string> = new Map();
    for (const [id, bindings] of version.designs) {
      anchors.set(
        id,
        RequirementsSources.render(bindings, reviewTargets, slices, sources),
      );
      projectionFingerprints.set(
        id,
        RequirementsFingerprint.coverage(
          bindings
            .map(
              /**
               * @throws {Failure<"requirements-sources", { target: string; selector: string; }>} 切片不存在。
               * @throws {Failure<"requirements-sources", { target: string; }>} 架构锚定目标不存在。
               */
              (binding: SourceBinding): string =>
                JSON.stringify([
                  binding.kind,
                  binding.selector,
                  binding.kind === SourceBindingKind.Typescript
                    ? RequirementsSources.relocatedPath(
                        binding.target,
                        relocatedPaths,
                      )
                    : binding.target,
                  RequirementsSources.render(
                    [binding],
                    reviewTargets,
                    slices,
                    sources,
                    Option.some(relocation),
                  ),
                ]),
            )
            .sort(),
        ),
      );
    }
    for (const [id, bound] of version.needs) {
      if (id !== bound.id)
        throw new Failure(
          "requirements-sources",
          "需求绑定 key 与 id 不一致：" + id,
          { id },
        );
      const { original, bindings, ...need }: BoundNeed = bound;
      needs.set(id, {
        ...need,
        ...(version.historical ? {} : { anchors: anchors.get(id) ?? "" }),
        content:
          need.content +
          "\n\n" +
          (version.historical
            ? bindings
                .map(
                  /**
                   * @throws {Failure<"requirements-sources", { target: string; selector: string; }>} 切片不存在。
                   * @throws {Failure<"requirements-sources", { target: string; }>} 架构锚定目标不存在。
                   */
                  (binding: SourceBinding): string =>
                    binding.kind === SourceBindingKind.File
                      ? binding.target +
                        "\n\n.. code-block:: text\n\n   " +
                        Option.getOrThrow(
                          Option.fromNullishOr(originals.get(binding.target)),
                        ).replaceAll("\n", "\n   ")
                      : RequirementsSources.render(
                          [binding],
                          reviewTargets,
                          slices,
                          sources,
                        ),
                )
                .join("\n\n")
            : "") +
          Option.match(original, {
            onNone: (): string => "",
            onSome: (relativePath: string): string =>
              relativePath +
              "\n\n.. code-block:: text\n\n   " +
              Option.getOrThrow(
                Option.fromNullishOr(originals.get(relativePath)),
              ).replaceAll("\n", "\n   "),
          }),
      });
    }
    await mkdir(dirname(join(repositoryFullPath, outputRelativePath)), {
      recursive: true,
    });
    await writeFileAtomic(
      join(repositoryFullPath, outputRelativePath),
      JSON.stringify({
        current_version: "1",
        versions: { "1": { needs: Object.fromEntries(needs) } },
        anchors: Object.fromEntries(anchors),
        projectionFingerprints: Object.fromEntries(projectionFingerprints),
      }),
    );
  }

  private static needMap(
    this: void,
    needs: Record<string, BoundNeed>,
  ): ReadonlyMap<string, BoundNeed> {
    return new Map(EffectRecord.toEntries(needs));
  }

  /**
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  private static version(
    repositoryFullPath: string,
    revision: Option.Option<string>,
  ): BindingVersion {
    const relativePathSchema: z.ZodType<string> = z
      .string()
      .min(1)
      .refine(
        (value: string): boolean =>
          !isAbsolute(value) &&
          !value.includes("\\") &&
          posix.normalize(value) === value &&
          value !== ".." &&
          !value.startsWith("../"),
      );
    const bindingSchema: z.ZodType<SourceBinding> = z.union([
      z
        .object({
          kind: z.literal(SourceBindingKind.Typescript),
          relativePath: relativePathSchema,
          selector: z.string().min(1),
        })
        .strict()
        .refine(
          (binding: TextBinding): boolean =>
            binding.relativePath.endsWith(".ts") ||
            binding.relativePath.endsWith(".tsx"),
          "绑定格式超出受管正文范围",
        )
        .transform((binding: TextBinding): SourceBinding => ({
          kind: binding.kind,
          target: binding.relativePath,
          selector: binding.selector,
        })),
      z
        .object({
          kind: z.literal(SourceBindingKind.Architecture),
          element: z.string().min(1),
        })
        .transform((binding: ArchitectureBinding): SourceBinding => ({
          kind: binding.kind,
          target: binding.element,
          selector: binding.element,
        })),
    ]);
    const needFields: SourceNeedFields = {
      id: z.uuidv4(),
      type: z.enum([
        SourceNeedType.Source,
        SourceNeedType.Design,
        SourceNeedType.Implementation,
        SourceNeedType.Verification,
      ]),
      title: z.string().min(1),
      status: z.string().min(1),
      implements: z.array(z.uuidv4()),
      content: z.string().min(1),
    };
    const needSchema: z.ZodType<BoundNeed> = z
      .object({
        ...needFields,
        source: relativePathSchema
          .refine(
            (relativePath: string): boolean =>
              relativePath.startsWith("requirements/sources/") &&
              relativePath.endsWith(".md"),
            "原文来源必须位于 requirements/sources 的 Markdown 文件",
          )
          .optional()
          .transform(Option.fromNullishOr),
      })
      .strict()
      .refine(
        (need: ParsedBoundNeed): boolean =>
          need.type === SourceNeedType.Source
            ? Option.isSome(need.source)
            : Option.isNone(need.source),
        "只有设计层持有代码与架构锚定；原文只登记其来源",
      )
      .transform((need: ParsedBoundNeed): BoundNeed => {
        return {
          id: need.id,
          type: need.type,
          title: need.title,
          status: need.status,
          implements: need.implements,
          content: need.content,
          original: need.source,
          bindings: [],
        };
      });
    const envelope: BindingEnvelope = z
      .object({
        current_version: z.enum(["1", "2"]),
        versions: z.looseObject({}),
      })
      .strict()
      .parse(
        JSON.parse(
          Option.getOrThrow(
            Option.fromUndefinedOr(
              RequirementsSources.readMany(
                repositoryFullPath,
                [RequirementsConfig.bindingsRelativePath],
                revision,
              ).get(RequirementsConfig.bindingsRelativePath),
            ),
          ),
        ),
      );
    if (envelope.current_version === "1" && Option.isSome(revision)) {
      const historicalBinding: z.ZodType<SourceBinding> = z.union([
        z
          .object({ kind: z.literal("file"), relativePath: relativePathSchema })
          .strict()
          .transform((binding: HistoricalFileBinding): SourceBinding => ({
            kind: SourceBindingKind.File,
            target: binding.relativePath,
            selector: binding.relativePath,
          })),
        z
          .object({
            kind: z.literal(SourceBindingKind.Architecture),
            element: z.string().min(1),
          })
          .strict()
          .transform((binding: ArchitectureBinding): SourceBinding => ({
            kind: SourceBindingKind.Architecture,
            target: binding.element,
            selector: binding.element,
          })),
      ]);
      const historicalNeed: z.ZodType<BoundNeed> = z
        .object({
          ...needFields,
          bindings: z.array(historicalBinding).min(1),
        })
        .strict()
        .transform((need: HistoricalNeed): BoundNeed => ({
          ...need,
          original: Option.none(),
        }));
      const historical: HistoricalBindingDocument = z
        .object({
          current_version: z.literal("1"),
          versions: z
            .object({
              "1": z
                .object({
                  needs: z
                    .record(z.uuidv4(), historicalNeed)
                    .transform(RequirementsSources.needMap),
                })
                .strict(),
            })
            .strict(),
        })
        .strict()
        .parse(envelope);
      const { "1": version }: HistoricalBindingVersions = historical.versions;
      return {
        ...version,
        designs: new Map<string, readonly SourceBinding[]>(),
        historical: true,
      };
    }
    const document: BindingDocument = z
      .object({
        current_version: z.literal("2"),
        versions: z
          .record(
            z.literal("2"),
            z
              .object({
                needs: z
                  .record(z.string(), needSchema)
                  .transform(RequirementsSources.needMap),
                designs: z
                  .record(z.uuidv4(), z.array(bindingSchema).min(1))
                  .transform(
                    (
                      designs: Record<string, SourceBinding[]>,
                    ): ReadonlyMap<string, readonly SourceBinding[]> =>
                      new Map(EffectRecord.toEntries(designs)),
                  ),
              })
              .strict()
              .transform(
                (
                  version: Omit<BindingVersion, "historical">,
                ): BindingVersion => ({
                  ...version,
                  historical: false,
                }),
              ),
          )
          .transform(
            (
              versions: Record<string, BindingVersion>,
            ): ReadonlyMap<string, BindingVersion> =>
              new Map(EffectRecord.toEntries(versions)),
          ),
      })
      .strict()
      .parse(envelope);
    return Option.getOrThrow(
      Option.fromUndefinedOr(document.versions.get(document.current_version)),
    );
  }

  /**
   * @throws {Failure<"requirements-sources", { target: string; selector: string; }>} 切片不存在。
   * @throws {Failure<"requirements-sources", { target: string; }>} 架构锚定目标不存在。
   */
  private static render(
    bindings: readonly SourceBinding[],
    reviewTargets: ReadonlyMap<string, readonly ArchitectureReviewTarget[]>,
    slices: ReadonlyMap<string, readonly RequirementsSlice[]>,
    sources: ReadonlyMap<string, string>,
    relocation: Option.Option<ProjectionRelocation> = Option.none(),
  ): string {
    const files: Map<string, SourceFragment[]> = new Map();
    const selectors: Map<string, Set<string>> = new Map();
    for (const binding of bindings) {
      const targets: readonly ArchitectureReviewTarget[] =
        binding.kind === SourceBindingKind.Architecture
          ? Option.getOrThrowWith(
              Option.fromNullishOr(reviewTargets.get(binding.target)),
              (): Error =>
                new Failure(
                  "requirements-sources",
                  binding.target + ": 架构锚定目标不存在",
                  {
                    target: binding.target,
                  },
                ),
            )
          : Option.getOrThrowWith(
              Option.fromUndefinedOr(slices.get(binding.target)),
              (): Error =>
                new Failure(
                  "requirements-sources",
                  binding.target + ": 源码锚定目标不存在",
                  {
                    target: binding.target,
                  },
                ),
            ).filter(
              (slice: RequirementsSlice): boolean =>
                slice.kind === binding.kind &&
                slice.selector === binding.selector,
            );
      if (targets.length === 0)
        throw new Failure(
          "requirements-sources",
          binding.target + ": 切片不存在 " + binding.selector,
          { target: binding.target, selector: binding.selector },
        );
      for (const target of targets) {
        const ranges: SourceFragment[] = Option.getOrElse(
          Option.fromNullishOr(files.get(target.relativePath)),
          (): SourceFragment[] => [],
        );
        ranges.push(...target.fragments);
        files.set(target.relativePath, ranges);
        const names: Set<string> = Option.getOrElse(
          Option.fromNullishOr(selectors.get(target.relativePath)),
          (): Set<string> => new Set(),
        );
        names.add(binding.selector);
        selectors.set(target.relativePath, names);
      }
    }
    return [...files]
      .map(([relativePath, fragments]: [string, SourceFragment[]]): string => {
        const changes: readonly SourceFragment[] = Option.isSome(relocation)
          ? Option.getOrElse(
              Option.fromUndefinedOr(
                relocation.value.locations.get(relativePath),
              ),
              (): readonly SourceFragment[] => [],
            )
          : [];
        const body: string = SourceText.mergeSourceFragments(
          Option.getOrThrow(Option.fromUndefinedOr(sources.get(relativePath))),
          fragments,
          changes,
        );
        if (Option.isSome(relocation))
          return relativePath.endsWith(".c4")
            ? body
            : RequirementsSources.importTargets(
                relativePath,
                body,
                relocation.value.paths,
              );
        const names: Set<string> = Option.getOrThrow(
          Option.fromNullishOr(selectors.get(relativePath)),
        );
        return (
          relativePath +
          "#" +
          [...names].join(", ") +
          "\n\n.. code-block:: text\n\n   " +
          body.replaceAll("\n", "\n   ")
        );
      })
      .join("\n\n");
  }

  private static architectureLocations(
    fields: readonly ArchitectureReviewLocation[],
    files: readonly string[],
    relocatedPaths: ReadonlyMap<string, string>,
  ): readonly SourceFragment[] {
    return fields.map((field: ArchitectureReviewLocation): SourceFragment => {
      const values: readonly string[] = field.values.flatMap(
        (value: string): readonly string[] => {
          if (field.key === "sourcePath" || field.key === "files") {
            const pattern: string =
              field.key === "sourcePath" ? value + "/" : value;
            const members: readonly string[] = files.filter(
              (file: string): boolean => matchesFile(file, pattern),
            );
            if (members.length > 0)
              return members.map((file: string): string =>
                RequirementsSources.relocatedPath(file, relocatedPaths),
              );
          }
          const [file, ...selectors]: string[] = value.split("#");
          const destination: string = RequirementsSources.relocatedPath(
            Option.getOrThrow(Option.fromUndefinedOr(file)),
            relocatedPaths,
          );
          return [[destination, ...selectors].join("#")];
        },
      );
      return {
        start: field.start,
        end: field.end,
        content: field.key + " " + JSON.stringify([...new Set(values)].sort()),
      };
    });
  }

  private static importTargets(
    relativePath: string,
    body: string,
    relocatedPaths: ReadonlyMap<string, string>,
  ): string {
    const source: ts.SourceFile = ts.createSourceFile(
      relativePath,
      body,
      ts.ScriptTarget.Latest,
      true,
    );
    const parts: string[] = [];
    let offset: number = 0;
    for (const statement of source.statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier)
      )
        continue;
      const specifier: ts.StringLiteral = statement.moduleSpecifier;
      if (!specifier.text.startsWith("./") && !specifier.text.startsWith("../"))
        continue;
      const target: string = posix.join(
        posix.dirname(relativePath),
        specifier.text,
      );
      const destination: string = RequirementsSources.relocatedPath(
        target,
        relocatedPaths,
      );
      parts.push(
        body.slice(offset, specifier.getStart(source)),
        JSON.stringify(destination),
      );
      offset = specifier.end;
    }
    parts.push(body.slice(offset));
    return parts.join("");
  }

  /** @fallback 只有 Git 识别为重命名的文件使用新路径。 */
  private static relocatedPath(
    relativePath: string,
    relocatedPaths: ReadonlyMap<string, string>,
  ): string {
    return Option.getOrElse(
      Option.fromUndefinedOr(relocatedPaths.get(relativePath)),
      (): string => relativePath,
    );
  }

  private static architectureSlices(
    relativePath: string,
    reviewTargets: ReadonlyMap<string, readonly ArchitectureReviewTarget[]>,
    appendSlices: (value: RequirementsSlice) => void,
  ): void {
    for (const [selector, targets] of reviewTargets)
      for (const target of targets)
        if (target.relativePath === relativePath)
          appendSlices({
            kind: SourceBindingKind.Architecture,
            relativePath,
            selector,
            fragments: target.fragments,
          });
  }

  /**
   * @throws {Failure<"requirements-sources", { relativePath: string; }>} 不属于审计正文受管格式。
   * @throws {Failure<"typescript-source-invalid", { diagnostics: readonly ts.Diagnostic[]; }>} TypeScript 源码解析失败。
   * @throws {Failure<"typescript-source", {}>} 切片选择器歧义。
   */
  private static slices(
    relativePaths: readonly string[],
    sources: ReadonlyMap<string, string>,
    reviewTargets: Option.Option<
      ReadonlyMap<string, readonly ArchitectureReviewTarget[]>
    >,
  ): readonly RequirementsSlice[] {
    const slices: RequirementsSlice[] = [];
    const typescript: TypeScriptProjection = new TypeScriptProjection();
    for (const relativePath of relativePaths) {
      if (relativePath.endsWith(".ts") || relativePath.endsWith(".tsx")) {
        const content: string = Option.getOrThrow(
          Option.fromUndefinedOr(sources.get(relativePath)),
        );
        const source: ts.SourceFile = ts.createSourceFile(
          relativePath,
          content,
          ts.ScriptTarget.Latest,
          true,
        );
        for (const slice of typescript.slices(source))
          slices.push({
            kind: SourceBindingKind.Typescript,
            relativePath,
            selector: slice.selector,
            fragments: slice.fragments,
          });
      } else if (relativePath.endsWith(".c4")) {
        RequirementsSources.architectureSlices(
          relativePath,
          Option.getOrThrow(reviewTargets),
          slices.push.bind(slices),
        );
      } else
        throw new Failure(
          "requirements-sources",
          relativePath + ": 不属于审计正文受管格式",
          {
            relativePath,
          },
        );
    }
    return slices;
  }

  /**
   * @throws {Failure<"architecture-model", {}>} LikeC4 项目必须包含唯一的 model.c4。
   * @throws {Failure<"typescript-source", {}>} 切片选择器歧义。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   * @throws {Failure<string, object>} 架构审查目标读取失败。
   */
  public static async inventory(
    repositoryFullPath: string,
    relativePaths: readonly string[],
  ): Promise<readonly RequirementsInventorySlice[]> {
    const reviewTargets: Option.Option<
      ReadonlyMap<string, readonly ArchitectureReviewTarget[]>
    > = relativePaths.some((relativePath: string): boolean =>
      relativePath.endsWith(".c4"),
    )
      ? Option.some(
          await (
            await project().architecture(repositoryFullPath, Option.none())
          ).model.reviewTargets(),
        )
      : Option.none();
    const sources: ReadonlyMap<string, string> = RequirementsSources.readMany(
      repositoryFullPath,
      relativePaths,
      Option.none(),
    );
    return RequirementsSources.slices(
      relativePaths,
      sources,
      reviewTargets,
    ).map((slice: RequirementsSlice): RequirementsInventorySlice => ({
      ...slice,
      body: SourceText.mergeSourceFragments(
        Option.getOrThrow(
          Option.fromUndefinedOr(sources.get(slice.relativePath)),
        ),
        slice.fragments,
      ),
    }));
  }

  /**
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  private static readMany(
    repositoryFullPath: string,
    relativePaths: readonly string[],
    revision: Option.Option<string>,
  ): Map<string, string> {
    return Option.match(revision, {
      onSome:
        /**
         * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
         * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
         */
        (tree: string): Map<string, string> => {
          const objects: ReadonlyMap<string, string> = Git.blobs(
            repositoryFullPath,
            relativePaths.map(
              (relativePath: string): string => tree + ":" + relativePath,
            ),
          );
          return new Map(
            relativePaths.map(
              (relativePath: string): readonly [string, string] => [
                relativePath,
                Option.getOrThrow(
                  Option.fromUndefinedOr(
                    objects.get(tree + ":" + relativePath),
                  ),
                ),
              ],
            ),
          );
        },
      onNone: (): Map<string, string> =>
        new Map(
          relativePaths.map(
            (relativePath: string): readonly [string, string] => [
              relativePath,
              readFileSync(join(repositoryFullPath, relativePath), "utf8"),
            ],
          ),
        ),
    });
  }
}
