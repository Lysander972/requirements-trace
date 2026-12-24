import { Failure } from "./Failure.ts";
import { posix } from "node:path";
import type {
  LikeC4LanguageServices,
  LikeC4SharedServices,
} from "@likec4/language-server";
import { z } from "zod";
import { Option } from "effect";
import escapeStringRegexp from "escape-string-regexp";
import type { IForbiddenRuleType } from "dependency-cruiser";
import type {
  EdgeModel,
  ElementModel,
  LikeC4ViewModel,
  RelationshipModel,
} from "@likec4/core/model";
import type { ReadonlyDeep } from "type-fest";
import type {
  SourceFragment as ReviewFragment,
  SourceRange as ReviewRange,
} from "./source-text.ts";

/** @anchor architecture-metadata */
// jscpd:ignore-start — LikeC4 声明类别与脚本值类型是不同词表，归一化枚举成员会抹去语义。
export enum CodeRole {
  // 检视需读取 Git 基线的旧字段，当前树的源码检查拒绝未分类引用。
  Unclassified = "code",
  Classes = "classes",
  Interfaces = "interfaces",
  Methods = "methods",
  StaticMethods = "staticMethods",
  PrivateMethods = "privateMethods",
  PrivateStaticMethods = "privateStaticMethods",
  Signatures = "signatures",
  ApplicationServices = "applicationServices",
  PresentationAdapters = "presentationAdapters",
}

// jscpd:ignore-end
export interface ArchitectureBinding {
  readonly role: CodeRole;
  readonly relativePath: string;
  readonly selector: string;
}

export interface ArchitectureElement {
  id: string;
  parentId: Option.Option<string>;
  kind: string;
  description: Option.Option<string>;
  purpose: ArchitecturePurpose;
  files: string[];
  entries: string[];
  publicFiles: string[];
  code: ArchitectureBinding[];
  workerFunctions: string[];
  textExempt: boolean;
  testStrategy: Option.Option<TestStrategy>;
  floorOpen: boolean;
  decision: Option.Option<string>;
  hash: Option.Option<string>;
  directLifecycle: readonly ArchitectureLifecycle[];
  aggregateLifecycle: readonly ArchitectureLifecycle[];
  lifecycleDeclared: boolean;
  readonly boundedContext: Option.Option<string>;
  readonly domainLayer: Option.Option<DomainLayer>;
  readonly states: readonly StateDeclaration[];
}

/** @anchor architecture-lifecycle-contract */
export enum ArchitectureLifecycle {
  Pure = "pure",
  Process = "process",
  Component = "component",
  Workspace = "workspace",
  WorkspaceFileGeneration = "workspace-file-generation",
  Request = "request",
}

// jscpd:ignore-start — 领域层与生命周期是两个独立维度，枚举形状相同但取值和校验规则不同。
export enum DomainLayer {
  Domain = "domain",
  Application = "application",
  Infrastructure = "infrastructure",
  Presentation = "presentation",
  Composition = "composition",
  Shared = "shared",
}

// jscpd:ignore-end
export enum StateKind {
  SourceTree = "sourceTree",
  ResultCache = "resultCache",
  TaskQueue = "taskQueue",
  Resource = "resource",
  Subscription = "subscription",
  Index = "index",
  Draft = "draft",
  Journal = "journal",
}

export interface StateDeclaration {
  readonly kind: StateKind;
  readonly lifecycle: ArchitectureLifecycle;
  readonly content: string;
  readonly responsibility: string;
  readonly eviction: string;
}

/** @anchor test-strategy-contract */
enum TestStrategy {
  High = "high",
  Standard = "standard",
  Boundary = "boundary",
}

/** @anchor architecture-metadata */
export enum ArchitectureEdgeKind {
  Plain = "plain",
  Pending = "pending",
  Runtime = "runtime",
}

/** @anchor architecture-metadata */
export interface ArchitectureEdge {
  readonly source: string;
  readonly target: string;
  readonly kind: ArchitectureEdgeKind;
  readonly reason: Option.Option<string>;
}

export interface ArchitectureSpecificationLink {
  readonly source: string;
  readonly target: string;
}

/** @anchor architecture-metadata */
export enum ArchitecturePurpose {
  Empty = "",
  Doc = "doc",
  Build = "build",
  Test = "test",
  Tool = "tool",
  Common = "common",
  Acl = "acl",
}

/** @anchor architecture-metadata */
export interface ArchitectureContainer extends ArchitectureElement {
  sourceRelativePath: string;
}

/** @anchor architecture-metadata */
export interface LegacyFreeze {
  readonly elementId: string;
  readonly revision: string;
}

/** @anchor architecture-metadata */
export interface ArchitectureDeclarations {
  gaps: readonly ArchitectureGap[];
  onboardingModuleViolations: readonly string[];
  sourceRelativePath: string;
  specRelativePaths: string[];
  elements: ArchitectureElement[];
  containers: ArchitectureContainer[];
  edges: readonly ArchitectureEdge[];
  specificationLinks: readonly ArchitectureSpecificationLink[];
  codeTargets: string[];
  legacyFreeze: Option.Option<LegacyFreeze>;
  rootElementId: string;
  componentDependencyLimit: Option.Option<number>;
  componentFanInLimit: Option.Option<number>;
  componentWidthLimit: Option.Option<number>;
  componentDepthLimit: Option.Option<number>;
  /**
   * @anchor dependency-acl
   */
  dependencyRules(): IForbiddenRuleType[];
  hashSites(): ReadonlyMap<string, readonly string[]>;
  guardedRelativePaths: string[];
  guardedElementIds: ReadonlySet<string>;
  reviewTargets(): Promise<
    ReadonlyMap<string, readonly ArchitectureReviewTarget[]>
  >;
  reviewLocations(): ReadonlyMap<string, readonly ArchitectureReviewLocation[]>;
}

export interface ArchitectureReviewLocation extends ReviewRange {
  readonly key: string;
  readonly values: readonly string[];
}

export interface ArchitectureReviewTarget {
  readonly relativePath: string;
  readonly fragments: readonly ReviewFragment[];
}

/** @anchor architecture-metadata */
export interface ArchitectureGap {
  readonly target: string;
  readonly reason: string;
  readonly kind: ArchitectureGapKind;
}

/** @anchor architecture-metadata */
export enum ArchitectureGapKind {
  Gap = "gap",
  Todo = "todo",
}

/** @anchor architecture-model */
interface RootSystem {
  id: string;
  sourceRelativePath: string;
  componentDependencyLimit: Option.Option<number>;
  componentFanInLimit: Option.Option<number>;
  componentWidthLimit: Option.Option<number>;
  componentDepthLimit: Option.Option<number>;
}

interface ComponentBudgetMetadata {
  componentDependencyLimit: Option.Option<number>;
  componentFanInLimit: Option.Option<number>;
  componentWidthLimit: Option.Option<number>;
  componentDepthLimit: Option.Option<number>;
}

/** @anchor review-architecture */
interface ParsedCst {
  readonly offset: number;
  readonly end: number;
}

/** @anchor review-architecture */
interface ParsedModelBlock {
  readonly elements: readonly object[];
}

/** @anchor review-architecture */
interface ParsedModelRoot {
  readonly models: readonly ParsedModelBlock[];
}

/** @anchor review-architecture */
interface ParsedElement {
  readonly name: string;
  readonly $cstNode: ReviewRange;
  readonly body: Option.Option<ParsedModelBlock>;
}

/** @anchor review-architecture */
interface ParsedReferenceName {
  readonly $refText: string;
}

/** @anchor review-architecture */
interface ParsedElementReference {
  readonly el: ParsedReferenceName;
  readonly parent: Option.Option<object>;
}

/** @anchor review-architecture */
interface ParsedExtension {
  readonly element: object;
  readonly $cstNode: ReviewRange;
  readonly body: ParsedModelBlock;
}

interface ParsedSummaryBody {
  readonly $cstNode: ReviewRange;
  readonly props: readonly object[];
}

interface ParsedSummaryElement {
  readonly $cstNode: ReviewRange;
  readonly body: Option.Option<ParsedSummaryBody>;
}

interface ParsedNodeKind {
  readonly $type: string;
}

interface ParsedSummaryProperty {
  readonly key: string;
  readonly $cstNode: ReviewRange;
}

interface ParsedMetadataBody {
  readonly elements: readonly object[];
  readonly props: readonly object[];
}

interface ParsedMetadataOwner {
  readonly body: Option.Option<ParsedMetadataBody>;
}

interface ParsedMetadataKey {
  readonly key: string;
}

interface ParsedMetadataText {
  readonly text: string;
}

