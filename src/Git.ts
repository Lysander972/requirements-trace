import { Failure } from "./Failure.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync, spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { Option } from "effect";
import { z } from "zod";
import { join, resolve } from "node:path";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";

/** @anchor review-propagation */
export class Git {
  private static readonly fixtureContext: AsyncLocalStorage<boolean> =
    new AsyncLocalStorage();

  public static withFixtureContext<Value>(run: () => Value): Value {
    return Git.fixtureContext.run(true, run);
  }

  /** @anchor review-propagation */
  public static cleanEnv(inheritContext: boolean = true): NodeJS.ProcessEnv {
    // jscpd:ignore-start — 显式环境白名单逐项读取同名键，静态环境门禁依赖这些映射。
    return {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      ProgramData: process.env.ProgramData,
      PATHEXT: process.env.PATHEXT,
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      APPDATA: process.env.APPDATA,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,

      ...(inheritContext && Git.fixtureContext.getStore() !== true
        ? {
            GIT_DIR: process.env.GIT_DIR,
            GIT_COMMON_DIR: process.env.GIT_COMMON_DIR,
            GIT_WORK_TREE: process.env.GIT_WORK_TREE,
            GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
            GIT_PREFIX: process.env.GIT_PREFIX,
          }
        : {}),
    };
    // jscpd:ignore-end
  }

  private constructor() {}

  /** @anchor process-boundary */
  public static repositoryRoot(): string {
    return Git.run(process.cwd(), ["rev-parse", "--show-toplevel"]);
  }

  public static head(repositoryFullPath: string): Option.Option<string> {
    const args: readonly string[] = ["rev-parse", "--verify", "HEAD"];
    return Git.succeeds(repositoryFullPath, args)
      ? Option.some(Git.run(repositoryFullPath, args))
      : Option.none();
  }

  /**
   * @anchor process-boundary
   */
  public static run(
    repositoryFullPath: string,
    args: readonly string[],
    inheritContext: boolean = true,
  ): string {
    const output: string = execFileSync(
      "git",
      ["-c", "core.quotepath=false", ...args],
      {
        cwd: repositoryFullPath,
        env: Git.cleanEnv(inheritContext),
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        timeout: 60000,
      },
    );
    // eslint-disable-next-line no-restricted-properties -- Git 机器协议输出需去除命令行定界空白。
    return output.trim();
  }

  /** @anchor hook-boundary */
  public static renames(
    repositoryFullPath: string,
    revision: string,
    target: Option.Option<string> = Option.none(),
  ): ReadonlyMap<string, string> {
    const fields: readonly string[] = Git.run(repositoryFullPath, [
      "diff",
      "--name-status",
      "-z",
      "--find-renames",
      "--diff-filter=R",
      revision,
      ...Option.toArray(target),
    ])
      .split("\0")
      .filter(Boolean);
    const paths: Map<string, string> = new Map();
    for (let index: number = 0; index < fields.length; index += 3) {
      paths.set(
        z.string().parse(fields[index + 1]),
        z.string().parse(fields[index + 2]),
      );
    }
    return paths;
  }

  public static succeeds(
    repositoryFullPath: string,
    args: readonly string[],
  ): boolean {
    const result: SpawnSyncReturns<string> = spawnSync("git", [...args], {
      cwd: repositoryFullPath,
      env: Git.cleanEnv(),
      encoding: "utf8",
      windowsHide: true,
      timeout: 60000,
    });
    const error: Option.Option<Error> = Option.fromUndefinedOr(result.error);
    if (Option.isSome(error)) throw error.value;
    return result.status === 0;
  }

  public static indexTree(repositoryFullPath: string): string {
    const inputsFullPath: string = join(repositoryFullPath, "_build/git");
    mkdirSync(inputsFullPath, { recursive: true });
    const inputFullPath: string = mkdtempSync(join(inputsFullPath, "index-"));
    const indexFullPath: string = join(inputFullPath, "index");
    try {
      copyFileSync(Git.privatePath(repositoryFullPath, "index"), indexFullPath);
      const output: string = execFileSync("git", ["write-tree"], {
        cwd: repositoryFullPath,
        env: { ...Git.cleanEnv(), GIT_INDEX_FILE: indexFullPath },
        encoding: "utf8",
        windowsHide: true,
        timeout: 60000,
      });
      // eslint-disable-next-line no-restricted-properties -- Git 机器协议输出需去除命令行定界空白。
      return output.trim();
    } finally {
      rmSync(inputFullPath, { recursive: true });
    }
  }

  /** @anchor review-ledger */
  public static privatePath(repositoryFullPath: string, name: string): string {
    return Git.run(repositoryFullPath, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      name,
    ]);
  }

  /** @anchor execution-snapshot */
  public static alternateIndex(repositoryFullPath: string): boolean {
    const gitDirectoryFullPath: string = Git.run(repositoryFullPath, [
      "rev-parse",
      "--absolute-git-dir",
    ]);
    return (
      resolve(Git.privatePath(repositoryFullPath, "index")) !==
      resolve(gitDirectoryFullPath, "index")
    );
  }

  /**
   * 受检树文件**原文**唯一封装：不经 trim（`Git.run` 会剪掉行尾，用于文本内容会失真），
   * 已枚举对象必须可读取；缺席或 Git 失败直接报错，不伪造空文件。
   * @anchor review-notes-io
   * @throws {Failure<"git", { relativePath: string; stderr: string; }>} 读取受检文件失败。
   */
  public static treeFile(
    repositoryFullPath: string,
    revision: string,
    relativePath: string,
  ): string {
    const result: SpawnSyncReturns<string> = spawnSync(
      "git",
      ["-C", repositoryFullPath, "show", revision + ":" + relativePath],
      {
        encoding: "utf8",
        env: Git.cleanEnv(),
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        timeout: 60000,
      },
    );
    const error: Option.Option<Error> = Option.fromUndefinedOr(result.error);
    if (Option.isSome(error)) throw error.value;
    if (result.status !== 0) {
      throw new Failure(
        "git",
        `读取受检文件 ${relativePath} 失败: ${result.stderr}`,
        {
          relativePath,
          stderr: result.stderr,
        },
      );
    }
    return result.stdout;
  }

  /**
   * @fallback 空对象集合无需启动 cat-file，返回空映射。
   * @anchor review-notes-io
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  public static blobs(
    repositoryFullPath: string,
    objects: readonly string[],
  ): ReadonlyMap<string, string> {
    if (objects.length === 0) return new Map();
    const unique: string[] = [...new Set(objects)];
    const output: Buffer = execFileSync("git", ["cat-file", "--batch", "-Z"], {
      cwd: repositoryFullPath,
      env: Git.cleanEnv(),
      input: unique.join("\0") + "\0",
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      timeout: 60000,
    });
    const contents: Map<string, string> = new Map();
    let offset: number = 0;
    for (const object of unique) {
      const headerEnd: number = output.indexOf(0, offset);
      const [, , size]: [string, "blob", number] = z
        .tuple([
          z.string().length(40),
          z.literal("blob"),
          z.coerce.number().int().nonnegative(),
        ])
        .parse(output.toString("utf8", offset, headerEnd).split(" "));
      const end: number = headerEnd + 1 + size;
      if (headerEnd < offset || output[end] !== 0) {
        throw new Failure(
          "git",
          "git cat-file 输出不符合 batch 协议: " + object,
          { object },
        );
      }
      contents.set(object, output.toString("utf8", headerEnd + 1, end));
      offset = end + 1;
    }
    if (offset !== output.length)
      throw new Failure("git", "git cat-file 输出包含未消费内容", {});
    return contents;
  }
}
