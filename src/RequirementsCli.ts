import { CommandDiagnosticsFailure } from "./CommandDiagnosticsFailure.ts";
import { Failure } from "./Failure.ts";
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { z } from "zod";
import { Option } from "effect";
import { spawnSync } from "node:child_process";
import { Git } from "./Git.ts";
import { WorkspaceFiles } from "./WorkspaceFiles.ts";
import { WorkspaceTree } from "./WorkspaceTree.ts";
import { RequirementsConfig } from "./RequirementsConfig.ts";
import { project } from "./Project.ts";
import type { RequirementsConfiguration } from "./RequirementsConfig.ts";
import { RequirementsDoctor } from "./RequirementsDoctor.ts";
import { RequirementsGaps } from "./RequirementsGaps.ts";
import type { RequirementsGap } from "./RequirementsGaps.ts";
import { RequirementsGraphReader } from "./RequirementsGraph.ts";
import type { GraphNeed, RequirementsGraph } from "./RequirementsGraph.ts";
import { RequirementsReviewContext } from "./RequirementsReviewBrief.ts";
import { RequirementsBuilder } from "./RequirementsBuilder.ts";
import type { RequirementsGraphBuild } from "./RequirementsBuilder.ts";
import type {
  RequirementsCoverage,
  RequirementsOwnership,
  RequirementsSources,
} from "./RequirementsSources.ts";
import type {
  ExecutableSuite,
  GherkinBlock,
  RequirementsBddMode as BddMode,
} from "./ExecutableRequirements.ts";
import { RequirementsBddProcess } from "./RequirementsBddProcess.ts";
import type {
  ReviewSnapshot,
  RequirementsReviewStore as ReviewStore,
} from "./RequirementsReviewStore.ts";
import type { ReviewRelocation } from "./RequirementsReviewProtocol.ts";

enum ImpactDirection {
  Up = "up",
  Down = "down",
}

interface ImpactStep {
  readonly depth: number;
  readonly direction: ImpactDirection;
}

interface ImpactEntry extends ImpactStep {
  readonly id: string;
}

interface ImpactAnchor {
  readonly id: string;
  readonly type: string;
  readonly title: string;
}

interface ImpactReport {
  readonly anchor: ImpactAnchor;
  readonly reached: readonly ImpactEntry[];
  readonly stale_gaps: readonly RequirementsGap[];
}

// jscpd:ignore-start — 需求子命令逐项声明独立操作，枚举排列与运行时阶段词表相互独立。
enum RequirementsCommand {
  Build = "build",
  Check = "check",
  Diff = "diff",
  Verify = "verify",
  Context = "context",
  Impact = "impact",
  Review = "review",
  Coverage = "coverage",
  RewriteStart = "rewrite-start",
  Bdd = "bdd",
  Debt = "debt",
  Slices = "slices",
  Architecture = "architecture",
}
// jscpd:ignore-end

interface CurrentBindingsVersion {
  readonly current_version: "2";
}

interface RequirementsDocuments {
  readonly graph: RequirementsGraph;
  readonly gherkinJsonFullPath: string;
}

/** @anchor cli-boundary */
export class RequirementsCli {
  private constructor() {}