interface ParsedMetadataArray {
  readonly values: readonly ParsedMetadataText[];
}

interface ParsedPathAttribute extends ParsedMetadataKey {
  readonly $cstNode: ParsedCst;
  readonly value: readonly string[];
}

interface ParsedRelationEndpoint {
  readonly $cstNode: ReviewRange;
}

interface ParsedRelation {
  readonly source: ParsedRelationEndpoint;
  readonly target: ParsedRelationEndpoint;
  readonly $cstNode: ReviewRange;
}

interface ArchitectureNodes {
  readonly gaps: ArchitectureGap[];
  readonly elements: ArchitectureElement[];
  readonly containers: ArchitectureContainer[];
  readonly specRelativePaths: string[];
  readonly freezes: LegacyFreeze[];
  readonly root: RootSystem;
  readonly isolatedPackages: string[];
}

interface ArchitectureDocument {
  readonly textDocument: Pick<
    Awaited<
      ReturnType<
        LikeC4SharedServices["workspace"]["LangiumDocuments"]["createDocument"]
      >
    >["textDocument"],
    "getText"
  >;
  readonly parseResult: Pick<
    Awaited<
      ReturnType<
        LikeC4SharedServices["workspace"]["LangiumDocuments"]["createDocument"]
      >
    >["parseResult"],
    "value"
  >;
}

interface ArchitectureWorkspace {
  readonly name: string;
  readonly uri: string;
}

/** @anchor architecture-model */
export class ArchitectureRules {
  /** @external-input-exempt 保留 Langium CST 节点实例，由各投影解析所需字段。 */
  private static acceptsAstObject(this: void, node: unknown): boolean {
    return typeof node === "object" && node !== null;
  }

  private static readonly astObject: z.ZodType<object> = z.custom<object>(
    ArchitectureRules.acceptsAstObject,
  );

  private static readonly metadataValue: z.ZodType<
    NonNullable<ReturnType<ElementModel["getMetadata"]>>
  > = z.union([z.string(), z.array(z.string())]);
  private static readonly optionalMetadataValue: z.ZodOptional<
    z.ZodType<NonNullable<ReturnType<ElementModel["getMetadata"]>>>
  > = ArchitectureRules.metadataValue.optional();
  private static readonly codeRoles: readonly CodeRole[] = [
    CodeRole.Unclassified,
    CodeRole.Classes,
    CodeRole.Interfaces,
    CodeRole.Methods,
    CodeRole.StaticMethods,
    CodeRole.PrivateMethods,
    CodeRole.PrivateStaticMethods,
    CodeRole.Signatures,
    CodeRole.ApplicationServices,
    CodeRole.PresentationAdapters,
  ];
  private static readonly stateKinds: readonly StateKind[] = [
    StateKind.SourceTree,
    StateKind.ResultCache,
    StateKind.TaskQueue,
    StateKind.Resource,
    StateKind.Subscription,
    StateKind.Index,
    StateKind.Draft,
    StateKind.Journal,
  ];
  private static readonly nodeMetadata: z.ZodType = z.strictObject({
    // jscpd:ignore-start — 逐字段声明 LikeC4 元数据白名单，各项由不同架构合同消费。
    checks: ArchitectureRules.optionalMetadataValue,
    componentDependencyLimit: ArchitectureRules.optionalMetadataValue,
    componentFanInLimit: ArchitectureRules.optionalMetadataValue,
    componentWidthLimit: ArchitectureRules.optionalMetadataValue,
    componentDepthLimit: ArchitectureRules.optionalMetadataValue,
    code: ArchitectureRules.optionalMetadataValue,
    classes: ArchitectureRules.optionalMetadataValue,
    interfaces: ArchitectureRules.optionalMetadataValue,
    methods: ArchitectureRules.optionalMetadataValue,
    staticMethods: ArchitectureRules.optionalMetadataValue,
    privateMethods: ArchitectureRules.optionalMetadataValue,
    privateStaticMethods: ArchitectureRules.optionalMetadataValue,
    signatures: ArchitectureRules.optionalMetadataValue,
    applicationServices: ArchitectureRules.optionalMetadataValue,
    presentationAdapters: ArchitectureRules.optionalMetadataValue,
    workerFunctions: ArchitectureRules.optionalMetadataValue,
    entries: ArchitectureRules.optionalMetadataValue,
    publicFiles: ArchitectureRules.optionalMetadataValue,
    files: ArchitectureRules.optionalMetadataValue,
    freeze: ArchitectureRules.optionalMetadataValue,
    isolates: ArchitectureRules.optionalMetadataValue,
    pending: ArchitectureRules.optionalMetadataValue,
    runtime: ArchitectureRules.optionalMetadataValue,
    sourcePath: ArchitectureRules.optionalMetadataValue,
    specPath: ArchitectureRules.optionalMetadataValue,
    textExempt: ArchitectureRules.optionalMetadataValue,
    gap: ArchitectureRules.optionalMetadataValue,
    todo: ArchitectureRules.optionalMetadataValue,
    testStrategy: ArchitectureRules.optionalMetadataValue,
    floorOpen: ArchitectureRules.optionalMetadataValue,
    decision: ArchitectureRules.optionalMetadataValue,
    hash: ArchitectureRules.optionalMetadataValue,
    boundedContext: ArchitectureRules.optionalMetadataValue,
    domainLayer: ArchitectureRules.optionalMetadataValue,
    sourceTree: ArchitectureRules.optionalMetadataValue,
    resultCache: ArchitectureRules.optionalMetadataValue,
    taskQueue: ArchitectureRules.optionalMetadataValue,
    resource: ArchitectureRules.optionalMetadataValue,
    subscription: ArchitectureRules.optionalMetadataValue,
    index: ArchitectureRules.optionalMetadataValue,
    draft: ArchitectureRules.optionalMetadataValue,
    journal: ArchitectureRules.optionalMetadataValue,
    directLifecycle: ArchitectureRules.optionalMetadataValue,
    aggregateLifecycle: ArchitectureRules.optionalMetadataValue,
    // jscpd:ignore-end
  });
  private static readonly nonBlank: z.ZodType<string> = z
    .string()
    // eslint-disable-next-line no-restricted-properties -- 架构元数据须含非空白字符，校验后保留原始声明。
    .refine((value: string): boolean => value.trim().length > 0);
  private static readonly stateDeclaration: z.ZodType<
    [ArchitectureLifecycle, string, string, string]
  > = z.tuple([
    z.enum(ArchitectureLifecycle),
    ArchitectureRules.nonBlank,
    ArchitectureRules.nonBlank,
    ArchitectureRules.nonBlank,
  ]);
  private static readonly relationMetadata: z.ZodType = z.strictObject({
    pending: ArchitectureRules.optionalMetadataValue,
    runtime: ArchitectureRules.optionalMetadataValue,
    gap: ArchitectureRules.optionalMetadataValue,
    todo: ArchitectureRules.optionalMetadataValue,
  });
  private static readonly PURPOSES: ReadonlySet<string> = new Set([
    ArchitecturePurpose.Doc,
    ArchitecturePurpose.Build,
    ArchitecturePurpose.Test,
    ArchitecturePurpose.Tool,
    ArchitecturePurpose.Common,
    ArchitecturePurpose.Acl,
  ]);

  private static lifecycleValues(
    raw: ReturnType<ElementModel["getMetadata"]>,
  ): readonly ArchitectureLifecycle[] {
    return z.array(z.enum(ArchitectureLifecycle)).min(1).parse([raw].flat());
  }

  private static readonly relativePathSchema: z.ZodString = z
    .string()
    .min(1)
    .refine(
      (value: string): boolean =>
        !value.startsWith("/") &&
        !value.includes("\\") &&
        !value.includes(":") &&
        value
          .split("/")
          .every(
            (part: string): boolean =>
              part !== ".." && part !== "." && part !== "",
          ),
      "必须是规范的工程相对路径",
    );

  private static relativePaths(
    this: void,
    raw: ReturnType<ElementModel["getMetadata"]>,
  ): string[] {
    return z
      .array(ArchitectureRules.relativePathSchema)
      .min(1)
      .parse([raw].flat());
  }

  private static optionalRelativePaths(
    raw: ReturnType<ElementModel["getMetadata"]>,
  ): string[] {
    return Option.toArray(Option.fromNullishOr(raw)).flatMap(
      ArchitectureRules.relativePaths,
    );
  }

  private static metadataStrings(
    raw: ReturnType<ElementModel["getMetadata"]>,
  ): string[] {
    const value: Option.Option<NonNullable<typeof raw>> =
      Option.fromNullishOr(raw);
    return Option.isSome(value)
      ? z.array(z.string().min(1)).min(1).parse([value.value].flat())
      : [];
  }

