import { CommandDiagnosticsFailure } from "./CommandDiagnosticsFailure.ts";
import { Failure } from "./Failure.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Writable } from "node:stream";
import { EventEmitter } from "node:events";
import { generateMessages } from "@cucumber/gherkin";
import {
  IdGenerator,
  PickleStepType,
  SourceMediaType,
  TestStepResultStatus,
} from "@cucumber/messages";
import type {
  Envelope,
  Location,
  Pickle,
  PickleStep,
  TestStep,
  Step,
} from "@cucumber/messages";
import type { formatterHelpers } from "@cucumber/cucumber";
import type {
  IResolvedConfiguration,
  IRunResult,
} from "@cucumber/cucumber/api";
import { z } from "zod";
import { Option, Record as EffectRecord } from "effect";
import { RequirementsBuilder } from "./RequirementsBuilder.ts";
import type { RequirementSteps } from "./RequirementSteps.ts";
import { Git } from "./Git.ts";
import { RequirementsConfig } from "./RequirementsConfig.ts";

interface SourcePosition {
  readonly line: number;
  readonly column: number;
}
export interface GherkinBlock {
  readonly fileRelativePath: string;
  readonly needId: string;
  readonly blockIndex: number;
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly lines: readonly SourcePosition[];
  readonly source: string;
}
interface ExtractedBlocks {
  readonly blocks: readonly GherkinBlock[];
}
export interface ExecutableSuite extends ExtractedBlocks {
  readonly scenarios: ReadonlyMap<string, number>;
}
export enum RequirementsBddMode {
  Lint = "lint",
  Run = "run",
}

export class ExecutableRequirements {
  private constructor() {}

  private static readonly positionSchema: z.ZodType<SourcePosition> = z.object({
    line: z.number().int().positive(),
    column: z.number().int().positive(),
  });
  public static readonly blockSchema: z.ZodType<GherkinBlock> = z.object({
    fileRelativePath: z.string(),
    needId: z.uuid(),
    blockIndex: z.number().int(),
    startLine: z.number().int().positive(),
    startColumn: z.number().int().positive(),
    endLine: z.number().int().positive(),
    endColumn: z.number().int().positive(),
    lines: z.array(ExecutableRequirements.positionSchema),
    source: z.string(),
  });

  /**
   * @throws {Failure<"bdd-language", { fileRelativePath: string; needId: string; line: number; column: number; }>} 必须使用 # language: zh-CN。
   * @throws {Failure<"executable-requirements", { message: string; }>} Gherkin 解析失败。
   * @throws {Failure<"executable-requirements", { fileRelativePath: string; startLine: number; startColumn: number; needId: string; }>} Gherkin 代码块不包含可执行场景。
   */
  public static async parseFiles(
    repositoryFullPath: string,
    fileRelativePaths: readonly string[],
    projectFullPath: string = repositoryFullPath,
    sourceRelativePath: string = "_build/requirements/sources.json",
  ): Promise<ExecutableSuite> {
    const { blocks } = RequirementsBuilder.read(
      repositoryFullPath,
      projectFullPath,
      sourceRelativePath,
      fileRelativePaths,
    );
    return ExecutableRequirements.parse(JSON.stringify({ blocks }));
  }

  /**
   * @throws {Failure<"bdd-language", { fileRelativePath: string; needId: string; line: number; column: number; }>} 必须使用 # language: zh-CN。
   * @throws {Failure<"executable-requirements", { message: string; }>} Gherkin 解析失败。
   * @throws {Failure<"executable-requirements", { fileRelativePath: string; startLine: number; startColumn: number; needId: string; }>} Gherkin 代码块不包含可执行场景。
   * @fallback 每个设计的首个 Gherkin 块从零累计场景。
   */
  public static parse(output: string): ExecutableSuite {
    const result: ExtractedBlocks = z
      .object({ blocks: z.array(ExecutableRequirements.blockSchema) })
      .parse(JSON.parse(output));
    const scenarios: Map<string, number> = new Map();
    for (const block of result.blocks) {
      const count: number = ExecutableRequirements.scenarioCount(block);
      // @fallback 每个设计的首个块之前已有场景数为零。
      const prior: number = scenarios.get(block.needId) ?? 0;
      scenarios.set(block.needId, prior + count);
    }
    return { blocks: result.blocks, scenarios };
  }

