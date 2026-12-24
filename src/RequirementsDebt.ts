import { Failure } from "./Failure.ts";
import { globSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Option } from "effect";
import { Git } from "./Git.ts";
import { WorkspaceTree } from "./WorkspaceTree.ts";
import { ArchitectureFiles } from "./ArchitectureFiles.ts";
import type { RequirementsConfiguration } from "./RequirementsConfig.ts";
import { RequirementsConfig } from "./RequirementsConfig.ts";
import { RequirementsDoctor } from "./RequirementsDoctor.ts";
import { RequirementsGaps } from "./RequirementsGaps.ts";
import { RequirementsFingerprint } from "./RequirementsFingerprint.ts";
import type { RequirementsGap } from "./RequirementsGaps.ts";
import {
  RequirementsGraphReader,
  type RequirementsGraph,
} from "./RequirementsGraph.ts";
import { RequirementsReview } from "./RequirementsReviewProtocol.ts";
import type { ReviewDebtSubject } from "./RequirementsReviewProtocol.ts";
import { RequirementsReviewSelection } from "./RequirementsReviewBrief.ts";
import type { RequirementsOwnership } from "./RequirementsSources.ts";
import { RequirementsSources } from "./RequirementsSources.ts";
import { RequirementsBuilder } from "./RequirementsBuilder.ts";
import type { RequirementsGraphBuild } from "./RequirementsBuilder.ts";
import { RequirementsVerdict } from "./RequirementsVerdict.ts";
import type { VerdictLowScore, VerdictResult } from "./RequirementsVerdict.ts";
import {
  ExecutableRequirements,
  type ExecutableSuite,
} from "./ExecutableRequirements.ts";
import { RequirementsBddProcess } from "./RequirementsBddProcess.ts";
import {
  BddDesign,
  RequirementsBddCoverage,
} from "./RequirementsBddCoverage.ts";

export enum DebtAction {
  Check = "check",
  Strict = "strict",
  Status = "status",
}

enum MigrationInput {
  Legacy = "legacy",
  Pending = "pending",
}

enum VerdictIssue {
  Missing = "missing",
  Failing = "failing",
  Outdated = "outdated",
}

interface DebtSubject {
  readonly fingerprint: string;
  readonly criteria: string;
  readonly issues: readonly string[];
}

interface DebtReport {
  readonly gaps: ReadonlyMap<string, readonly RequirementsGap[]>;
  readonly subjects: ReadonlyMap<string, DebtSubject>;
  readonly lowScores: VerdictResult["lowScores"];
  readonly auditFindings: readonly string[];
  readonly warnings: readonly string[];
  readonly legacy: ReadonlyMap<string, string>;
  readonly pending: ReadonlyMap<string, string>;
  readonly bdd: readonly BddDesign[];
}

interface DebtComparison {
  readonly remaining: readonly string[];
  readonly resolved: readonly DebtResolution[];
  readonly failures: readonly string[];
}

interface DebtResolution {
  readonly id: string;
  readonly obligations: readonly string[];
}

export class RequirementsDebt {
  private constructor() {}