  private static readonly fileSchema: z.ZodString = z
    .string()
    .min(1)
    .refine(
      (value: string): boolean =>
        ArchitectureRules.relativePathSchema.safeParse(
          value.endsWith("/") ? value.slice(0, -1) : value,
        ).success,
      "文件声明必须是工程相对路径、目录或 glob",
    );

  private static readonly packageNameSchema: z.ZodString = z
    .string()
    .min(1)
    .refine(
      (value: string): boolean =>
        !value.startsWith("/") &&
        !value.startsWith("@/") &&
        !value.includes("\\") &&
        !value.includes("..") &&
        !value.includes(" ") &&
        !value.endsWith("/"),
      "被接管包必须是裸包名",
    );

  private constructor() {}

  /**
   * @anchor architecture-scope
   * @throws {Failure<"derive-rules", {}>} 规范范围不得重复或重叠。
   */
  private static checkSpecPathsOverlap(
    specRelativePaths: readonly string[],
  ): void {
    if (new Set(specRelativePaths).size !== specRelativePaths.length) {
      throw new Failure("derive-rules", "规范范围不得重复声明", {});
    }
    const orderedSpecPaths: string[] = [...specRelativePaths].sort();
    for (const [index, previous] of orderedSpecPaths.entries()) {
      const current: Option.Option<string> = Option.fromNullishOr(
        orderedSpecPaths.at(index + 1),
      );
      if (Option.isSome(current) && current.value.startsWith(previous + "/")) {
        throw new Failure("derive-rules", "规范范围不得重叠", {});
      }
    }
  }

  /**
   * @anchor architecture-scope
   * @throws {Failure<"derive-rules", { from: string; to: string; }>} 架构容器的源码范围不得重叠。
   */
  private static forbidContainerPairs(
    containers: readonly ArchitectureContainer[],
    allowed: ReadonlySet<string>,
    publicFiles: readonly string[],
  ): IForbiddenRuleType[] {
    const forbidden: IForbiddenRuleType[] = [];
    for (const from of containers) {
      for (const to of containers) {
        if (from.id === to.id) {
          continue;
        }
        if (from.sourceRelativePath === to.sourceRelativePath) {
          throw new Failure(
            "derive-rules",
            `架构容器的源码范围不得重叠：${from.id} (${from.sourceRelativePath}) 与 ${to.id} (${to.sourceRelativePath})`,
            { from: from.id, to: to.id },
          );
        }
        if (!allowed.has(`${from.id}->${to.id}`)) {
          forbidden.push({
            name: `${from.id}-to-${to.id}`,
            severity: "error",
            from: {
              path: ArchitectureRules.pattern(
                from.sourceRelativePath,
                containers,
              ),
            },
            to: {
              path: ArchitectureRules.pattern(
                to.sourceRelativePath,
                containers,
              ),
            },
          });
        }
      }
      forbidden.push({
        name: `${from.id}-outside-system`,
        severity: "error",
        from: {
          path: ArchitectureRules.pattern(from.sourceRelativePath, containers),
        },
        to: {
          pathNot: [
            ...containers.map((container) =>
              ArchitectureRules.pattern(
                container.sourceRelativePath,
                containers,
              ),
            ),
            ...publicFiles.map((file) => "^" + escapeStringRegexp(file) + "$"),
          ].join("|"),
          dependencyTypesNot: [
            "npm",
            "core",
            "npm-dev",
            "npm-optional",
            "npm-peer",
          ],
        },
      });
      if (from.publicFiles.length > 0) {
        const scope: string = ArchitectureRules.pattern(
          from.sourceRelativePath,
          containers,
        );
        forbidden.push({
          name: `${from.id}-private-files`,
          severity: "error",
          from: { pathNot: scope },
          to: {
            path: scope,
            pathNot: from.publicFiles
              .map(
                (file: string): string => "^" + escapeStringRegexp(file) + "$",
              )
              .join("|"),
          },
        });
      }
    }
    return forbidden;
  }

  /**
   * @anchor architecture-model
   * @fallback 组织元素不登记文件时按空集合处理，叶元素仍必须有文件声明。
   * @fallback 组织元素没有用途标签时使用空用途标识，文件元素在用途校验前已拒绝该状态。
   * @throws {Failure<"architecture-model-invalid", { diagnostics: ReturnType<LikeC4LanguageServices['getErrors']>; }>} LikeC4 模型存在错误。
   * @throws {Failure<string, object>} 架构模型声明无效。
   */
  public static async declarations(
    modelSource: string,
    modules: ReadonlyMap<string, string> = new Map(),
    modelRelativePath: string = "tools/architecture/model.c4",
  ): Promise<ArchitectureDeclarations> {
    const sources: ReadonlyMap<string, string> = new Map([
      [modelRelativePath, modelSource],
      ...modules,
    ]);
    const { createLanguageServices }: typeof import("@likec4/language-server") =
      await import("@likec4/language-server");
    const services: ReturnType<typeof createLanguageServices> =
      createLanguageServices();
    const instance: LikeC4LanguageServices =
      services.likec4.likec4.LanguageServices;
    try {
      const {
        WorkspaceManager,
        LangiumDocuments,
        DocumentBuilder,
      }: typeof services.shared.workspace = services.shared.workspace;
      const workspace: ArchitectureWorkspace = {
        name: "architecture",
        uri: "virtual:///workspace",
      };
      WorkspaceManager.initialize({
        capabilities: {},
        processId: null,
        rootUri: workspace.uri,
        workspaceFolders: [workspace],
      });
      await WorkspaceManager.initializeWorkspace([workspace]);
      const documents: ReadonlyMap<
        string,
        Awaited<ReturnType<typeof LangiumDocuments.createDocument>>
      > = new Map(
        [...sources].map(
          ([relativePath, source]: [string, string]): [
            string,
            Awaited<ReturnType<typeof LangiumDocuments.createDocument>>,
          ] => [
            relativePath,
            LangiumDocuments.createDocument(
              WorkspaceManager.workspaceUri.with({
                path: "/workspace/" + relativePath,
              }),
              source,
            ),
          ],
        ),
      );
      await DocumentBuilder.build([...documents.values()], {
        validation: true,
      });
      const errors: ReturnType<LikeC4LanguageServices["getErrors"]> =
        instance.getErrors();
      if (errors.length > 0) {
        throw new Failure("architecture-model-invalid", "LikeC4 模型存在错误", {
          diagnostics: errors,
        });
      }
      const model: Awaited<
        ReturnType<LikeC4LanguageServices["computedModel"]>
      > = await instance.computedModel();
      const onboardingModuleViolations: readonly string[] =
        ArchitectureRules.validateOnboardingViews(model);
      const {
        gaps,
        elements,
        containers,
        specRelativePaths,
        freezes,
        root,
        isolatedPackages,
      }: ArchitectureNodes = ArchitectureRules.nodes(model);
      const containerIds: ReadonlySet<string> = new Set<string>(
        containers.map(
          (container: ArchitectureContainer): string => container.id,
        ),
      );
      const allowed: Set<string> = new Set<string>();
      for (const relation of model.relationships()) {
        gaps.push(
          ...ArchitectureRules.gap(
            `${relation.source.id}->${relation.target.id}`,
            ArchitectureGapKind.Gap,
            relation.isTagged("gap"),
            relation.getMetadata("gap"),
          ),
          ...ArchitectureRules.gap(
            `${relation.source.id}->${relation.target.id}`,
            ArchitectureGapKind.Todo,
            relation.isTagged("todo"),
            relation.getMetadata("todo"),
          ),
        );
        allowed.add(`${relation.source.id}->${relation.target.id}`);
      }
      const edges: readonly ArchitectureEdge[] =
        ArchitectureRules.classifyEdges(
          model,
          new Set([
            ...containerIds,
            ...elements
              .filter(
                (element: ArchitectureElement): boolean =>
                  element.code.length > 0,
              )
              .map((element: ArchitectureElement): string => element.id),
          ]),
        );
      const entryPatterns: readonly string[] = elements
        .flatMap(
          (element: ArchitectureElement): readonly string[] => element.entries,
        )
        .map((entry: string): string => "^" + escapeStringRegexp(entry) + "$");
      const forbidden: IForbiddenRuleType[] = [
        {
          name: "module-unreachable",
          severity: "error",
          from: { path: ["^(?!src/)", ...entryPatterns] },
          to: {
            path: "^src/",
            pathNot: [...entryPatterns],
            reachable: false,
          },
        },
        {
          name: "unresolved",
          severity: "error",
          from: {},
          to: { couldNotResolve: true },
        },
        {
          name: "circular",
          severity: "error",
          from: {},
          to: { circular: true },
        },
      ];
      for (const packageName of isolatedPackages) {
        forbidden.push({
          name: `isolated-${packageName}`,
          severity: "error",
          from: {},
          to: { path: "node_modules/" + escapeStringRegexp(packageName) },
        });
      }
      forbidden.push(
        ...ArchitectureRules.forbidContainerPairs(
          containers,
          allowed,
          elements
            .filter((element) => element.id === root.id)
            .flatMap((element) => element.publicFiles),
        ),
      );
      const seeds: ReadonlySet<string> = new Set([
        root.id,
        ...containers.map(
          (container: ArchitectureContainer): string => container.id,
        ),
      ]);
      const reachability: ArchitectureReachability =
        new ArchitectureReachability();
      for (const element of elements) {
        if (Option.isSome(element.parentId)) {
          reachability.connect(element.id, element.parentId.value);
          reachability.connect(element.parentId.value, element.id);
        }
      }
      for (const relation of model.relationships())
        reachability.connect(relation.source.id, relation.target.id);
      const guarded: ReadonlySet<string> = reachability.expand(seeds);
      const guardedRelativePaths: string[] = elements
        .filter((element: ArchitectureElement): boolean =>
          guarded.has(element.id),
        )
        .flatMap((element: ArchitectureElement): string[] => element.files);
      const reviewTargets: Promise<
        ReadonlyMap<string, readonly ArchitectureReviewTarget[]>
      > = Promise.resolve(ArchitectureRules.reviewTargets(documents));
      const reviewLocations: ReadonlyMap<
        string,
        readonly ArchitectureReviewLocation[]
      > = new Map(
        [...documents].map(
          ([relativePath, document]: [string, ArchitectureDocument]): [
            string,
            readonly ArchitectureReviewLocation[],
          ] => [
            relativePath,
            ArchitectureRules.reviewPathFields(document.parseResult.value),
          ],
        ),
      );
      return {
        gaps,
        onboardingModuleViolations,
        sourceRelativePath: root.sourceRelativePath,
        specRelativePaths,
        elements,
        containers,
        edges,
        specificationLinks: [...model.relationships()]
          .filter((relation: RelationshipModel): boolean =>
            elements.some(
              (element: ArchitectureElement): boolean =>
                element.id === relation.target.id &&
                element.files.some((relativePath: string): boolean =>
                  specRelativePaths.some((specRelativePath: string): boolean =>
                    relativePath.startsWith(specRelativePath + "/"),
                  ),
                ),
            ),
          )
          .map(
            (relation: RelationshipModel): ArchitectureSpecificationLink => ({
              source: relation.source.id,
              target: relation.target.id,
            }),
          ),
        codeTargets: [
          root.id,
          ...containers.map(
            (container: ArchitectureContainer): string => container.id,
          ),
        ],
        legacyFreeze: Option.fromNullishOr(freezes[0]),
        rootElementId: root.id,
        componentDependencyLimit: root.componentDependencyLimit,
        componentFanInLimit: root.componentFanInLimit,
        componentWidthLimit: root.componentWidthLimit,
        componentDepthLimit: root.componentDepthLimit,
        guardedRelativePaths,
        guardedElementIds: guarded,
        reviewTargets(): Promise<
          ReadonlyMap<string, readonly ArchitectureReviewTarget[]>
        > {
          return reviewTargets;
        },
        reviewLocations(): ReadonlyMap<
          string,
          readonly ArchitectureReviewLocation[]
        > {
          return reviewLocations;
        },
        dependencyRules(): IForbiddenRuleType[] {
          return structuredClone(forbidden);
        },
        hashSites(): ReadonlyMap<string, readonly string[]> {
          const sites: Map<string, string[]> = new Map();
          for (const element of elements) {
            if (Option.isNone(element.hash)) continue;
            for (const { relativePath, selector } of element.code) {
              const existing: Option.Option<string[]> = Option.fromUndefinedOr(
                sites.get(relativePath),
              );
              if (Option.isSome(existing)) existing.value.push(selector);
              else sites.set(relativePath, [selector]);
            }
          }
          return sites;
        },
      };
    } finally {
      await instance.dispose();
    }
  }

