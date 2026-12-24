import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { Option } from "effect";
import { Git } from "./Git.ts";
import { WorkspaceTree } from "./WorkspaceTree.ts";
import { ArchitectureRules } from "./ArchitectureRules.ts";
import type { ArchitectureDeclarations } from "./ArchitectureRules.ts";
import type { WorkspaceTreeEntry } from "./WorkspaceTree.ts";
import { Failure } from "./Failure.ts";

export type TraceArchitecture = Pick<
  ArchitectureDeclarations,
  | "guardedRelativePaths"
  | "elements"
  | "containers"
  | "edges"
  | "specificationLinks"
  | "reviewTargets"
  | "reviewLocations"
>;

export interface ArchitectureSnapshot {
  readonly model: ArchitectureDeclarations;
  readonly files: readonly string[];
}

interface ArchitectureInput {
  readonly files: readonly string[];
  readonly sources: ReadonlyMap<string, string>;
}

/** @anchor architecture-project */
export class ArchitectureProject {
  private constructor() {}

  public static async trace(
    repositoryFullPath: string,
    revision: Option.Option<string>,
  ): Promise<{ model: TraceArchitecture; files: readonly string[] }> {
    const input = ArchitectureProject.input(repositoryFullPath, revision);
    if (input.sources.size > 0) return ArchitectureProject.build(input);
    return {
      files: input.files,
      model: {
        guardedRelativePaths: ["requirements/"],
        elements: [],
        containers: [],
        edges: [],
        specificationLinks: [],
        async reviewTargets() {
          return new Map();
        },
        reviewLocations() {
          return new Map();
        },
      },
    };
  }

  /**
   * LikeC4 项目由 tools 目录树内的多个源文件组成。model.c4 在前，纯函数骨架其次，其余按路径排序。
   * @anchor architecture-project
   * @throws {Failure<"architecture-model", { models: string[]; }>} LikeC4 项目必须包含唯一的 model.c4。
   * @throws {Failure<string, object>} 架构模型解析失败。
   * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  public static async load(
    repositoryFullPath: string,
    revision: Option.Option<string>,
  ): Promise<ArchitectureSnapshot> {
    return ArchitectureProject.build(
      ArchitectureProject.input(repositoryFullPath, revision),
    );
  }

  /**
   * @throws {Failure<"architecture-model", { models: string[]; }>} LikeC4 项目必须包含唯一的 model.c4。
   * @throws {Failure<string, object>} 架构模型解析失败。
   * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  public static async compare(
    repositoryFullPath: string,
    revision: string,
  ): Promise<readonly [ArchitectureSnapshot, ArchitectureSnapshot]> {
    const current: ArchitectureInput = ArchitectureProject.input(
      repositoryFullPath,
      Option.none(),
    );
    const reference: ArchitectureInput = ArchitectureProject.input(
      repositoryFullPath,
      Option.some(revision),
    );
    const workspace: ArchitectureSnapshot =
      await ArchitectureProject.build(current);
    const equal: boolean =
      current.sources.size === reference.sources.size &&
      [...current.sources].every(
        ([relativePath, text]: [string, string]): boolean =>
          reference.sources.get(relativePath) === text,
      );
    const compared: ArchitectureSnapshot = equal
      ? { model: workspace.model, files: reference.files }
      : await ArchitectureProject.build(reference);
    return [workspace, compared];
  }

  /**
   * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  private static input(
    repositoryFullPath: string,
    revision: Option.Option<string>,
  ): ArchitectureInput {
    const files: readonly string[] = Option.match(revision, {
      onSome:
        /**
         * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
         */
        (tree: string): readonly string[] =>
          WorkspaceTree.list(repositoryFullPath, tree, []).map(
            (entry: WorkspaceTreeEntry): string => entry.relativePath,
          ),
      onNone: (): readonly string[] =>
        ArchitectureProject.worktreeFiles(repositoryFullPath),
    });
    const paths: readonly string[] = files
      .filter((relativePath: string): boolean =>
        ArchitectureProject.isSource(relativePath),
      )
      .sort((left: string, right: string): number =>
        ArchitectureProject.rank(left).localeCompare(
          ArchitectureProject.rank(right),
          "en",
        ),
      );
    return {
      files,
      sources: WorkspaceTree.readMany(repositoryFullPath, paths, revision),
    };
  }

  /**
   * @throws {Failure<"architecture-model", { models: string[]; }>} LikeC4 项目必须包含唯一的 model.c4。
   * @throws {Failure<string, object>} 架构模型解析失败。
   */
  private static async build({
    files,
    sources,
  }: ArchitectureInput): Promise<ArchitectureSnapshot> {
    const models: readonly [string, string][] = [...sources].filter(
      ([relativePath]: [string, string]): boolean =>
        basename(relativePath) === "model.c4",
    );
    if (models.length !== 1)
      throw new Failure(
        "architecture-model",
        "LikeC4 项目必须包含唯一的 model.c4",
        {
          models: models.map(
            ([relativePath]: [string, string]): string => relativePath,
          ),
        },
      );
    const [modelRelativePath, modelSource]: [string, string] =
      Option.getOrThrow(Option.fromUndefinedOr(models[0]));
    const model: ArchitectureDeclarations =
      await ArchitectureRules.declarations(
        modelSource,
        new Map(
          [...sources].filter(
            ([relativePath]: [string, string]): boolean =>
              relativePath !== modelRelativePath,
          ),
        ),
        modelRelativePath,
      );
    return { model, files };
  }

  /** @anchor architecture-files */
  public static worktreeFiles(repositoryFullPath: string): readonly string[] {
    const files: string[] = Git.run(repositoryFullPath, [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
    ]).split("\0");
    return [...new Set(files)]
      .filter(
        (relativePath: string): boolean =>
          relativePath.length > 0 &&
          existsSync(join(repositoryFullPath, relativePath)),
      )
      .sort();
  }

  public static isSource(relativePath: string): boolean {
    return relativePath.startsWith("tools/") && relativePath.endsWith(".c4");
  }

  private static rank(relativePath: string): string {
    if (basename(relativePath) === "model.c4") return "0";
    if (basename(relativePath) === "pure.c4") return "1";
    return "2" + relativePath;
  }
}