  /**
   * @anchor cli-boundary
   * @throws {Failure<"requirements-cli", {}>} 命令参数不符合合同或受检 Git tree 已变化。
   * @throws {Failure<string, object>} 需求命令失败。
   * @throws {import('./CommandDiagnosticsFailure.ts').CommandDiagnosticsFailure} 需求命令诊断失败。
   * @throws {Error} 需求命令失败。
   */
  public static async run(
    repositoryFullPath: string,
    args: readonly string[],
    readInput: () => string = (): string => readFileSync(0, "utf8"),
  ): Promise<number> {
    const command: RequirementsCommand = z
      .enum(RequirementsCommand)
      .parse(args[0]);
    switch (command) {
      case RequirementsCommand.Architecture: {
        z.tuple([z.literal("architecture")]).parse(args);
        const { ArchitectureProject } =
          await import("./ArchitectureProject.ts");
        const { ArchitectureFiles } = await import("./ArchitectureFiles.ts");
        const { CheckArchitecture } = await import("./CheckArchitecture.ts");
        const { model, files } = await ArchitectureProject.load(
          repositoryFullPath,
          Option.none(),
        );
        const { violations } = ArchitectureFiles.inspect(
          model,
          repositoryFullPath,
          files,
        );
        if (violations.length)
          throw new CommandDiagnosticsFailure("architecture-files", violations);
        return CheckArchitecture.run(model, repositoryFullPath, files);
      }
      case RequirementsCommand.Slices:
        return RequirementsCli.slices(repositoryFullPath, args);
      case RequirementsCommand.RewriteStart:
        return RequirementsCli.startRewrite(repositoryFullPath, args);
      case RequirementsCommand.Diff:
        return (
          spawnSync(
            "git",
            ["--no-pager", "diff", ...args.slice(1), "--", "requirements"],
            { cwd: repositoryFullPath, stdio: "inherit", windowsHide: true },
          ).status ?? 1
        );
      case RequirementsCommand.Build:
      case RequirementsCommand.Check:
      case RequirementsCommand.Verify:
      case RequirementsCommand.Context:
      case RequirementsCommand.Impact:
      case RequirementsCommand.Review:
      case RequirementsCommand.Coverage:
      case RequirementsCommand.Bdd:
      case RequirementsCommand.Debt:
        break;
    }
    const verification: ReturnType<typeof parseArgs> =
      RequirementsCli.commandArgs(command, args);
    const reviewSnapshot: Option.Option<ReviewSnapshot> =
      command === RequirementsCommand.Review
        ? Option.some(
            (
              await import("./RequirementsReviewProtocol.ts")
            ).RequirementsReview.snapshot(repositoryFullPath),
          )
        : Option.none();
    const selected: Option.Option<string> = RequirementsCli.selectedTree(
      command,
      args,
      verification.positionals,
    );
    const revision: Option.Option<string> = Option.map(
      selected,
      (input: string): string =>
        Option.isSome(reviewSnapshot)
          ? reviewSnapshot.value.tree
          : RequirementsCli.tree(repositoryFullPath, input),
    );
    if (Option.contains(selected, "index"))
      RequirementsCli.requireCurrentBindings(
        repositoryFullPath,
        Option.getOrThrow(revision),
      );
    if (command === RequirementsCommand.Coverage) {
      const { RequirementsSources }: typeof import("./RequirementsSources.ts") =
        await import("./RequirementsSources.ts");
      const sources: RequirementsSources = await RequirementsSources.load(
        repositoryFullPath,
        revision,
      );
      const coverage: RequirementsCoverage = sources.coverage();
      process.stdout.write(JSON.stringify(coverage, null, 2) + "\n");
      return coverage.unassigned.length === 0 ? 0 : 1;
    }
    await mkdir(join(repositoryFullPath, "_build/requirements/inputs"), {
      recursive: true,
    });
    const directoryFullPath: string = await mkdtemp(
      join(repositoryFullPath, "_build/requirements/inputs/sources-"),
    );
    const sourceRelativePath: string =
      "_build/requirements/inputs/" +
      basename(directoryFullPath) +
      "/needs.json";
    try {
      const projectFullPath: string = Option.isSome(revision)
        ? join(directoryFullPath, "project")
        : repositoryFullPath;
      if (Option.isSome(revision))
        await WorkspaceTree.materialize(
          repositoryFullPath,
          projectFullPath,
          revision.value,
          [RequirementsConfig.projectRelativePath],
        );
      let result: number;
      if (command === RequirementsCommand.Review) {
        result = await RequirementsCli.review(
          repositoryFullPath,
          projectFullPath,
          sourceRelativePath,
          directoryFullPath,
          join(projectFullPath, RequirementsConfig.projectRelativePath),
          args,
          Option.getOrThrow(reviewSnapshot),
          revision,
          readInput,
        );
      } else {
        const {
          RequirementsSources,
        }: typeof import("./RequirementsSources.ts") =
          await import("./RequirementsSources.ts");
        const sources: RequirementsSources = await RequirementsSources.load(
          repositoryFullPath,
          revision,
        );
        if (
          command === RequirementsCommand.Verify &&
          Option.contains(selected, "index")
        )
          WorkspaceFiles.requireStaged(
            sources.model,
            repositoryFullPath,
            Option.getOrThrow(revision),
          );
        const ownership: Option.Option<RequirementsOwnership> =
          RequirementsCli.validateOwnership(command, sources);
        await sources.generate(sourceRelativePath);
        result = await RequirementsCli.execute(
          repositoryFullPath,
          args,
          command,
          sourceRelativePath,
          projectFullPath,
          ownership,
          directoryFullPath,
          revision,
          verification.values.strict === true,
          z
            .string()
            .min(1)
            .optional()
            .transform(Option.fromUndefinedOr)
            .parse(verification.values.base),
        );
      }
      if (Option.isSome(revision)) {
        const after: string = RequirementsCli.tree(
          repositoryFullPath,
          Option.getOrThrow(selected),
        );
        if (after !== revision.value)
          throw new Failure(
            "requirements-cli",
            "检视期间受检 Git tree 已变化",
            {},
          );
      }
      return result;
    } finally {
      await rm(directoryFullPath, { recursive: true });
    }
  }