  private static reviewPathFields(
    parsed: ArchitectureDocument["parseResult"]["value"],
  ): readonly ArchitectureReviewLocation[] {
    const node: z.ZodType<ParsedModelBlock> = z.object({
      elements: z.array(ArchitectureRules.astObject),
    });
    const body: z.ZodType<ParsedMetadataBody> = z.object({
      elements: z.array(ArchitectureRules.astObject).default([]),
      props: z.array(ArchitectureRules.astObject),
    });
    const property: z.ZodType<ParsedNodeKind> = z.object({ $type: z.string() });
    const literal: z.ZodType<ParsedMetadataText> = z.object({
      text: z.string(),
    });
    const array: z.ZodType<ParsedMetadataArray> = z.object({
      values: z.array(literal),
    });
    const cst: z.ZodType<ParsedCst> = z.object({
      offset: z.number(),
      end: z.number(),
    });
    const key: z.ZodType<ParsedMetadataKey> = z.object({ key: z.string() });
    const owner: z.ZodType<ParsedMetadataOwner> = z.object({
      body: body.optional().transform(Option.fromUndefinedOr),
    });
    const root: z.ZodType<ParsedModelRoot> = z.object({
      models: z.array(node),
    });
    const attribute: z.ZodType<ParsedPathAttribute> = z.object({
      key: z.string(),
      $cstNode: cst,
      value: z.union([
        literal.transform((value: ParsedMetadataText): readonly string[] => [
          value.text,
        ]),
        array.transform((value: ParsedMetadataArray): readonly string[] =>
          value.values.map((entry: ParsedMetadataText): string => entry.text),
        ),
      ]),
    });
    const locationFields: ReadonlySet<string> = new Set([
      "sourcePath",
      "files",
      "entries",
      "publicFiles",
      ...ArchitectureRules.codeRoles,
    ]);
    const locations: ArchitectureReviewLocation[] = [];
    const visit: (raw: object) => void = (raw: object): void => {
      const element: Option.Option<ParsedMetadataBody> = owner.parse(raw).body;
      if (Option.isNone(element)) return;
      for (const prop of element.value.props) {
        if (property.parse(prop).$type !== "MetadataBody") continue;
        for (const rawAttribute of body.parse(prop).props) {
          if (!locationFields.has(key.parse(rawAttribute).key)) continue;
          const field: ParsedPathAttribute = attribute.parse(rawAttribute);
          locations.push({
            start: field.$cstNode.offset,
            end: field.$cstNode.end,
            key: field.key,
            values: field.value,
          });
        }
      }
      for (const child of element.value.elements) visit(child);
    };
    for (const model of root.parse(parsed).models)
      for (const element of model.elements) visit(element);
    return locations.sort(
      (
        left: ArchitectureReviewLocation,
        right: ArchitectureReviewLocation,
      ): number => left.start - right.start,
    );
  }