  /**
   * @throws {Failure<"requirements-debt", { file: string; }>} 保留已删除或不再受审条目的证明。
   * @throws {Failure<"requirements-debt", {}>} 检查期间 HEAD 已变化。
   * @throws {Failure<string, object>} 欠账检查失败。
   */
  public static async run(
    repositoryFullPath: string,
    projectFullPath: string,
    sourceRelativePath: string,
    ownership: RequirementsOwnership,
    action: DebtAction,
    reference: Option.Option<string>,
    slotFullPath: string,
    inputRevision: Option.Option<string>,
    base: Option.Option<string>,
  ): Promise<number> {
    const requirementsFullPath: string = join(
      projectFullPath,
      RequirementsConfig.projectRelativePath,
    );
    const build: RequirementsGraphBuild = await RequirementsBuilder.graph(
      repositoryFullPath,
      projectFullPath,
      sourceRelativePath,
      slotFullPath,
    );
    if (build.code !== 0) return build.code;
    const graph: RequirementsGraph = RequirementsGraphReader.load(
      build.needsJsonFullPath,
    );
    const configuration: RequirementsConfiguration =
      RequirementsConfig.load(requirementsFullPath);
    RequirementsDoctor.validate(configuration);
    RequirementsGaps.validate(configuration, graph);
    const suite: ExecutableSuite = configuration.workflow.bdd
      ? ExecutableRequirements.parse(
          readFileSync(build.gherkinJsonFullPath, "utf8"),
        )
      : { blocks: [], scenarios: new Map() };
    if (
      configuration.workflow.audit !== "off" &&
      action !== DebtAction.Status &&
      Option.isNone(inputRevision)
    )
      RequirementsReview.prune(
        repositoryFullPath,
        requirementsFullPath,
        RequirementsReviewSelection.ids(graph),
      );
    if (configuration.workflow.audit === "required") {
      const leftover: Option.Option<string> = Option.fromUndefinedOr(
        RequirementsReview.leftoverProofs(
          requirementsFullPath,
          RequirementsReviewSelection.ids(graph),
        )[0],
      );
      if (Option.isSome(leftover))
        throw new Failure(
          "requirements-debt",
          "保留已删除或不再受审条目的证明：" + leftover.value,
          {
            file: leftover.value,
          },
        );
    }
    const report: DebtReport = RequirementsDebt.report(
      requirementsFullPath,
      graph,
      configuration,
      ownership,
      repositoryFullPath,
      inputRevision,
      configuration.workflow.bdd
        ? BddDesign.fromGraph(graph, suite.scenarios)
        : [],
      sourceRelativePath,
    );
    const baseline: Option.Option<DebtReport> =
      action !== DebtAction.Strict && Option.isSome(reference)
        ? Option.some(
            Option.isSome(inputRevision) &&
              inputRevision.value ===
                Git.run(repositoryFullPath, [
                  "rev-parse",
                  reference.value + "^{tree}",
                ])
              ? report
              : await RequirementsDebt.original(
                  repositoryFullPath,
                  reference.value,
                  slotFullPath,
                  inputRevision,
                  configuration.workflow,
                ),
          )
        : Option.none();
    const comparison: DebtComparison = RequirementsDebt.compare(
      report,
      baseline,
    );
    const failures: string[] = [...comparison.failures];
    if (action !== DebtAction.Strict && Option.isSome(base)) {
      const target: string = Git.run(repositoryFullPath, [
        "rev-parse",
        "--verify",
        base.value + "^{commit}",
      ]);
      const targetReport: DebtReport = await Option.getOrElse(
        Option.filter(baseline, (): boolean =>
          Option.contains(reference, target),
        ),
        /**
         * @throws {Failure<"requirements-debt", { revision: string; }>} 欠账来源图构建失败。
         * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
         * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
         * @throws {Failure<string, object>} 欠账基线构图失败。
         */
        (): Promise<DebtReport> =>
          RequirementsDebt.original(
            repositoryFullPath,
            target,
            join(slotFullPath, "base"),
            inputRevision,
            configuration.workflow,
          ),
      );
      failures.push(
        ...RequirementsDebt.compare(
          report,
          Option.some(targetReport),
        ).failures.map(
          (failure: string): string => base.value + ": " + failure,
        ),
      );
    }
    const currentHead: Option.Option<string> = Git.head(repositoryFullPath);
    if (Option.getOrNull(reference) !== Option.getOrNull(currentHead))
      throw new Failure("requirements-debt", "检查期间 HEAD 已变化", {});
    if (action === DebtAction.Status) {
      process.stdout.write(
        JSON.stringify(
          {
            baseline: Option.getOrNull(reference),
            existing: comparison.remaining.map(
              /**
               * @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
               */
              (id: string): object => ({
                id,
                title: graph.need(id).title,
                issues: Option.getOrThrow(
                  Option.fromNullishOr(report.subjects.get(id)),
                ).issues,
              }),
            ),
            resolved: comparison.resolved,
            added: failures,
            legacy: [...report.legacy.keys()],
            pending: [...report.pending.keys()],
            audit: {
              mode: configuration.workflow.audit,
              findings: report.auditFindings,
            },
            bdd: configuration.workflow.bdd
              ? {
                  coverage: RequirementsBddCoverage.summary(report.bdd),
                  uncovered: report.bdd.filter(
                    (design: BddDesign): boolean =>
                      design.scenarios === 0 && !design.exempt,
                  ),
                }
              : null,
          },
          null,
          2,
        ) + "\n",
      );
      return failures.length === 0 ? 0 : 1;
    }
    if (report.auditFindings.length > 0)
      process.stderr.write(
        "WARN 审计提示 " +
          report.auditFindings.length +
          " 项，详见 requirements debt status 的 audit.findings\n",
      );
    if (action === DebtAction.Strict)
      for (const warning of report.warnings)
        process.stderr.write(warning + "\n");
    if (failures.length > 0) {
      process.stderr.write(failures.join("\n") + "\n");
      return 1;
    }
    process.stderr.write(
      "历史欠账：" +
        String(comparison.remaining.length) +
        " 个条目，旧规范 " +
        String(report.legacy.size) +
        " 份；使用 pnpm requirements debt status 定位还债，verify --strict 查看全量缺口\n",
    );
    if (!configuration.workflow.bdd) return 0;
    process.stdout.write(
      "BDD 覆盖：" + RequirementsBddCoverage.summary(report.bdd) + "\n",
    );
    return RequirementsBddProcess.run(repositoryFullPath, suite.blocks);
  }