  /**
   * @throws {Failure<"requirements-cli", {}>} 命令参数不符合合同。
   */
  private static commandArgs(
    command: RequirementsCommand,
    args: readonly string[],
  ): ReturnType<typeof parseArgs> {
    const verification: ReturnType<typeof parseArgs> = parseArgs({
      args: command === RequirementsCommand.Verify ? [...args.slice(1)] : [],
      allowPositionals: true,
      options: { strict: { type: "boolean" }, base: { type: "string" } },
    });
    if (
      command === RequirementsCommand.Verify &&
      verification.positionals.length > 1
    )
      throw new Failure(
        "requirements-cli",
        "verify 仅接受 HEAD 或 index，以及 --strict",
        {},
      );
    if (
      command === RequirementsCommand.Debt &&
      (args.length !== 2 || args[1] !== "status")
    )
      throw new Failure(
        "requirements-cli",
        "debt 仅提供只读 status，基线直接取自 HEAD",
        {},
      );
    if (
      command === RequirementsCommand.Bdd &&
      (args.length < 2 || args.length > 3)
    ) {
      if (args.length !== 4 || args[1] !== "run" || args[2] !== "--design")
        throw new Failure(
          "requirements-cli",
          "bdd 需要 lint 或 run，可选 HEAD、index 或 run --design UUID",
          {},
        );
    }
    return verification;
  }

  /**
   * @throws {Failure<"requirements-cli", {}>} slices 需要工程相对文件路径。
   * @throws {Failure<"requirements-cli", { relativePath: string; }>} slices 仅接受工程相对路径。
   * @throws {Failure<"architecture-model", {}>} LikeC4 项目必须包含唯一的 model.c4。
   * @throws {Error} slices 扫描失败。
   */
  private static async slices(
    repositoryFullPath: string,
    args: readonly string[],
  ): Promise<number> {
    if (args.length < 2)
      throw new Failure("requirements-cli", "slices 需要工程相对文件路径", {});
    const relativePaths: readonly string[] =
      args.length === 2 && args[1] === "--stdin"
        ? z
            .array(z.string().min(1))
            .min(1)
            .parse(JSON.parse(readFileSync(0, "utf8")))
        : args.slice(1);
    for (const relativePath of relativePaths)
      if (
        relativePath.startsWith("/") ||
        relativePath.includes(":") ||
        relativePath.includes("\\") ||
        relativePath.split("/").includes("..")
      )
        throw new Failure(
          "requirements-cli",
          "slices 仅接受工程相对路径：" + relativePath,
          {
            relativePath,
          },
        );
    const { RequirementsSources }: typeof import("./RequirementsSources.ts") =
      await import("./RequirementsSources.ts");
    process.stdout.write(
      JSON.stringify(
        await RequirementsSources.inventory(repositoryFullPath, relativePaths),
        null,
        2,
      ) + "\n",
    );
    return 0;
  }