  /**
   * @throws {Failure<"freeze-duplicate", { freezes: LegacyFreeze[]; }>} 冻结基线至多声明一次。
   * @throws {Failure<"derive-rules", {}>} 架构必须指定唯一自检系统与源码容器。
   */
  private static nodes(
    model: Awaited<ReturnType<LikeC4LanguageServices["computedModel"]>>,
  ): ArchitectureNodes {
    const tag: z.ZodOptional<z.ZodObject<Record<never, never>>> = z
      .object({})
      .optional();
    const tags: Readonly<
      Partial<
        Record<
          ArchitecturePurpose,
          ReturnType<typeof Option.getOrUndefined<object>>
        >
      >
    > = z
      .object({
        doc: tag,
        build: tag,
        test: tag,
        tool: tag,
        common: tag,
        acl: tag,
      })
      .parse(model.specification.tags);
    const classified: boolean = [
      tags.doc,
      tags.build,
      tags.test,
      tags.tool,
      tags.common,
      tags.acl,
    ].some(
      (definition: ReturnType<typeof Option.getOrUndefined<object>>): boolean =>
        Option.isSome(Option.fromUndefinedOr(definition)),
    );
    const elements: ArchitectureElement[] = [];
    const gaps: ArchitectureGap[] = [];
    const containers: ArchitectureContainer[] = [];
    const specRelativePaths: string[] = [];
    const freezes: LegacyFreeze[] = [];
    const roots: RootSystem[] = [];
    const isolatedPackages: string[] = [];
    for (const element of model.elements()) {
      gaps.push(
        ...ArchitectureRules.gap(
          element.id,
          ArchitectureGapKind.Gap,
          element.isTagged("gap"),
          element.getMetadata("gap"),
        ),
        ...ArchitectureRules.gap(
          element.id,
          ArchitectureGapKind.Todo,
          element.isTagged("todo"),
          element.getMetadata("todo"),
        ),
      );
      ArchitectureRules.validateNodeMetadata(element);
      const frozen: Option.Option<
        NonNullable<ReturnType<ElementModel["getMetadata"]>>
      > = Option.fromUndefinedOr(element.getMetadata("freeze"));
      if (Option.isSome(frozen)) {
        freezes.push({
          elementId: element.id,
          revision: z
            .union([z.literal("initial"), z.hex().length(40)])
            .parse(frozen.value),
        });
      }
      ArchitectureRules.validateDocumentNode(element);
      const purposes: readonly string[] = element.tags.filter(
        (tag: string): boolean => ArchitectureRules.PURPOSES.has(tag),
      );
      const declaration: ArchitectureElement =
        ArchitectureRules.nodeDeclaration(element, purposes);
      ArchitectureRules.validateNodeDeclaration(element, declaration, purposes);
      if (classified) ArchitectureRules.purpose(element, declaration, purposes);
      elements.push(declaration);
      const isolated: Option.Option<
        NonNullable<ReturnType<ElementModel["getMetadata"]>>
      > = Option.fromUndefinedOr(element.getMetadata("isolates"));
      if (Option.isSome(isolated)) {
        isolatedPackages.push(
          ...z
            .array(ArchitectureRules.packageNameSchema)
            .min(1)
            .parse([isolated.value].flat()),
        );
      }
      const root: Option.Option<RootSystem> =
        ArchitectureRules.selfcheckRoot(element);
      if (Option.isSome(root)) roots.push(root.value);
      else if (
        Option.isSome(Option.fromUndefinedOr(element.getMetadata("sourcePath")))
      )
        containers.push(
          ArchitectureRules.sourceContainer(element, declaration),
        );
      if (
        Option.isSome(Option.fromUndefinedOr(element.getMetadata("specPath")))
      )
        specRelativePaths.push(
          ...ArchitectureRules.nodeSpecPaths(element, declaration),
        );
    }
    if (freezes.length > 1) {
      throw new Failure("freeze-duplicate", "冻结基线至多声明一次", {
        freezes,
      });
    }
    if (roots.length !== 1 || containers.length === 0) {
      throw new Failure(
        "derive-rules",
        "架构必须指定唯一自检系统与源码容器",
        {},
      );
    }
    ArchitectureRules.checkSpecPathsOverlap(specRelativePaths);
    const root: RootSystem = Option.getOrThrow(
      Option.fromUndefinedOr(roots[0]),
    );
    return {
      gaps,
      elements,
      containers,
      specRelativePaths,
      freezes,
      root,
      isolatedPackages,
    };
  }

  private static readonly onboardingTag: z.ZodType = z.object({
    onboarding: z.object({}),
  });

  /**
   * @throws {Failure<"architecture-model-invalid", { view: string; }>} 架构首页或入职视图不合法。
   */
  private static validateOnboardingViews(
    model: Awaited<ReturnType<LikeC4LanguageServices["computedModel"]>>,
  ): readonly string[] {
    if (
      !ArchitectureRules.onboardingTag.safeParse(model.specification.tags)
        .success
    )
      return ArchitectureRules.unreachableSourceModules(
        model,
        new Set<string>(),
      );
    const index: Option.Option<LikeC4ViewModel> = Option.fromNullishOr(
      model.findView("index"),
    );
    if (Option.isNone(index) || !index.value.isTagged("onboarding"))
      throw new Failure(
        "architecture-model-invalid",
        "架构首页 index 必须标记为 #onboarding",
        {
          view: "index",
        },
      );

    const navigation: ArchitectureReachability = new ArchitectureReachability();
    const views: readonly LikeC4ViewModel[] = [...model.views()];
    for (const view of views) {
      for (const item of [...view.nodes(), ...view.edges()]) {
        if (item.navigateTo !== null)
          navigation.connect(view.id, item.navigateTo.id);
      }
    }
    const reachable: ReadonlySet<string> = navigation.expand(
      new Set([index.value.id]),
    );
    for (const view of views) {
      if (!view.isTagged("onboarding")) continue;
      if (!reachable.has(view.id))
        throw new Failure(
          "architecture-model-invalid",
          `${view.id}: 从架构首页无法跳转`,
          {
            view: view.id,
          },
        );
      if (
        ![...view.edges()].some(
          (edge: EdgeModel): boolean => edge.source.id !== edge.target.id,
        )
      )
        throw new Failure(
          "architecture-model-invalid",
          `${view.id}: 必须呈现跨节点交互`,
          {
            view: view.id,
          },
        );
    }
    return ArchitectureRules.unreachableSourceModules(model, reachable);
  }

  private static unreachableSourceModules(
    model: Awaited<ReturnType<LikeC4LanguageServices["computedModel"]>>,
    reachable: ReadonlySet<string>,
  ): readonly string[] {
    const violations: string[] = [];
    for (const element of model.elements()) {
      const sourceRelativePath: ReturnType<ElementModel["getMetadata"]> =
        element.getMetadata("sourcePath");
      if (
        typeof sourceRelativePath !== "string" ||
        !sourceRelativePath.startsWith("src/")
      )
        continue;
      if (
        [...element.views()].some((view: LikeC4ViewModel): boolean =>
          reachable.has(view.id),
        )
      )
        continue;
      violations.push(
        `从架构首页无法查看源码模块：${element.id} (${sourceRelativePath})`,
      );
    }
    return violations;
  }

  private static invalidMetadata(
    schema: z.ZodType,
    metadata: object,
  ): Option.Option<string> {
    const validated: ReturnType<z.ZodType["safeParse"]> =
      schema.safeParse(metadata);
    if (validated.success) return Option.none();
    for (const issue of validated.error.issues) {
      if (issue.code === "unrecognized_keys")
        return Option.fromUndefinedOr(issue.keys.at(0));
    }
    throw validated.error;
  }

  /**
   * @throws {Failure<"derive-rules", { id: string; }>} 节点缺少职责描述或 metadata 不合法。
   */
  private static validateNodeMetadata(element: ElementModel): void {
    if (
      (element.kind === "system" || element.kind === "container") &&
      // eslint-disable-next-line no-restricted-properties -- 职责描述必须包含非空白正文，trim 只用于必填校验。
      (element.description.isEmpty ||
        element.description.text.trim().length === 0)
    ) {
      throw new Failure(
        "derive-rules",
        `${element.id}: 必须通过 LikeC4 description 声明职责与边界`,
        { id: element.id },
      );
    }
    const invalid: Option.Option<string> = ArchitectureRules.invalidMetadata(
      ArchitectureRules.nodeMetadata,
      element.metadata,
    );
    if (Option.isSome(invalid))
      throw new Failure(
        "derive-rules",
        `${element.id}: 非法架构 metadata 字段: ${invalid.value}`,
        {
          id: element.id,
          name: invalid.value,
        },
      );
  }

  /**
   * @throws {Failure<"derive-rules", { id: string; }>} 文档元素不得声明源码或规范检查范围。
   */
  private static validateDocumentNode(element: ElementModel): void {
    if (
      element.kind === "document" &&
      (Option.isSome(
        Option.fromUndefinedOr(element.getMetadata("sourcePath")),
      ) ||
        Option.isSome(Option.fromUndefinedOr(element.getMetadata("checks"))) ||
        Option.isSome(Option.fromUndefinedOr(element.getMetadata("specPath"))))
    ) {
      throw new Failure(
        "derive-rules",
        `${element.id}: 文档元素不得声明源码或规范检查范围`,
        {
          id: element.id,
        },
      );
    }
  }