  private static resolved(
    report: DebtReport,
    baseline: Option.Option<DebtReport>,
  ): readonly DebtResolution[] {
    const resolved: DebtResolution[] = [];
    if (Option.isSome(baseline))
      for (const [id, accepted] of baseline.value.subjects) {
        const current: Option.Option<DebtSubject> = Option.fromNullishOr(
          report.subjects.get(id),
        );
        const obligations: readonly string[] = Option.match(current, {
          onNone: (): readonly string[] => [],
          onSome: (subject: DebtSubject): readonly string[] =>
            RequirementsDebt.obligations(subject.issues),
        });
        const removed: readonly string[] = RequirementsDebt.obligations(
          accepted.issues,
        ).filter((issue: string): boolean => !obligations.includes(issue));
        if (removed.length > 0) resolved.push({ id, obligations: removed });
      }
    return resolved;
  }

  private static compareInputs(
    report: DebtReport,
    baseline: Option.Option<DebtReport>,
    appendFailures: (value: string) => void,
  ): void {
    for (const kind of [MigrationInput.Legacy, MigrationInput.Pending])
      for (const [key, hash] of kind === MigrationInput.Legacy
        ? report.legacy
        : report.pending) {
        const previous: Option.Option<string> = Option.flatMap(
          baseline,
          (entry: DebtReport): Option.Option<string> =>
            Option.fromUndefinedOr(
              (kind === MigrationInput.Legacy
                ? entry.legacy
                : entry.pending
              ).get(key),
            ),
        );
        if (Option.getOrNull(previous) !== hash)
          appendFailures(kind + ": 新增或修改未迁移输入，须完成迁移 " + key);
      }
  }

  /**
   * @fallback 当前报告只收录存在缺口的条目，未收录条目的当前缺口集为空。
   * @fallback 历史报告只收录存在缺口的条目，未收录条目的历史缺口集为空。
   */
  private static compare(
    report: DebtReport,
    baseline: Option.Option<DebtReport>,
  ): DebtComparison {
    const failures: string[] = [
      ...RequirementsBddCoverage.regressions(
        report.bdd,
        Option.match(baseline, {
          onNone: (): readonly BddDesign[] => [],
          onSome: (prior: DebtReport): readonly BddDesign[] => prior.bdd,
        }),
      ),
    ];
    const remaining: string[] = [];
    for (const [id, current] of report.subjects) {
      const accepted: Option.Option<DebtSubject> = Option.flatMap(
        baseline,
        (previous: DebtReport): Option.Option<DebtSubject> =>
          Option.fromNullishOr(previous.subjects.get(id)),
      );
      const obligations: readonly string[] = RequirementsDebt.obligations(
        current.issues,
      );
      const correction: Option.Option<string> = RequirementsDebt.correction(
        id,
        report.lowScores,
        baseline,
        current.issues,
        accepted,
      );
      if (Option.isSome(correction)) {
        failures.push(correction.value);
        continue;
      }
      if (Option.isNone(accepted)) {
        failures.push(id + ": 新增欠账：" + current.issues.join(", "));
        continue;
      }
      const prior: readonly string[] = RequirementsDebt.obligations(
        accepted.value.issues,
      );
      const previous: DebtReport = Option.getOrThrow(baseline);
      if (obligations.some((issue: string): boolean => !prior.includes(issue)))
        failures.push(id + ": 新增欠账：" + current.issues.join(", "));
      else if (
        current.criteria !== accepted.value.criteria ||
        current.fingerprint !== accepted.value.fingerprint
      )
        failures.push(
          id +
            ": 正文、投影、关联或标准变化，必须消除该条目的全部欠账：" +
            current.issues.join(", "),
        );
      else {
        remaining.push(id);
        RequirementsDebt.compareGaps(
          id,
          report.gaps.get(id) ?? [],
          previous.gaps.get(id) ?? [],
          failures.push.bind(failures),
        );
      }
    }
    const resolved: readonly DebtResolution[] = RequirementsDebt.resolved(
      report,
      baseline,
    );
    RequirementsDebt.compareInputs(
      report,
      baseline,
      failures.push.bind(failures),
    );
    return { remaining, resolved, failures };
  }