  /**
   * @throws {Failure<"requirements-cli", {}>} rewrite-start 仅接受待重写分支。
   */
  private static async startRewrite(
    repositoryFullPath: string,
    args: readonly string[],
  ): Promise<number> {
    if (args.length > 2)
      throw new Failure(
        "requirements-cli",
        "rewrite-start 仅接受待重写分支",
        {},
      );
    if (
      RequirementsConfig.readDocument(
        join(repositoryFullPath, RequirementsConfig.projectRelativePath),
      ).workflow.audit === "off"
    )
      return 0;
    const ref: string =
      args.length === 2 ? z.string().min(1).parse(args[1]) : "HEAD";
    const {
      RequirementsReviewStore,
    }: typeof import("./RequirementsReviewStore.ts") =
      await import("./RequirementsReviewStore.ts");
    const store: ReviewStore = new RequirementsReviewStore(repositoryFullPath);
    try {
      store.startRewrite(
        Git.run(repositoryFullPath, [
          "rev-parse",
          "--verify",
          ref + "^{commit}",
        ]),
      );
    } finally {
      store.close();
    }
    return 0;
  }

  private static selectedTree(
    command: RequirementsCommand,
    args: readonly string[],
    positionals: readonly string[],
  ): Option.Option<string> {
    if (command === RequirementsCommand.Review) return Option.some("index");
    if (command === RequirementsCommand.Bdd && args.length === 3)
      return Option.some(z.enum(["HEAD", "index"]).parse(args[2]));
    if (command === RequirementsCommand.Verify && positionals.length === 1)
      return Option.some(z.enum(["HEAD", "index"]).parse(positionals[0]));
    return Option.none();
  }

  private static tree(repositoryFullPath: string, selected: string): string {
    return selected === "index"
      ? Git.indexTree(repositoryFullPath)
      : Git.run(repositoryFullPath, ["rev-parse", "HEAD^{tree}"]);
  }

  /**
   * @throws {Failure<"git", { relativePath: string; stderr: string; }>} 读取受检文件失败。
   */
  private static requireCurrentBindings(
    repositoryFullPath: string,
    revision: string,
  ): void {
    if (
      !WorkspaceTree.list(repositoryFullPath, revision, [
        RequirementsConfig.bindingsRelativePath,
      ]).length
    )
      return;
    const currentBindingsSchema: z.ZodType<CurrentBindingsVersion> = z.object({
      current_version: z.literal("2"),
    });
    currentBindingsSchema.parse(
      JSON.parse(
        Git.treeFile(
          repositoryFullPath,
          revision,
          RequirementsConfig.bindingsRelativePath,
        ),
      ),
    );
  }

  /**
   * @throws {Failure<"requirements-unassigned", { paths: readonly string[]; }>} 现役源码未声明规范归属。
   */
  private static validateOwnership(
    command: RequirementsCommand,
    sources: RequirementsSources,
  ): Option.Option<RequirementsOwnership> {
    if (
      ![
        RequirementsCommand.Check,
        RequirementsCommand.Verify,
        RequirementsCommand.Debt,
      ].includes(command)
    )
      return Option.none();
    const current: RequirementsOwnership = sources.ownership();
    if (current.unassigned.length > 0)
      throw new Failure("requirements-unassigned", "现役源码未声明规范归属", {
        paths: current.unassigned,
      });
    if (current.pending.length > 0)
      process.stderr.write(
        "尚未迁移的规范范围：" + current.pending.join(", ") + "\n",
      );
    return Option.some(current);
  }