  /**
   * @fallback 组织元素允许省略用途，使用空用途；文件元素的用途在进入此处前校验。
   */
  private static nodeDeclaration(
    element: ElementModel,
    purposes: readonly string[],
  ): ArchitectureElement {
    return {
      id: element.id,
      parentId: Option.fromNullishOr(element.parent?.id),
      kind: element.kind,
      description: element.description.isEmpty
        ? Option.none()
        : Option.some(element.description.text),
      purpose: z
        .enum(ArchitecturePurpose)
        .parse(purposes[0] ?? ArchitecturePurpose.Empty),
      files: Option.isNone(Option.fromUndefinedOr(element.getMetadata("files")))
        ? []
        : z
            .array(ArchitectureRules.fileSchema)
            .min(1)
            .parse([element.getMetadata("files")].flat()),
      textExempt: Option.isSome(
        Option.fromUndefinedOr(element.getMetadata("textExempt")),
      ),
      testStrategy: Option.map(
        Option.fromNullishOr(element.getMetadata("testStrategy")),
        (
          value: NonNullable<ReturnType<ElementModel["getMetadata"]>>,
        ): TestStrategy =>
          z
            .enum([
              TestStrategy.High,
              TestStrategy.Standard,
              TestStrategy.Boundary,
            ])
            .parse(value),
      ),
      floorOpen: Option.exists(
        Option.fromNullishOr(element.getMetadata("floorOpen")),
        (
          value: NonNullable<ReturnType<ElementModel["getMetadata"]>>,
        ): boolean => z.enum(["true", "false"]).parse(value) === "true",
      ),
      decision: Option.map(
        Option.fromNullishOr(element.getMetadata("decision")),
        (value: NonNullable<ReturnType<ElementModel["getMetadata"]>>): string =>
          z.string().min(1).parse(value),
      ),
      entries: ArchitectureRules.optionalRelativePaths(
        element.getMetadata("entries"),
      ),
      publicFiles: ArchitectureRules.optionalRelativePaths(
        element.getMetadata("publicFiles"),
      ),
      code: ArchitectureRules.codeRoles.flatMap(
        (role: CodeRole): ArchitectureBinding[] =>
          ArchitectureRules.metadataStrings(element.getMetadata(role)).map(
            (reference: string): ArchitectureBinding => {
              const [relativePath, selector]: [string, string] = z
                .tuple([
                  ArchitectureRules.relativePathSchema,
                  ArchitectureRules.nonBlank,
                ])
                .parse(reference.split("#"));
              return { role, relativePath, selector };
            },
          ),
      ),
      workerFunctions: ArchitectureRules.metadataStrings(
        element.getMetadata("workerFunctions"),
      ),
      hash: Option.map(
        Option.fromNullishOr(element.getMetadata("hash")),
        (value: NonNullable<ReturnType<ElementModel["getMetadata"]>>): string =>
          z.enum(["sha256", "md5"]).parse(value),
      ),
      boundedContext: Option.map(
        Option.fromUndefinedOr(element.getMetadata("boundedContext")),
        (value: NonNullable<ReturnType<ElementModel["getMetadata"]>>): string =>
          ArchitectureRules.nonBlank.parse(value),
      ),
      domainLayer: Option.map(
        Option.fromUndefinedOr(element.getMetadata("domainLayer")),
        (
          value: NonNullable<ReturnType<ElementModel["getMetadata"]>>,
        ): DomainLayer => z.enum(DomainLayer).parse(value),
      ),
      states: ArchitectureRules.stateKinds.flatMap(
        (kind: StateKind): readonly StateDeclaration[] => {
          const raw: readonly string[] = ArchitectureRules.metadataStrings(
            element.getMetadata(kind),
          );
          if (raw.length === 0) return [];
          const [lifecycle, content, responsibility, eviction]: [
            ArchitectureLifecycle,
            string,
            string,
            string,
          ] = ArchitectureRules.stateDeclaration.parse(raw);
          return [{ kind, lifecycle, content, responsibility, eviction }];
        },
      ),
      directLifecycle: Option.isNone(
        Option.fromUndefinedOr(element.getMetadata("directLifecycle")),
      )
        ? []
        : ArchitectureRules.lifecycleValues(
            element.getMetadata("directLifecycle"),
          ),
      aggregateLifecycle: Option.isNone(
        Option.fromUndefinedOr(element.getMetadata("aggregateLifecycle")),
      )
        ? []
        : ArchitectureRules.lifecycleValues(
            element.getMetadata("aggregateLifecycle"),
          ),
      lifecycleDeclared:
        Option.isSome(
          Option.fromUndefinedOr(element.getMetadata("directLifecycle")),
        ) &&
        Option.isSome(
          Option.fromUndefinedOr(element.getMetadata("aggregateLifecycle")),
        ),
    };
  }

  /**
   * @throws {Failure<"derive-rules", { id: string; }>} 节点登记与标签不符合合同。
   */
  private static validateNodeDeclaration(
    element: ElementModel,
    declaration: ArchitectureElement,
    purposes: readonly string[],
  ): void {
    if (Option.isSome(declaration.hash)) {
      if (
        declaration.code.length === 0 ||
        declaration.code.some(
          (binding: ArchitectureBinding): boolean =>
            ![
              CodeRole.Unclassified,
              CodeRole.Methods,
              CodeRole.StaticMethods,
              CodeRole.PrivateMethods,
              CodeRole.PrivateStaticMethods,
            ].includes(binding.role),
        )
      ) {
        throw new Failure(
          "derive-rules",
          `${element.id}: 哈希站点必须登记方法`,
          {
            id: element.id,
          },
        );
      }
      if (
        Option.isNone(declaration.description) ||
        // eslint-disable-next-line no-restricted-properties -- 哈希说明必须包含非空白正文，trim 只用于必填校验。
        declaration.description.value.trim().length === 0
      ) {
        throw new Failure(
          "derive-rules",
          `${element.id}: 哈希站点必须在 description 说明用途`,
          {
            id: element.id,
          },
        );
      }
    }
    if (
      element.isTagged("external") &&
      (element.kind !== "system" ||
        element.hasMetadata() ||
        purposes.length > 0 ||
        element.children().size > 0)
    ) {
      throw new Failure(
        "derive-rules",
        `${element.id}: #external 只允许无仓库归属与子元素的外部 system`,
        { id: element.id },
      );
    }
    if (
      declaration.files.length === 0 &&
      element.children().size === 0 &&
      declaration.code.length === 0 &&
      !element.isTagged("external")
    ) {
      throw new Failure(
        "derive-rules",
        `${element.id}: 叶元素及待迁移元素必须直接登记文件`,
        {
          id: element.id,
        },
      );
    }
  }

  /**
   * @throws {Failure<"derive-rules", { id: string; }>} 组件预算只允许声明在自检根系统。
   */
  private static selfcheckRoot(
    element: ElementModel,
  ): Option.Option<RootSystem> {
    const declared: Option.Option<
      NonNullable<ReturnType<ElementModel["getMetadata"]>>
    > = Option.fromUndefinedOr(element.getMetadata("checks"));
    const limit: z.ZodType<Option.Option<number>> = z
      .string()
      .transform(Number)
      .pipe(z.number().int().positive())
      .optional()
      .transform(Option.fromUndefinedOr);
    const schema: z.ZodType<ComponentBudgetMetadata> = z.object({
      componentDependencyLimit: limit,
      componentFanInLimit: limit,
      componentWidthLimit: limit,
      componentDepthLimit: limit,
    });
    const limits: ComponentBudgetMetadata = schema.parse(element.metadata);
    if (Option.isNone(declared)) {
      if (
        [
          limits.componentDependencyLimit,
          limits.componentFanInLimit,
          limits.componentWidthLimit,
          limits.componentDepthLimit,
        ].some(Option.isSome)
      )
        throw new Failure(
          "derive-rules",
          `${element.id}: 组件预算只允许声明在自检根系统`,
          {
            id: element.id,
          },
        );
      return Option.none();
    }
    z.literal("selfcheck").parse(declared.value);
    return Option.some({
      id: element.id,
      sourceRelativePath: ArchitectureRules.relativePathSchema.parse(
        element.getMetadata("sourcePath"),
      ),
      ...limits,
    });
  }

  /**
   * @throws {Failure<"derive-rules", { id: string; }>} 源码容器必须直接登记自身范围内的文件。
   */
  private static sourceContainer(
    element: ElementModel,
    declaration: ArchitectureElement,
  ): ArchitectureContainer {
    const sourceRelativePath: string =
      ArchitectureRules.relativePathSchema.parse(
        element.getMetadata("sourcePath"),
      );
    if (
      declaration.files.length === 0 ||
      declaration.files.some(
        (fileRelativePath: string): boolean =>
          !fileRelativePath.startsWith(sourceRelativePath + "/"),
      )
    ) {
      throw new Failure(
        "derive-rules",
        `${element.id}: 源码容器必须直接登记自身范围内的文件`,
        {
          id: element.id,
        },
      );
    }
    return { ...declaration, sourceRelativePath };
  }