  private static compareGaps(
    id: string,
    gaps: readonly RequirementsGap[],
    previousGaps: readonly RequirementsGap[],
    appendFailure: (failure: string) => void,
  ): void {
    for (const gap of gaps) {
      const before: Option.Option<RequirementsGap> = Option.fromNullishOr(
        previousGaps.find(
          (entry: RequirementsGap): boolean =>
            entry.category === gap.category && entry.link === gap.link,
        ),
      );
      if (Option.isSome(before) && gap.have < before.value.have)
        appendFailure(id + ": 结构欠账增加：" + gap.category + ":" + gap.link);
    }
  }

  private static obligations(issues: readonly string[]): readonly string[] {
    const review: ReadonlySet<string> = new Set([
      "gap:review:review",
      "receipt",
      "verdict:missing",
      "verdict:failing",
      "verdict:outdated",
    ]);
    return [
      ...new Set(
        issues.map((issue: string): string =>
          review.has(issue) ? "review" : issue,
        ),
      ),
    ];
  }

  private static correction(
    id: string,
    scores: VerdictResult["lowScores"],
    baseline: Option.Option<DebtReport>,
    issues: readonly string[],
    accepted: Option.Option<DebtSubject>,
  ): Option.Option<string> {
    const previous: readonly VerdictLowScore[] = Option.getOrElse(
      Option.flatMap(
        baseline,
        (prior: DebtReport): Option.Option<readonly VerdictLowScore[]> =>
          Option.fromUndefinedOr(prior.lowScores.get(id)),
      ),
      (): readonly VerdictLowScore[] => [],
    );
    const current: readonly VerdictLowScore[] = Option.getOrElse(
      Option.fromUndefinedOr(scores.get(id)),
      (): readonly VerdictLowScore[] => [],
    );
    for (const { axis, score } of current) {
      const prior: Option.Option<VerdictLowScore> = Option.fromUndefinedOr(
        previous.find((entry: VerdictLowScore): boolean => entry.axis === axis),
      );
      if (Option.isNone(prior) || score < prior.value.score)
        return Option.some(
          id + ": 新增或加重检视偏差：" + axis + " " + String(score),
        );
    }
    if (
      previous.length > 0 &&
      ["verdict:missing", "verdict:outdated", "receipt"].some(
        (issue: string): boolean =>
          issues.includes(issue) &&
          !Option.exists(accepted, (subject: DebtSubject): boolean =>
            subject.issues.includes(issue),
          ),
      )
    )
      return Option.some(id + ": 已登记必需项偏差，须提交纠偏后的合格检视意见");
    return Option.none();
  }