  /**
   * @throws {Failure<"requirements-review-protocol", {}>} 检视命令参数不符合合同。
   * @throws {Failure<string, object>} 检视命令失败。
   * @throws {import('./CommandDiagnosticsFailure.ts').CommandDiagnosticsFailure} 检视诊断失败。
   */
  private static async review(
    repositoryFullPath: string,
    projectFullPath: string,
    sourceRelativePath: string,
    slotFullPath: string,
    cwd: string,
    args: readonly string[],
    reviewSnapshot: ReviewSnapshot,
    revision: Option.Option<string>,
    readInput: () => string,
  ): Promise<number> {
    const {
      RequirementsReview,
    }: typeof import("./RequirementsReviewProtocol.ts") =
      await import("./RequirementsReviewProtocol.ts");
    return RequirementsReview.run(
      repositoryFullPath,
      cwd,
      /**
       * @throws {Failure<"requirements-sources", { id: string; }>} 需求绑定 key 与 id 不一致。
       * @throws {Failure<"architecture-model", { models: string[]; }>} LikeC4 项目必须包含唯一的 model.c4。
       * @throws {Failure<string, object>} 架构模型解析或构图失败。
       */
      async (): Promise<Option.Option<RequirementsGraph>> => {
        const {
          RequirementsSources,
        }: typeof import("./RequirementsSources.ts") =
          await import("./RequirementsSources.ts");
        const sources: RequirementsSources = await RequirementsSources.load(
          repositoryFullPath,
          revision,
        );
        await sources.generate(sourceRelativePath);
        return Option.map(
          await RequirementsCli.graph(
            repositoryFullPath,
            projectFullPath,
            sourceRelativePath,
            slotFullPath,
          ),
          (documents: RequirementsDocuments): RequirementsGraph =>
            documents.graph,
        );
      },
      RequirementsConfig.load(cwd),
      args.slice(1),
      reviewSnapshot,
      /**
       * @throws {Failure<"requirements-review-protocol", {}>} 搬迁基线构图失败。
       * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
       * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
       * @throws {Failure<string, object>} 搬迁快照读取失败。
       */
      (): Promise<ReviewRelocation> =>
        RequirementsCli.reviewRelocation(
          repositoryFullPath,
          sourceRelativePath,
          slotFullPath,
          reviewSnapshot,
        ),
      readInput,
    );
  }

  /**
   * @throws {Failure<"requirements-review-protocol", {}>} 搬迁基线构图失败。
   * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   * @throws {Failure<string, object>} 架构模型解析或构图失败。
   */
  private static async reviewRelocation(
    repositoryFullPath: string,
    sourceRelativePath: string,
    slotFullPath: string,
    snapshot: ReviewSnapshot,
  ): Promise<ReviewRelocation> {
    const baselineFullPath: string = join(slotFullPath, "baseline");
    await WorkspaceTree.materialize(
      repositoryFullPath,
      baselineFullPath,
      snapshot.head,
      [RequirementsConfig.projectRelativePath],
    );
    const baselineRelativePath: string = relative(
      repositoryFullPath,
      join(slotFullPath, "baseline-sources.json"),
    ).replaceAll("\\", "/");
    const { RequirementsSources }: typeof import("./RequirementsSources.ts") =
      await import("./RequirementsSources.ts");
    const sources: RequirementsSources = await RequirementsSources.load(
      repositoryFullPath,
      Option.some(snapshot.head),
    );
    await sources.generate(
      baselineRelativePath,
      Git.renames(
        repositoryFullPath,
        snapshot.head,
        Option.some(snapshot.tree),
      ),
    );
    const documents: Option.Option<RequirementsDocuments> =
      await RequirementsCli.graph(
        repositoryFullPath,
        baselineFullPath,
        baselineRelativePath,
        join(slotFullPath, "baseline-build"),
      );
    if (Option.isNone(documents))
      throw new Failure("requirements-review-protocol", "搬迁基线构图失败", {});
    const requirementsFullPath: string = join(
      baselineFullPath,
      RequirementsConfig.projectRelativePath,
    );
    return {
      baseline: documents.value.graph,
      requirementsFullPath,
      configuration: RequirementsConfig.load(requirementsFullPath),
      before: RequirementsSources.projectionFingerprints(
        join(repositoryFullPath, baselineRelativePath),
      ),
      after: RequirementsSources.projectionFingerprints(
        join(repositoryFullPath, sourceRelativePath),
      ),
    };
  }

