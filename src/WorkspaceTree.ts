import { readFileSync } from "node:fs";
import { Failure } from "./Failure.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Option } from "effect";
import { z } from "zod";
import { Git } from "./Git.ts";

/** @anchor architecture-files */
export interface WorkspaceTreeEntry {
  readonly mode: string;
  readonly kind: string;
  readonly object: string;
  readonly relativePath: string;
}

/** @anchor architecture-files */
export class WorkspaceTree {
  private constructor() {}

  /**
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  public static *blobSources(
    repositoryFullPath: string,
    entries: readonly WorkspaceTreeEntry[],
    paths: Option.Option<ReadonlySet<string>>,
  ): IterableIterator<readonly [string, string]> {
    const selected: readonly WorkspaceTreeEntry[] = entries.filter(
      (entry: WorkspaceTreeEntry): boolean =>
        Option.isNone(paths) ||
        (entry.kind === "blob" && paths.value.has(entry.relativePath)),
    );
    const blobs: ReadonlyMap<string, string> = Git.blobs(
      repositoryFullPath,
      selected.map((entry: WorkspaceTreeEntry): string => entry.object),
    );
    for (const entry of selected)
      yield [
        entry.relativePath,
        Option.getOrThrow(Option.fromUndefinedOr(blobs.get(entry.object))),
      ];
  }

  /**
   * @anchor architecture-files
   * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
   * @throws {Failure<string, object>} 物化工作树失败。
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  public static async materialize(
    repositoryFullPath: string,
    projectFullPath: string,
    revision: string,
    relativePaths: readonly string[],
  ): Promise<void> {
    const entries: readonly WorkspaceTreeEntry[] = WorkspaceTree.list(
      repositoryFullPath,
      revision,
      relativePaths,
    );
    for (const [relativePath, text] of WorkspaceTree.blobSources(
      repositoryFullPath,
      entries,
      Option.none(),
    )) {
      const destinationFullPath: string = join(projectFullPath, relativePath);
      await mkdir(dirname(destinationFullPath), { recursive: true });
      await writeFile(destinationFullPath, text);
    }
  }

  /**
   * @anchor architecture-files
   * @fallback Git 的空 revision 表示当前 index，使用 ls-files --stage 读取，供只读 inspect 使用。
   * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
   */
  public static list(
    repositoryFullPath: string,
    revision: string,
    relativePaths: readonly string[],
  ): readonly WorkspaceTreeEntry[] {
    if (revision.length === 0)
      return WorkspaceTree.index(repositoryFullPath, relativePaths);
    const fields: string[] = Git.run(repositoryFullPath, [
      "ls-tree",
      "-r",
      "-z",
      "--format=%(objectmode)%x00%(objecttype)%x00%(objectname)%x00%(path)",
      revision,
      "--",
      ...relativePaths,
    ]).split("\0");
    fields.pop();
    const entrySchema: z.ZodType<[string, "blob" | "commit", string, string]> =
      z.tuple([
        z.string().min(1),
        z.enum(["blob", "commit"]),
        z.string().min(1),
        z.string().min(1),
      ]);
    const entries: WorkspaceTreeEntry[] = [];
    for (let index: number = 0; index < fields.length; index += 4) {
      const [mode, kind, object, relativePath]: [
        string,
        "blob" | "commit",
        string,
        string,
      ] = entrySchema.parse(fields.slice(index, index + 4));
      entries.push({ mode, kind, object, relativePath });
    }
    return entries;
  }

  /**
   * @anchor architecture-files
   * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
   */
  private static index(
    repositoryFullPath: string,
    relativePaths: readonly string[],
  ): readonly WorkspaceTreeEntry[] {
    const entries: readonly string[] = Git.run(repositoryFullPath, [
      "ls-files",
      "--stage",
      "-z",
      "--",
      ...relativePaths,
    ])
      .split("\0")
      .filter(Boolean);
    return entries.map(
      /**
       * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
       */
      (entry: string): WorkspaceTreeEntry => {
        const [metadata, relativePath]: [string, string] = z
          .tuple([z.string(), z.string()])
          .parse(entry.split("\t"));
        const [mode, object, stage]: [string, string, number] = z
          .tuple([z.string(), z.string(), z.coerce.number().int()])
          .parse(metadata.split(" "));
        if (stage !== 0)
          throw new Failure(
            "workspace-tree",
            "index 存在未解决的冲突：" + relativePath,
            {
              relativePath,
            },
          );
        return {
          mode,
          object,
          kind: mode === "160000" ? "commit" : "blob",
          relativePath,
        };
      },
    );
  }
  /**
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  public static readMany(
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