  /**
   * @throws {Failure<"requirements-debt", { revision: string; }>} 欠账来源图构建失败。
   * @throws {Failure<"workspace-tree", { relativePath: string; }>} index 存在未解决的冲突。
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   * @throws {Failure<string, object>} 架构模型解析或构图失败。
   */
  private static async original(
    repositoryFullPath: string,
    revision: string,
    slotFullPath: string,
    inputRevision: Option.Option<string>,
    active: RequirementsConfiguration["workflow"],
  ): Promise<DebtReport> {
    const projectFullPath: string = join(slotFullPath, "origin");
    await WorkspaceTree.materialize(
      repositoryFullPath,
      projectFullPath,
      revision,
      [RequirementsConfig.projectRelativePath],
    );
    const sourceRelativePath: string = relative(
      repositoryFullPath,
      join(slotFullPath, "origin-sources.json"),
    ).replaceAll("\\", "/");
    const sources: RequirementsSources = await RequirementsSources.load(
      repositoryFullPath,
      Option.some(revision),
    );
    await sources.generate(
      sourceRelativePath,
      Git.renames(repositoryFullPath, revision, inputRevision),
    );
    const ownership: RequirementsOwnership = sources.ownership();
    const requirementsFullPath: string = join(
      projectFullPath,
      RequirementsConfig.projectRelativePath,
    );
    const build: RequirementsGraphBuild = await RequirementsBuilder.graph(
      repositoryFullPath,
      projectFullPath,
      sourceRelativePath,
      join(slotFullPath, "origin-graph"),
      false,
      active.bdd,
    );
    if (build.code !== 0)
      throw new Failure(
        "requirements-debt",
        "欠账来源图构建失败：" + revision,
        { revision },
      );
    const graph: RequirementsGraph = RequirementsGraphReader.load(
      build.needsJsonFullPath,
    );
    const configuration = RequirementsConfig.load(
      requirementsFullPath,
      active.audit === "required",
    );
    const bdd =
      active.bdd && configuration.workflow.bdd
        ? BddDesign.fromGraph(
            graph,
            ExecutableRequirements.parse(
              readFileSync(build.gherkinJsonFullPath, "utf8"),
            ).scenarios,
          )
        : [];
    return RequirementsDebt.report(
      requirementsFullPath,
      graph,
      configuration,
      ownership,
      repositoryFullPath,
      Option.some(revision),
      bdd,
      sourceRelativePath,
    );
  }

  /**
   * @fallback 缺口索引只收录存在缺口的条目，其他条目只评估检视状态。
   */
  private static reportSubjects(
    reviewed: readonly ReviewDebtSubject[],
    gaps: DebtReport["gaps"],
    verdicts: VerdictResult,
    projectionFingerprints: ReadonlyMap<string, string>,
  ): ReadonlyMap<string, DebtSubject> {
    const subjects: Map<string, DebtSubject> = new Map();
    const missing: ReadonlySet<string> = new Set(verdicts.missing);
    const failing: ReadonlySet<string> = new Set(verdicts.failing);
    const outdated: ReadonlySet<string> = new Set(verdicts.outdated);
    for (const subject of reviewed) {
      const issues: string[] = (gaps.get(subject.id) ?? []).map(
        (gap: RequirementsGap): string =>
          "gap:" + gap.category + ":" + gap.link,
      );
      if (missing.has(subject.id))
        issues.push("verdict:" + VerdictIssue.Missing);
      if (failing.has(subject.id))
        issues.push("verdict:" + VerdictIssue.Failing);
      if (outdated.has(subject.id))
        issues.push("verdict:" + VerdictIssue.Outdated);
      if (!subject.valid) issues.push("receipt");
      if (issues.length > 0)
        subjects.set(subject.id, {
          fingerprint: RequirementsFingerprint.coverage([
            subject.fingerprint,
            Option.getOrNull(
              Option.fromUndefinedOr(projectionFingerprints.get(subject.id)),
            ),
          ]),
          criteria: subject.criteria,
          issues: issues.sort(),
        });
    }
    return subjects;
  }