  /**
   * @throws {Failure<"requirements-cli", {}>} check 不接受额外参数。
   * @throws {Failure<string, object>} 需求检查失败。
   * @throws {import('./CommandDiagnosticsFailure.ts').CommandDiagnosticsFailure} 需求检查诊断失败。
   */
  private static async execute(
    repositoryFullPath: string,
    args: readonly string[],
    command: RequirementsCommand,
    sourceRelativePath: string,
    projectFullPath: string,
    ownership: Option.Option<RequirementsOwnership>,
    slotFullPath: string,
    revision: Option.Option<string>,
    strict: boolean,
    base: Option.Option<string>,
  ): Promise<number> {
    if (command === RequirementsCommand.Bdd)
      return RequirementsCli.bdd(
        repositoryFullPath,
        projectFullPath,
        sourceRelativePath,
        args,
      );
    if (command === RequirementsCommand.Build)
      return RequirementsCli.build(
        repositoryFullPath,
        args.slice(1),
        sourceRelativePath,
      );
    // @non-manual-path 正式需求工程的固定入口，不是治理源码扫描范围。
    const cwd: string = join(projectFullPath, "requirements");
    if (
      command === RequirementsCommand.Debt ||
      command === RequirementsCommand.Verify
    )
      return RequirementsCli.debt(
        repositoryFullPath,
        projectFullPath,
        sourceRelativePath,
        Option.getOrThrow(ownership),
        command,
        slotFullPath,
        revision,
        base,
        strict,
      );
    if (
      command === RequirementsCommand.Context ||
      command === RequirementsCommand.Impact
    )
      return RequirementsCli.graphQuery(
        repositoryFullPath,
        projectFullPath,
        sourceRelativePath,
        slotFullPath,
        cwd,
        args.slice(1),
        command,
      );
    if (args.length !== 1)
      throw new Failure("requirements-cli", "check 不接受额外参数", {});
    const configuration: RequirementsConfiguration =
      RequirementsConfig.load(cwd);
    RequirementsDoctor.validate(configuration);
    const documents: Option.Option<RequirementsDocuments> =
      await RequirementsCli.graph(
        repositoryFullPath,
        projectFullPath,
        sourceRelativePath,
        slotFullPath,
      );
    if (Option.isNone(documents)) return 1;
    const { graph }: RequirementsDocuments = documents.value;
    RequirementsGaps.validate(configuration, graph);
    if (!configuration.workflow.bdd) return 0;
    const {
      ExecutableRequirements,
    }: typeof import("./ExecutableRequirements.ts") =
      await import("./ExecutableRequirements.ts");
    ExecutableRequirements.parse(
      readFileSync(documents.value.gherkinJsonFullPath, "utf8"),
    );
    return 0;
  }

  /**
   * @throws {Failure<"requirements-debt", { file: string; }>} 保留已删除或不再受审条目的证明。
   * @throws {Failure<"requirements-debt", {}>} 检查期间 HEAD 已变化。
   * @throws {Failure<string, object>} 欠账检查失败。
   */
  private static async debt(
    repositoryFullPath: string,
    projectFullPath: string,
    sourceRelativePath: string,
    ownership: RequirementsOwnership,
    command: RequirementsCommand,
    slotFullPath: string,
    revision: Option.Option<string>,
    base: Option.Option<string>,
    strict: boolean,
  ): Promise<number> {
    const {
      RequirementsDebt,
      DebtAction,
    }: typeof import("./RequirementsDebt.ts") =
      await import("./RequirementsDebt.ts");
    const reference: Option.Option<string> = Git.head(repositoryFullPath);
    return RequirementsDebt.run(
      repositoryFullPath,
      projectFullPath,
      sourceRelativePath,
      ownership,
      command === RequirementsCommand.Debt
        ? DebtAction.Status
        : strict
          ? DebtAction.Strict
          : DebtAction.Check,
      reference,
      slotFullPath,
      revision,
      base,
    );
  }