  /**
   * @throws {Failure<"bdd-language", { fileRelativePath: string; needId: string; line: number; column: number; }>} 必须使用 # language: zh-CN。
   * @throws {Failure<"executable-requirements", { message: string; }>} Gherkin 解析失败。
   * @throws {Failure<"executable-requirements", { fileRelativePath: string; startLine: number; startColumn: number; needId: string; }>} Gherkin 代码块不包含可执行场景。
   */
  private static scenarioCount(block: GherkinBlock): number {
    if (block.source.split("\n")[0] !== "# language: zh-CN")
      throw new Failure("bdd-language", "必须使用 # language: zh-CN", {
        fileRelativePath: block.fileRelativePath,
        needId: block.needId,
        line: block.startLine,
        column: block.startColumn,
      });
    const messages: readonly Envelope[] = generateMessages(
      block.source,
      block.fileRelativePath,
      SourceMediaType.TEXT_X_CUCUMBER_GHERKIN_PLAIN,
      {
        newId: IdGenerator.uuid(),
        includeGherkinDocument: true,
        includePickles: true,
        includeSource: false,
      },
    );
    for (const message of messages) {
      const error: Option.Option<NonNullable<Envelope["parseError"]>> =
        Option.fromUndefinedOr(message.parseError);
      if (Option.isSome(error))
        throw new Failure(
          "executable-requirements",
          `${ExecutableRequirements.location(block, ExecutableRequirements.positionSchema.parse(error.value.source.location))} ${error.value.message}`,
          { message: error.value.message },
        );
    }
    const pickles: readonly Pickle[] = messages.flatMap(
      (message: Envelope): readonly Pickle[] =>
        Option.toArray(Option.fromUndefinedOr(message.pickle)),
    );
    const count: number = pickles.length;
    if (count === 0)
      throw new Failure(
        "executable-requirements",
        `${block.fileRelativePath}:${String(block.startLine)}:${String(block.startColumn)} [${block.needId}] Gherkin 代码块不包含可执行场景`,
        {
          fileRelativePath: block.fileRelativePath,
          startLine: block.startLine,
          startColumn: block.startColumn,
          needId: block.needId,
        },
      );
    return pickles.filter(
      (pickle: Pickle): boolean =>
        pickle.steps.some(
          (step: PickleStep): boolean => step.type === PickleStepType.ACTION,
        ) &&
        pickle.steps.some(
          (step: PickleStep): boolean => step.type === PickleStepType.OUTCOME,
        ),
    ).length;
  }

  /**
   * @throws {Failure<"bdd-language", { fileRelativePath: string; needId: string; line: number; column: number; }>} 必须使用 # language: zh-CN。
   * @throws {Failure<"executable-requirements", { message: string; }>} Gherkin 解析失败。
   */
  public static project(
    repositoryFullPath: string,
    projectFullPath: string,
    sourceRelativePath: string,
  ): Promise<ExecutableSuite> {
    const projectRelativePath: string = RequirementsConfig.projectRelativePath;
    const directoryFullPath: string = join(
      projectFullPath,
      projectRelativePath,
    );
    const files: readonly string[] = RequirementsConfig.files(
      directoryFullPath,
    ).map((file: string): string =>
      join(projectRelativePath, file).replaceAll("\\", "/"),
    );
    return ExecutableRequirements.parseFiles(
      repositoryFullPath,
      files,
      projectFullPath,
      sourceRelativePath,
    );
  }

  /**
   * @throws {CommandDiagnosticsFailure} 可执行规范执行失败。
   * @throws {Failure<"bdd-language", { fileRelativePath: string; needId: string; line: number; column: number; }>} 必须使用 # language: zh-CN。
   * @throws {Failure<"executable-requirements", { message: string; }>} Gherkin 解析失败。
   */
  public static async run(
    repositoryFullPath: string,
    mode: RequirementsBddMode,
    fileRelativePaths: readonly string[],
    projectFullPath: string = repositoryFullPath,
    register: Option.Option<(steps: RequirementSteps) => void> = Option.none(),
    sourceRelativePath: string = "_build/requirements/sources.json",
  ): Promise<number> {
    const { blocks }: ExtractedBlocks = await ExecutableRequirements.parseFiles(
      repositoryFullPath,
      fileRelativePaths,
      projectFullPath,
      sourceRelativePath,
    );
    if (mode === RequirementsBddMode.Lint || blocks.length === 0) return 0;
    return ExecutableRequirements.execute(
      repositoryFullPath,
      blocks,
      Option.getOrThrow(register),
    );
  }