  /**
   * @throws {Failure<"requirements-debt", {}>} 正式意见无法解析或校验。
   * @throws {Failure<"requirements-debt", { id: string; }>} 结构缺口尚未具备可绑定的检视指纹。
   * @throws {Failure<"requirements-debt", { key: string; }>} 旧规范归属重叠。
   * @throws {Failure<"requirements-graph", {}>} 需求图不存在条目。
   */
  private static report(
    requirementsFullPath: string,
    graph: RequirementsGraph,
    configuration: RequirementsConfiguration,
    ownership: RequirementsOwnership,
    repositoryFullPath: string,
    inputRevision: Option.Option<string>,
    bdd: readonly BddDesign[],
    sourceRelativePath: string,
  ): DebtReport {
    const { audit } = configuration.workflow;
    const reviewed: readonly ReviewDebtSubject[] = RequirementsReview.subjects(
      requirementsFullPath,
      graph,
      configuration,
    );
    const verdicts: VerdictResult = RequirementsVerdict.check(
      configuration,
      graph,
      requirementsFullPath,
    );
    if (
      audit === "required" &&
      (verdicts.malformed !== 0 || verdicts.unverifiable.length !== 0)
    )
      throw new Failure(
        "requirements-debt",
        "正式意见无法解析或校验，不得纳入欠账基线",
        {},
      );
    const reviewedIds: ReadonlySet<string> = new Set(
      RequirementsReviewSelection.ids(graph),
    );
    const verdictIds: Set<string> = new Set(reviewedIds);
    if (audit === "required")
      for (const id of verdicts.missing) verdictIds.delete(id);
    const gaps: DebtReport["gaps"] = Map.groupBy(
      RequirementsGaps.gaps(configuration, graph, verdictIds),
      (gap: RequirementsGap): string => gap.id,
    );
    for (const id of gaps.keys())
      if (!reviewedIds.has(id))
        throw new Failure(
          "requirements-debt",
          "结构缺口尚未具备可绑定的检视指纹：" + id,
          { id },
        );
    const subjects = new Map<string, DebtSubject>();
    const auditFindings: string[] = [];
    if (audit !== "off") {
      const reviewIssues = RequirementsDebt.reportSubjects(
        reviewed,
        gaps,
        verdicts,
        RequirementsSources.projectionFingerprints(
          join(repositoryFullPath, sourceRelativePath),
        ),
      );
      if (audit === "required")
        for (const [id, entry] of reviewIssues) subjects.set(id, entry);
      else {
        for (const [id, entry] of reviewIssues) {
          const findings = entry.issues.filter(
            (issue) => !issue.startsWith("gap:"),
          );
          if (findings.length)
            auditFindings.push(id + ": " + findings.join(", "));
        }
        if (verdicts.malformed)
          auditFindings.push(`格式错误的检视意见：${verdicts.malformed}`);
        auditFindings.push(
          ...verdicts.unverifiable.map((id) => id + ": 评分无法校验"),
        );
        auditFindings.push(
          ...RequirementsReview.leftoverProofs(requirementsFullPath, [
            ...reviewedIds,
          ]),
        );
      }
    }
    if (audit !== "required")
      for (const [id, entries] of gaps) {
        subjects.set(id, {
          fingerprint: RequirementsFingerprint.need(graph.need(id)),
          criteria: "",
          issues: entries
            .map((gap) => "gap:" + gap.category + ":" + gap.link)
            .sort(),
        });
      }
    const legacy: Map<string, string> = new Map();
    const legacyFiles: readonly string[] = Option.match(inputRevision, {
      onNone: (): readonly string[] =>
        globSync([...ownership.pending], { cwd: repositoryFullPath }),
      onSome: (tree: string): readonly string[] =>
        Git.run(repositoryFullPath, ["ls-tree", "-r", "--name-only", tree])
          .split("\n")
          .filter((file: string): boolean =>
            ownership.pending.some((pattern: string): boolean =>
              ArchitectureFiles.matches(file, pattern),
            ),
          ),
    });
    for (const file of legacyFiles) {
      const key: string = file
        .replaceAll("\\", "/")
        .split("/")
        .slice(-2)
        .join("/");
      if (legacy.has(key))
        throw new Failure("requirements-debt", "旧规范归属重叠：" + key, {
          key,
        });
      legacy.set(
        key,
        RequirementsDebt.inputDigest(repositoryFullPath, file, inputRevision),
      );
    }
    const pending: Map<string, string> = new Map();
    for (const file of ownership.pendingFiles)
      pending.set(
        file,
        RequirementsDebt.inputDigest(repositoryFullPath, file, inputRevision),
      );
    return {
      gaps,
      subjects,
      lowScores: audit === "required" ? verdicts.lowScores : new Map(),
      auditFindings,
      warnings: verdicts.warnings,
      legacy,
      pending,
      bdd,
    };
  }

  private static inputDigest(
    repositoryFullPath: string,
    relativePath: string,
    revision: Option.Option<string>,
  ): string {
    return Option.match(revision, {
      onNone: (): string =>
        Git.run(repositoryFullPath, [
          "hash-object",
          "--path",
          relativePath,
          relativePath,
        ]),
      onSome: (tree: string): string =>
        Git.run(repositoryFullPath, ["rev-parse", tree + ":" + relativePath]),
    });
  }
}