  /**
   * @throws {Failure<"requirements-cli", {}>} build 需要构建分组名。
   */
  private static async build(
    repositoryFullPath: string,
    args: readonly string[],
    sourceRelativePath: string,
  ): Promise<number> {
    const build: ReturnType<typeof parseArgs> = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {},
    });
    const slot: string = z
      .string()
      .min(1)
      .refine(
        (value: string): boolean =>
          basename(value) === value && value !== "." && value !== "..",
      )
      .parse(build.positionals[0]);
    if (build.positionals.length !== 1)
      throw new Failure("requirements-cli", "build 需要构建分组名", {});
    const slotFullPath = join(repositoryFullPath, "_build/requirements", slot);
    const buildResult = await RequirementsBuilder.graph(
      repositoryFullPath,
      repositoryFullPath,
      sourceRelativePath,
      slotFullPath,
      true,
    );
    if (buildResult.code !== 0) return buildResult.code;
    const violations: readonly string[] = project().glossary(
      repositoryFullPath,
      buildResult.documents,
    );
    for (const violation of violations) process.stderr.write(violation + "\n");
    return violations.length === 0 ? 0 : 1;
  }

  private static async graphQuery(
    repositoryFullPath: string,
    projectFullPath: string,
    sourceRelativePath: string,
    slotFullPath: string,
    cwd: string,
    args: readonly string[],
    command: RequirementsCommand,
  ): Promise<number> {
    const parsed: ReturnType<typeof parseArgs> = parseArgs({
      args,
      allowPositionals: false,
      options: {
        id: { type: "string" },
        depth: { type: "string" },
      },
    });
    const id: string = z.string().min(1).parse(parsed.values.id);
    const documents: Option.Option<RequirementsDocuments> =
      await RequirementsCli.graph(
        repositoryFullPath,
        projectFullPath,
        sourceRelativePath,
        slotFullPath,
      );
    if (Option.isNone(documents)) return 1;
    const { graph }: RequirementsDocuments = documents.value;
    if (command === RequirementsCommand.Context) {
      process.stdout.write(
        JSON.stringify(RequirementsReviewContext.read(graph, id), null, 2) +
          "\n",
      );
      return 0;
    }
    const depth: number = z.coerce
      .number()
      .int()
      .positive()
      .default(5)
      .parse(parsed.values.depth);
    process.stdout.write(
      JSON.stringify(
        RequirementsCli.impact(graph, RequirementsConfig.load(cwd), id, depth),
        null,
        2,
      ) + "\n",
    );
    return 0;
  }

  /**
   * @throws {Failure<"requirements-builder", { needsJsonFullPath: string; }>} 需求构建未生成 needs.json。
   * @throws {Failure<"requirements-graph", { current_version: string; }>} needs.json 缺少 current_version。
   * @throws {Failure<"requirements-graph", { key: string; }>} needs.json 的 need 键与 id 不一致。
   */
  private static async graph(
    repositoryFullPath: string,
    projectFullPath: string,
    sourceRelativePath: string,
    slotFullPath: string,
  ): Promise<Option.Option<RequirementsDocuments>> {
    const build: RequirementsGraphBuild = await RequirementsBuilder.graph(
      repositoryFullPath,
      projectFullPath,
      sourceRelativePath,
      slotFullPath,
    );
    if (build.code !== 0) return Option.none();
    return Option.some({
      graph: RequirementsGraphReader.load(build.needsJsonFullPath),
      gherkinJsonFullPath: build.gherkinJsonFullPath,
    });
  }

  /**
   * @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  private static visitImpactFrontier(
    graph: RequirementsGraph,
    id: string,
    level: number,
    frontier: readonly string[],
    reached: ReadonlyMap<string, ImpactStep>,
    addReached: (id: string, step: ImpactStep) => void,
    appendNext: (value: string) => void,
  ): void {
    for (const current of frontier) {
      const need: GraphNeed = graph.need(current);
      for (const target of need.implements) {
        if (target === id || reached.has(target)) continue;
        addReached(target, { depth: level, direction: ImpactDirection.Up });
        appendNext(target);
      }
      for (const source of need.implementsBack) {
        if (source === id || reached.has(source)) continue;
        addReached(source, { depth: level, direction: ImpactDirection.Down });
        appendNext(source);
      }
    }
  }

  /**
   * @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  private static impact(
    graph: RequirementsGraph,
    configuration: RequirementsConfiguration,
    id: string,
    depth: number,
  ): ImpactReport {
    const anchor: GraphNeed = graph.need(id);
    const reached: Map<string, ImpactStep> = new Map();
    let frontier: readonly string[] = [id];
    for (let level: number = 1; level <= depth; level += 1) {
      const next: string[] = [];
      RequirementsCli.visitImpactFrontier(
        graph,
        id,
        level,
        frontier,
        reached,
        reached.set.bind(reached),
        next.push.bind(next),
      );
      frontier = next;
      if (frontier.length === 0) break;
    }
    const ids: ReadonlySet<string> = new Set([id, ...reached.keys()]);
    const entries: ImpactEntry[] = [...reached.entries()].map(
      ([needId, entry]: readonly [string, ImpactStep]): ImpactEntry => ({
        id: needId,
        ...entry,
      }),
    );
    entries.sort((left: ImpactEntry, right: ImpactEntry): number => {
      const byDepth: number = left.depth - right.depth;
      if (byDepth !== 0) return byDepth;
      return left.id.localeCompare(right.id, "en");
    });
    return {
      anchor: { id: anchor.id, type: anchor.type, title: anchor.title },
      reached: entries,
      stale_gaps: RequirementsGaps.gaps(configuration, graph, new Set()).filter(
        (gap: RequirementsGap): boolean => ids.has(gap.id),
      ),
    };
  }

  /**
   * @throws {Failure<"requirements-cli", { design: string; }>} 设计没有可执行场景。
   * @throws {import('./CommandDiagnosticsFailure.ts').CommandDiagnosticsFailure} 可执行规范诊断失败。
   * @throws {Failure<"bdd-language", {}>} 必须使用 # language: zh-CN。
   * @throws {Failure<"executable-requirements", {}>} 可执行规范加载失败。
   */
  private static async bdd(
    repositoryFullPath: string,
    projectFullPath: string,
    sourceRelativePath: string,
    args: readonly string[],
  ): Promise<number> {
    const {
      ExecutableRequirements,
      RequirementsBddMode,
    }: typeof import("./ExecutableRequirements.ts") =
      await import("./ExecutableRequirements.ts");
    const mode: BddMode = z
      .enum([RequirementsBddMode.Lint, RequirementsBddMode.Run])
      .parse(args[1]);
    if (
      !RequirementsConfig.readDocument(
        join(projectFullPath, RequirementsConfig.projectRelativePath),
      ).workflow.bdd
    ) {
      process.stdout.write("BDD 已关闭，跳过场景检查与执行。\n");
      return 0;
    }
    const suite: ExecutableSuite = await ExecutableRequirements.project(
      repositoryFullPath,
      projectFullPath,
      sourceRelativePath,
    );

    if (mode === RequirementsBddMode.Lint) return 0;
    if (args.length !== 4)
      return RequirementsBddProcess.run(repositoryFullPath, suite.blocks);
    const design: string = z.uuid().parse(args[3]);
    if (
      !suite.blocks.some(
        (block: GherkinBlock): boolean => block.needId === design,
      )
    )
      throw new Failure("requirements-cli", "设计没有可执行场景：" + design, {
        design,
      });
    return RequirementsBddProcess.run(
      repositoryFullPath,
      suite.blocks.filter(
        (block: GherkinBlock): boolean => block.needId === design,
      ),
    );
  }
}