  /**
   * @throws {Failure<"derive-rules", { id: string; }>} 规范文件登记必须位于其规范范围内。
   */
  private static nodeSpecPaths(
    element: ElementModel,
    declaration: ArchitectureElement,
  ): readonly string[] {
    const declaredSpecPaths: string[] = ArchitectureRules.relativePaths(
      element.getMetadata("specPath"),
    );
    if (
      declaration.files.some(
        (fileRelativePath: string): boolean =>
          fileRelativePath.endsWith(".md") &&
          !declaredSpecPaths.some((specRelativePath: string): boolean =>
            fileRelativePath.startsWith(specRelativePath + "/"),
          ),
      )
    ) {
      throw new Failure(
        "derive-rules",
        `${element.id}: 规范文件登记必须位于其规范范围内`,
        {
          id: element.id,
        },
      );
    }
    return declaredSpecPaths;
  }

  private static reviewTargets(
    documents: ReadonlyMap<string, ArchitectureDocument>,
  ): ReadonlyMap<string, readonly ArchitectureReviewTarget[]> {
    const reviewTargets: Map<string, ArchitectureReviewTarget[]> = new Map();
    for (const [relativePath, document] of documents) {
      for (const [id, fragments] of ArchitectureRules.fragments(
        document.textDocument.getText(),
        document.parseResult.value,
      )) {
        const existing: Option.Option<ArchitectureReviewTarget[]> =
          Option.fromUndefinedOr(reviewTargets.get(id));
        if (Option.isSome(existing))
          existing.value.push({ relativePath, fragments });
        else reviewTargets.set(id, [{ relativePath, fragments }]);
      }
    }
    return reviewTargets;
  }

  /** @anchor review-architecture */
  private static fragments(
    source: string,
    parsed: ArchitectureDocument["parseResult"]["value"],
  ): Map<string, readonly ReviewFragment[]> {
    const cstSchema: z.ZodType<ReviewRange> = z
      .object({ offset: z.number(), end: z.number() })
      .transform((cst: ParsedCst): ReviewRange => ({
        start: cst.offset,
        end: cst.end,
      }));
    const modelBlockSchema: z.ZodType<ParsedModelBlock> = z.object({
      elements: z.array(ArchitectureRules.astObject),
    });
    const nodeKindSchema: z.ZodType<ParsedNodeKind> = z.object({
      $type: z.string(),
    });
    const fragmentKindSchema: z.ZodType<ParsedNodeKind> = z.object({
      $type: z.enum(["Element", "ExtendElement", "Relation"]),
    });
    const endpointSchema: z.ZodType<ParsedRelationEndpoint> = z.object({
      $cstNode: cstSchema,
    });
    const summaryElementSchema: z.ZodType<ParsedSummaryElement> = z.object({
      $cstNode: cstSchema,
      body: z
        .object({
          $cstNode: cstSchema,
          props: z.array(ArchitectureRules.astObject),
        })
        .optional()
        .transform(Option.fromNullishOr),
    });
    const summaryPropertySchema: z.ZodType<ParsedSummaryProperty> = z.object({
      key: z.string(),
      $cstNode: cstSchema,
    });
    const relationSchema: z.ZodType<ParsedRelation> = z.object({
      source: endpointSchema,
      target: endpointSchema,
      $cstNode: cstSchema,
    });
    const extensionSchema: z.ZodType<ParsedExtension> = z.object({
      element: ArchitectureRules.astObject,
      $cstNode: cstSchema,
      body: modelBlockSchema,
    });
    const referenceSchema: z.ZodType<ParsedElementReference> = z.object({
      el: z.object({ $refText: z.string() }),
      parent: ArchitectureRules.astObject
        .optional()
        .transform(Option.fromNullishOr),
    });
    const elementSchema: z.ZodType<ParsedElement> = z.object({
      name: z.string(),
      $cstNode: cstSchema,
      body: modelBlockSchema.optional().transform(Option.fromNullishOr),
    });
    const root: ParsedModelRoot = z
      .object({ models: z.array(modelBlockSchema) })
      .parse(parsed);
    const fragments: Map<string, readonly ReviewFragment[]> = new Map();
    const summary: (raw: object) => readonly ReviewFragment[] = (
      raw: object,
    ): readonly ReviewFragment[] => {
      const kind: string = nodeKindSchema.parse(raw).$type;
      const element: ParsedSummaryElement = summaryElementSchema.parse(raw);
      const span: ReviewRange = element.$cstNode;
      if (kind === "Relation" || Option.isNone(element.body))
        return [{ ...span, content: source.slice(span.start, span.end) }];
      const body: ParsedSummaryBody = element.body.value;
      const ranges: ReviewRange[] = [
        { start: span.start, end: body.$cstNode.start + 1 },
      ];
      for (const property of body.props)
        if (nodeKindSchema.parse(property).$type === "ElementStringProperty") {
          const value: ParsedSummaryProperty =
            summaryPropertySchema.parse(property);
          if (value.key === "summary") ranges.push(value.$cstNode);
        }
      ranges.push({ start: span.end - 1, end: span.end });
      return ranges.map((range: ReviewRange): ReviewFragment => ({
        ...range,
        content: source.slice(range.start, range.end),
      }));
    };
    const projectBody: (
      span: ReviewRange,
      children: readonly object[],
    ) => readonly ReviewFragment[] = (
      span: ReviewRange,
      children: readonly object[],
    ): readonly ReviewFragment[] => {
      const ranges: ReviewFragment[] = [];
      let start: number = span.start;
      for (const child of children) {
        const range: ReviewRange = endpointSchema.parse(child).$cstNode;
        if (start < range.start)
          ranges.push({
            start,
            end: range.start,
            content: source.slice(start, range.start),
          });
        ranges.push(...summary(child));
        start = range.end;
      }
      if (start < span.end)
        ranges.push({
          start,
          end: span.end,
          content: source.slice(start, span.end),
        });
      return ranges;
    };
    const visit: (raw: object, parents: readonly string[]) => void = (
      raw: object,
      parents: readonly string[],
    ): void => {
      const kind: string = fragmentKindSchema.parse(raw).$type;
      if (kind === "Relation") {
        const relation: ParsedRelation = relationSchema.parse(raw);
        const id: string =
          "relation:" +
          parents.join(".") +
          ":" +
          source.slice(
            relation.source.$cstNode.start,
            relation.source.$cstNode.end,
          ) +
          "->" +
          source.slice(
            relation.target.$cstNode.start,
            relation.target.$cstNode.end,
          );
        const existing: readonly ReviewFragment[] = Option.toArray(
          Option.fromNullishOr(fragments.get(id)),
        ).flat();
        fragments.set(id, [
          ...existing,
          {
            ...relation.$cstNode,
            content: source.slice(
              relation.$cstNode.start,
              relation.$cstNode.end,
            ),
          },
        ]);
        return;
      }
      if (kind === "ExtendElement") {
        const extension: ParsedExtension = extensionSchema.parse(raw);
        let reference: Option.Option<object> = Option.some(extension.element);
        const names: string[] = [];
        while (Option.isSome(reference)) {
          const part: ParsedElementReference = referenceSchema.parse(
            reference.value,
          );
          names.unshift(part.el.$refText);
          reference = part.parent;
        }
        const id: string = names.join(".");
        const existing: readonly ReviewFragment[] = Option.toArray(
          Option.fromNullishOr(fragments.get(id)),
        ).flat();
        fragments.set(id, [
          ...existing,
          ...projectBody(extension.$cstNode, extension.body.elements),
        ]);
        for (const child of extension.body.elements) visit(child, names);
        return;
      }
      const element: ParsedElement = elementSchema.parse(raw);
      const segments: readonly string[] = [...parents, element.name];
      const id: string = segments.join(".");
      const existing: readonly ReviewFragment[] = Option.toArray(
        Option.fromNullishOr(fragments.get(id)),
      ).flat();
      const children: readonly object[] = Option.isSome(element.body)
        ? element.body.value.elements
        : [];
      fragments.set(id, [
        ...existing,
        ...projectBody(element.$cstNode, children),
      ]);
      for (const child of children) visit(child, segments);
    };
    for (const model of root.models)
      for (const element of model.elements) visit(element, []);
    return new Map(
      [...fragments].map(
        ([id, entries]: [string, readonly ReviewFragment[]]): [
          string,
          readonly ReviewFragment[],
        ] => [
          id,
          entries.toSorted(
            (left: ReviewFragment, right: ReviewFragment): number =>
              left.start - right.start,
          ),
        ],
      ),
    );
  }