  /**
   * @throws {CommandDiagnosticsFailure} 可执行规范执行失败。
   */
  public static async execute(
    repositoryFullPath: string,
    blocks: readonly GherkinBlock[],
    register: (steps: RequirementSteps) => void,
  ): Promise<number> {
    if (blocks.length === 0) return 0;
    await mkdir(join(repositoryFullPath, "_build/requirements/gherkin"), {
      recursive: true,
    });
    const slotFullPath: string = await mkdtemp(
      join(repositoryFullPath, "_build/requirements/gherkin/run-"),
    );
    try {
      const {
        formatterHelpers,
        supportCodeLibraryBuilder,
      }: typeof import("@cucumber/cucumber") =
        await import("@cucumber/cucumber");
      const {
        loadConfiguration,
        runCucumber,
      }: typeof import("@cucumber/cucumber/api") =
        await import("@cucumber/cucumber/api");
      const paths: string[] = [];
      for (const [index, block] of blocks.entries()) {
        const featureFullPath: string = join(
          slotFullPath,
          `${String(index)}.feature`,
        );
        await writeFile(featureFullPath, block.source, "utf8");
        paths.push(featureFullPath);
      }
      const { runConfiguration }: IResolvedConfiguration =
        await loadConfiguration(
          {
            file: false,
            provided: {
              paths,
              strict: true,
              retry: 0,
              parallel: 0,
              format: ["message"],
              publish: false,
            },
          },
          { cwd: repositoryFullPath },
        );
      supportCodeLibraryBuilder.reset(repositoryFullPath, IdGenerator.uuid());
      register(supportCodeLibraryBuilder.methods);
      const support: ReturnType<typeof supportCodeLibraryBuilder.finalize> =
        supportCodeLibraryBuilder.finalize();
      const broadcaster: EventEmitter = new EventEmitter();
      const collector: InstanceType<
        typeof formatterHelpers.EventDataCollector
      > = new formatterHelpers.EventDataCollector(broadcaster);
      const output: Writable = new Writable({
        write(
          _chunk: Buffer,
          _encoding: BufferEncoding,
          callback: () => void,
        ): void {
          callback();
        },
      });
      const result: IRunResult = await Git.withFixtureContext(
        (): Promise<IRunResult> =>
          runCucumber(
            { ...runConfiguration, support },
            { cwd: repositoryFullPath, stdout: output },
            (message: Envelope): void => {
              broadcaster.emit("envelope", message);
            },
          ),
      );
      const failures: string[] = await ExecutableRequirements.failures(
        repositoryFullPath,
        blocks,
        paths,
        collector,
      );
      if (!result.success || failures.length > 0)
        throw new CommandDiagnosticsFailure(
          "executable-requirements-diagnostics",
          failures,
        );
      process.stdout.write(`${String(blocks.length)} 个 RST BDD 块执行通过\n`);
      return 0;
    } finally {
      await rm(slotFullPath, { recursive: true, force: true });
    }
  }

  /**
   * @fallback Cucumber 结果没有补充消息时，只输出其位置、场景和状态。
   */
  private static async failures(
    repositoryFullPath: string,
    blocks: readonly GherkinBlock[],
    paths: readonly string[],
    collector: InstanceType<typeof formatterHelpers.EventDataCollector>,
  ): Promise<string[]> {
    const { formatterHelpers }: typeof import("@cucumber/cucumber") =
      await import("@cucumber/cucumber");
    const failures: string[] = [];
    for (const attempt of collector.getTestCaseAttempts()) {
      const blockIndex: number = paths.findIndex(
        (path: string): boolean =>
          resolve(repositoryFullPath, attempt.pickle.uri) === path,
      );
      const block: GherkinBlock = ExecutableRequirements.blockSchema.parse(
        blocks[blockIndex],
      );
      const steps: ReadonlyMap<string, Step> = new Map(
        EffectRecord.toEntries(
          formatterHelpers.GherkinDocumentParser.getGherkinStepMap(
            attempt.gherkinDocument,
          ),
        ),
      );
      const scenarios: ReadonlyMap<string, Location> = new Map(
        EffectRecord.toEntries(
          formatterHelpers.GherkinDocumentParser.getGherkinScenarioLocationMap(
            attempt.gherkinDocument,
          ),
        ),
      );
      for (const [id, result] of EffectRecord.toEntries(attempt.stepResults)) {
        if (result.status === TestStepResultStatus.PASSED) continue;
        const testStep: TestStep = Option.getOrThrow(
          Option.fromNullishOr(
            attempt.testCase.testSteps.find(
              (entry: TestStep): boolean => entry.id === id,
            ),
          ),
        );
        const pickleStep: Option.Option<PickleStep> = Option.fromNullishOr(
          attempt.pickle.steps.find(
            (entry: PickleStep): boolean => entry.id === testStep.pickleStepId,
          ),
        );
        const location: SourcePosition =
          ExecutableRequirements.positionSchema.parse(
            Option.match(pickleStep, {
              onNone: (): Location =>
                Option.getOrThrow(
                  Option.fromNullishOr(
                    scenarios.get(
                      z.string().parse(attempt.pickle.astNodeIds.at(0)),
                    ),
                  ),
                ),
              onSome: (step: PickleStep): Location =>
                Option.getOrThrow(
                  Option.fromNullishOr(
                    steps.get(z.string().parse(step.astNodeIds.at(0))),
                  ),
                ).location,
            }),
          );
        failures.push(
          `${ExecutableRequirements.location(block, location)} ${attempt.pickle.name} / ${Option.match(pickleStep, { onNone: (): string => "hook", onSome: (step: PickleStep): string => step.text })}: ${result.status} ${result.message ?? ""}`,
        );
      }
    }
    return failures;
  }

  private static location(
    block: GherkinBlock,
    location: SourcePosition,
  ): string {
    const original: SourcePosition =
      ExecutableRequirements.positionSchema.parse(
        block.lines[location.line - 1],
      );
    return `${block.fileRelativePath}:${String(original.line)}:${String(original.column + location.column - 1)} [${block.needId}]`;
  }
}