  /**
   * @anchor edge-alignment
   * @throws {Failure<"derive-rules", { pair: string; name: string; }>} 非法依赖边 metadata 字段。
   * @throws {Failure<"derive-rules", { pair: string; key: ArchitectureEdgeKind; }>} 豁免原因必须与标签成对声明。
   */
  private static requirePairedExemption(
    relation: RelationshipModel,
    pair: string,
  ): void {
    const invalid: Option.Option<string> = ArchitectureRules.invalidMetadata(
      ArchitectureRules.relationMetadata,
      relation.metadata,
    );
    if (Option.isSome(invalid))
      throw new Failure(
        "derive-rules",
        `${pair}: 非法依赖边 metadata 字段: ${invalid.value}`,
        {
          pair,
          name: invalid.value,
        },
      );
    const exemptionKeys: readonly ArchitectureEdgeKind[] = [
      ArchitectureEdgeKind.Pending,
      ArchitectureEdgeKind.Runtime,
    ];
    for (const key of exemptionKeys) {
      if (
        Option.isSome(Option.fromUndefinedOr(relation.getMetadata(key))) &&
        !relation.isTagged(key)
      ) {
        throw new Failure(
          "derive-rules",
          `${pair}: ${key} 原因必须与 #${key} 标签成对声明`,
          {
            pair,
            key,
          },
        );
      }
    }
  }

  /**
   * @anchor architecture-metadata
   * @throws {Failure<"derive-rules", { target: string; kind: ArchitectureGapKind; }>} 缺口标签与原因必须成对声明。
   */
  private static gap(
    target: string,
    kind: ArchitectureGapKind,
    tagged: boolean,
    reason: ReturnType<RelationshipModel["getMetadata"]>,
  ): ArchitectureGap[] {
    const declared: Option.Option<
      NonNullable<ReturnType<ElementModel["getMetadata"]>>
    > = Option.fromNullishOr(reason);
    if (tagged !== Option.isSome(declared)) {
      throw new Failure(
        "derive-rules",
        `${target}: #${kind} 与 metadata.${kind} 原因必须成对声明`,
        { target, kind },
      );
    }
    return Option.toArray(declared).map(
      (
        value: NonNullable<ReturnType<ElementModel["getMetadata"]>>,
      ): ArchitectureGap => ({
        target,
        kind,
        reason: z.string().min(1).parse(value),
      }),
    );
  }

  /**
   * @anchor edge-alignment
   * @throws {Failure<"derive-rules", { pair: string; }>} 依赖边豁免声明不合法。
   * @throws {Failure<"derive-rules", { pair: string; exemption: ArchitectureEdgeKind; }>} 豁免必须登记非空原因。
   */
  private static classifyRelation(
    relation: RelationshipModel,
    containerIds: ReadonlySet<string>,
  ): ArchitectureEdge {
    const pair: string = `${relation.source.id}->${relation.target.id}`;
    const pending: boolean = relation.isTagged("pending");
    const runtime: boolean = relation.isTagged("runtime");
    ArchitectureRules.requirePairedExemption(relation, pair);
    if (pending && runtime) {
      throw new Failure(
        "derive-rules",
        `${pair}: #pending 与 #runtime 豁免不得同时声明`,
        { pair },
      );
    }
    if (!pending && !runtime) {
      return {
        source: relation.source.id,
        target: relation.target.id,
        kind: ArchitectureEdgeKind.Plain,
        reason: Option.none(),
      };
    }
    const exemption: ArchitectureEdgeKind = pending
      ? ArchitectureEdgeKind.Pending
      : ArchitectureEdgeKind.Runtime;
    const declared: Option.Option<
      NonNullable<ReturnType<ElementModel["getMetadata"]>>
    > = Option.fromUndefinedOr(relation.getMetadata(exemption));
    if (
      Option.isNone(declared) ||
      typeof declared.value !== "string" ||
      declared.value.length === 0
    ) {
      throw new Failure(
        "derive-rules",
        `${pair}: #${exemption} 豁免必须登记非空 ${exemption} 原因`,
        { pair, exemption },
      );
    }
    if (!(
      containerIds.has(relation.source.id) &&
      containerIds.has(relation.target.id)
    )) {
      throw new Failure(
        "derive-rules",
        `${pair}: 豁免标签只能声明在源码容器之间的依赖边上`,
        {
          pair,
        },
      );
    }
    return {
      source: relation.source.id,
      target: relation.target.id,
      kind: exemption,
      reason: Option.some(declared.value),
    };
  }

  /**
   * @anchor edge-alignment
   * @throws {Failure<"derive-rules", { pair: string; }>} 同一边的多次声明必须保持一致的豁免状态。
   */
  private static classifyEdges(
    model: Awaited<ReturnType<LikeC4LanguageServices["computedModel"]>>,
    containerIds: ReadonlySet<string>,
  ): readonly ArchitectureEdge[] {
    const edgeRecords: Map<string, ArchitectureEdge> = new Map<
      string,
      ArchitectureEdge
    >();
    for (const relation of model.relationships()) {
      const edge: ArchitectureEdge = ArchitectureRules.classifyRelation(
        relation,
        containerIds,
      );
      if (!(containerIds.has(edge.source) && containerIds.has(edge.target))) {
        continue;
      }
      const pair: string = `${edge.source}->${edge.target}`;
      const previous: Option.Option<ArchitectureEdge> = Option.fromNullishOr(
        edgeRecords.get(pair),
      );
      if (Option.isSome(previous)) {
        if (previous.value.kind !== edge.kind) {
          throw new Failure(
            "derive-rules",
            `${pair}: 同一边的多次声明必须保持一致的豁免状态`,
            {
              pair,
            },
          );
        }
      } else {
        edgeRecords.set(pair, edge);
      }
    }
    return [...edgeRecords.values()].toSorted(
      (left: ArchitectureEdge, right: ArchitectureEdge): number =>
        left.source === right.source
          ? left.target.localeCompare(right.target)
          : left.source.localeCompare(right.source),
    );
  }

  /**
   * @anchor purpose-classification
   * @throws {Failure<"derive-rules", { id: string; }>} 元素用途标签不符合合同。
   */
  private static purpose(
    element: ElementModel,
    declaration: ArchitectureElement,
    purposes: readonly string[],
  ): void {
    if (declaration.files.length > 0 && purposes.length !== 1) {
      throw new Failure(
        "derive-rules",
        `${element.id}: 登记文件的元素必须恰好携带一个用途标签（doc/build/test/tool/common/acl）`,
        { id: element.id },
      );
    }
    if (declaration.files.length === 0 && purposes.length > 0) {
      throw new Failure(
        "derive-rules",
        `${element.id}: 未登记文件的组织元素不得携带用途标签`,
        {
          id: element.id,
        },
      );
    }
    if (element.kind === "document" && purposes[0] !== "doc") {
      throw new Failure(
        "derive-rules",
        `${element.id}: 文档元素的用途必须是 doc`,
        {
          id: element.id,
        },
      );
    }
    if (
      (purposes[0] === "acl") !==
      Option.isSome(Option.fromUndefinedOr(element.getMetadata("isolates")))
    ) {
      throw new Failure(
        "derive-rules",
        `${element.id}: 防腐层用途与 isolates 登记必须成对出现`,
        {
          id: element.id,
        },
      );
    }
  }

  private static pattern(
    relativePath: string,
    containers: readonly ArchitectureContainer[],
  ): string {
    const children: readonly string[] = containers
      .filter((container: ArchitectureContainer): boolean =>
        container.sourceRelativePath.startsWith(relativePath + "/"),
      )
      .map(
        (container: ArchitectureContainer): string =>
          escapeStringRegexp(container.sourceRelativePath) + "(/|$)",
      );
    return (
      "^" +
      (children.length > 0 ? "(?!" + children.join("|") + ")" : "") +
      escapeStringRegexp(relativePath) +
      "(/|$)"
    );
  }
}

export class ArchitectureReachability {
  private readonly successors: Map<string, Set<string>> = new Map();

  public connect(source: string, target: string): void {
    const targets: Option.Option<Set<string>> = Option.fromUndefinedOr(
      this.successors.get(source),
    );
    if (Option.isSome(targets)) targets.value.add(target);
    else this.successors.set(source, new Set([target]));
  }

  public expand(seeds: ReadonlySet<string>): Set<string> {
    const reachable: Set<string> = new Set(seeds);
    const pending: string[] = [...seeds];
    for (let cursor: number = 0; cursor < pending.length; cursor += 1) {
      const source: string = Option.getOrThrowWith(
        Option.fromUndefinedOr(pending[cursor]),
        (): Error =>
          new Failure("derive-rules", "架构图队列缺少节点: " + String(cursor), {
            cursor,
          }),
      );
      const targets: Option.Option<Set<string>> = Option.fromUndefinedOr(
        this.successors.get(source),
      );
      if (Option.isNone(targets)) continue;
      for (const target of targets.value) {
        if (reachable.has(target)) continue;
        reachable.add(target);
        pending.push(target);
      }
    }
    return reachable;
  }
}
