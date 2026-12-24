import { CommandDiagnosticsFailure } from "./CommandDiagnosticsFailure.ts";
import { Failure } from "./Failure.ts";
import { RequirementsFingerprint } from "./RequirementsFingerprint.ts";
import { existsSync, globSync, readFileSync, unlinkSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, basename } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { createInterface } from "node:readline";
import { Ajv } from "ajv";
import type { ValidateFunction } from "ajv";
import { Option, Record as EffectRecord } from "effect";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import type { JsonObject, JsonPrimitive } from "type-fest";
import { Git } from "./Git.ts";
import type { RequirementsConfiguration } from "./RequirementsConfig.ts";
import { RequirementsConfig } from "./RequirementsConfig.ts";
import { RequirementsGraph } from "./RequirementsGraph.ts";
import {
  RequirementsReviewBrief,
  RequirementsReviewSelection,
  RequirementsReviewContext,
} from "./RequirementsReviewBrief.ts";
import type {
  NativeBrief,
  NativeContext,
  NativeNeed,
  RelatedNeed,
  StoredVerdict,
  StoredVerdictAxis,
} from "./RequirementsReviewBrief.ts";
import { RequirementsVerdict } from "./RequirementsVerdict.ts";
import type { VerdictResult } from "./RequirementsVerdict.ts";
import { RequirementsReviewStore } from "./RequirementsReviewStore.ts";
import type {
  ReviewPublication,
  ReviewSnapshot,
  ReviewSubject,
  ReviewTicket,
} from "./RequirementsReviewStore.ts";

interface ReviewSubmission {
  readonly id: string;
  readonly token: string;
  readonly verdict: JsonObject;
}

interface ReviewDocument extends Omit<NativeNeed, "status"> {
  readonly status: JsonPrimitive;
}

interface ReviewSizeSubject {
  readonly id: string;
  readonly title: string;
  readonly characters: number;
}

interface ReviewSize {
  readonly id: string;
  readonly title: string;
  readonly documents: number;
  readonly own_characters: number;
  readonly projection_characters: number;
  readonly body_characters: number;
  readonly body_tokens: number;
  readonly subjects: readonly ReviewSizeSubject[];
}

interface ReviewChange {
  readonly id: string;
  readonly relation: string;
  readonly change: string;
}

interface ReviewState {
  readonly valid: boolean;
  readonly reason: string;
  readonly changes: readonly ReviewChange[];
}

interface ReviewInput {
  readonly context: NativeContext;
  readonly brief: NativeBrief;
  readonly coverage: string;
  readonly subjects: readonly ReviewSubject[];
}

export interface ReviewRelocation {
  readonly baseline: RequirementsGraph;
  readonly configuration: RequirementsConfiguration;
  readonly requirementsFullPath: string;
  readonly before: ReadonlyMap<string, string>;
  readonly after: ReadonlyMap<string, string>;
}

export interface ReviewDebtSubject {
  readonly id: string;
  readonly fingerprint: string;
  readonly criteria: string;
  readonly valid: boolean;
}

export class RequirementsReview {
  private constructor() {}

  /**
   * @throws {Failure<"requirements-review-protocol", {}>} 检视命令参数不符合合同。
   * @throws {Failure<string, object>} 检视命令失败。
   * @throws {CommandDiagnosticsFailure} 检视诊断失败。
   */
  public static async run(
    repositoryFullPath: string,
    projectFullPath: string,
    loadGraph: () => Promise<Option.Option<RequirementsGraph>>,
    configuration: RequirementsConfiguration,
    args: readonly string[],
    before: ReviewSnapshot,
    loadRelocation: () => Promise<ReviewRelocation>,
    readInput: () => string,
  ): Promise<number> {
    const parsed: ReturnType<typeof parseArgs> = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        id: { type: "string", multiple: true },
        all: { type: "boolean" },
        pending: { type: "boolean" },
        stdin: { type: "boolean" },
        rewrite: { type: "boolean" },
        relocate: { type: "boolean" },
      },
    });
    const action: string = z
      .enum(["audit", "record", "status", "size", "publish", "reconcile"])
      .parse(parsed.positionals[0]);
    if (parsed.positionals.length !== 1)
      throw new Failure(
        "requirements-review-protocol",
        "review 不接受额外位置参数",
        {},
      );
    if (action === "audit" || action === "status" || action === "size") {
      const selectors: number =
        Number(Option.isSome(Option.fromUndefinedOr(parsed.values.id))) +
        Number(parsed.values.all === true) +
        Number(parsed.values.pending === true);
      if (selectors !== 1 || EffectRecord.keys(parsed.values).length !== 1)
        throw new Failure(
          "requirements-review-protocol",
          "audit/status 需要互斥的 --id、--all 或 --pending",
          {},
        );
    }
    if (action === "publish" && EffectRecord.keys(parsed.values).length !== 0)
      throw new Failure(
        "requirements-review-protocol",
        "publish 不接受参数",
        {},
      );
    const selectedIds: Option.Option<readonly string[]> = z
      .array(z.uuidv4())
      .min(1)
      .optional()
      .transform(Option.fromUndefinedOr)
      .parse(parsed.values.id);
    if (configuration.workflow.audit === "off") {
      if (action === "reconcile") return 0;
      if (action === "status" || action === "size") {
        process.stdout.write("[]\n");
        return 0;
      }
      throw new Failure("requirements-review-protocol", "审计已关闭", {});
    }
    const submissions: readonly ReviewSubmission[] =
      action === "record"
        ? RequirementsReview.readSubmissions(
            parsed.values,
            configuration,
            readInput,
          )
        : [];
    if (action === "record")
      RequirementsReview.validateTickets(repositoryFullPath, submissions);
    const loaded: Option.Option<RequirementsGraph> = await loadGraph();
    if (Option.isNone(loaded)) return 1;
    const graph: RequirementsGraph = loaded.value;
    const removed: readonly string[] = RequirementsReview.prune(
      repositoryFullPath,
      projectFullPath,
      RequirementsReviewSelection.ids(graph),
    );
    switch (action) {
      case "publish": {
        await RequirementsReview.publish(
          repositoryFullPath,
          join(repositoryFullPath, RequirementsConfig.projectRelativePath),
          graph,
          configuration,
          before,
        );
        return 0;
      }
      case "record": {
        await RequirementsReview.record(
          repositoryFullPath,
          graph,
          configuration,
          before,
          submissions,
        );
        return 0;
      }
      case "reconcile": {
        await RequirementsReview.reconcileCommand(
          repositoryFullPath,
          projectFullPath,
          graph,
          configuration,
          before,
          parsed.values,
          removed,
          loadRelocation,
        );
        return 0;
      }
    }
    const ids: readonly string[] = [
      ...new Set(
        Option.getOrElse(
          selectedIds,
          /**
           * @throws {Failure<"requirements-graph", {}>} 需求图不存在条目。
           */
          (): readonly string[] => RequirementsReviewSelection.ids(graph),
        ),
      ),
    ];
    const inputs: ReviewInput[] = ids.map(
      /**
       * @throws {Failure<"requirements-graph", {}>} 需求图不存在条目。
       */
      (id: string): ReviewInput =>
        RequirementsReview.input(
          graph,
          configuration,
          RequirementsReviewContext.read(graph, id),
        ),
    );
    const corrections: VerdictResult["corrections"] =
      action === "status" || parsed.values.pending === true
        ? RequirementsVerdict.check(configuration, graph, projectFullPath)
            .corrections
        : new Map<string, readonly string[]>();
    const selected: ReviewInput[] =
      parsed.values.pending === true
        ? inputs.filter(
            (input: ReviewInput): boolean =>
              corrections.has(input.context.anchor.id) ||
              !RequirementsReview.state(projectFullPath, input).valid,
          )
        : inputs;
    if (selected.length === 0) {
      process.stdout.write("没有待审条目\n");
      return 0;
    }
    if (action === "size") {
      await RequirementsReview.printSize(selected, before);
      return 0;
    }
    if (action === "status") {
      process.stdout.write(
        JSON.stringify(
          selected.map((input: ReviewInput): object => {
            const id: string = input.context.anchor.id;
            const state: ReviewState = RequirementsReview.state(
              projectFullPath,
              input,
            );
            const findings: Option.Option<readonly string[]> =
              Option.fromUndefinedOr(corrections.get(id));
            return Option.isSome(findings)
              ? {
                  id,
                  ...state,
                  valid: false,
                  reason: "必需项偏差待纠偏",
                  corrections: findings.value,
                }
              : { id, ...state };
          }),
          null,
          2,
        ) + "\n",
      );
      return 0;
    }
    await RequirementsReview.audit(
      repositoryFullPath,
      configuration,
      selected,
      before,
    );
    return 0;
  }

  private static async printSize(
    selected: readonly ReviewInput[],
    before: ReviewSnapshot,
  ): Promise<void> {
    const { countTokens }: typeof import("gpt-tokenizer/encoding/cl100k_base") =
      await import("gpt-tokenizer/encoding/cl100k_base");
    const rows: ReviewSize[] = selected.map(
      (input: ReviewInput): ReviewSize => {
        const documents: readonly NativeNeed[] = [
          input.context.anchor,
          ...input.context.related,
        ];
        return {
          id: input.context.anchor.id,
          title: input.context.anchor.title,
          documents: documents.length,
          own_characters: input.context.anchor.body.length,
          projection_characters: input.context.anchors.length,
          body_characters: documents.reduce(
            (total: number, need: NativeNeed): number =>
              total + need.body.length,
            input.context.anchors.length,
          ),
          body_tokens: countTokens(
            [
              ...documents.map((need: NativeNeed): string => need.body),
              input.context.anchors,
            ].join("\n"),
            { disallowedSpecial: new Set() },
          ),
          subjects: documents.map((need: NativeNeed): ReviewSizeSubject => ({
            id: need.id,
            title: need.title,
            characters: need.body.length,
          })),
        };
      },
    );
    rows.sort(
      (left: (typeof rows)[number], right: (typeof rows)[number]): number =>
        right.body_tokens !== left.body_tokens
          ? right.body_tokens - left.body_tokens
          : left.id.localeCompare(right.id, "en"),
    );
    process.stdout.write(
      JSON.stringify(
        {
          snapshot: before,
          token_encoding: "cl100k_base",
          anchors: rows.length,
          ranking: rows,
        },
        null,
        2,
      ) + "\n",
    );
  }

  /**
   * @throws {Failure<"requirements-review-protocol", {}>} 受审 HEAD、index 或合并上下文已变化。
   */
  private static async audit(
    repositoryFullPath: string,
    configuration: RequirementsConfiguration,
    selected: readonly ReviewInput[],
    before: ReviewSnapshot,
  ): Promise<void> {
    const { countTokens }: typeof import("gpt-tokenizer/encoding/cl100k_base") =
      await import("gpt-tokenizer/encoding/cl100k_base");
    RequirementsReview.requireSnapshot(repositoryFullPath, before);
    const documents: Map<string, ReviewDocument> = new Map();
    const projections: Map<string, string> = new Map();
    for (const input of selected)
      if (input.context.anchors.length > 0)
        projections.set(input.context.anchor.id, input.context.anchors);
    for (const input of selected)
      for (const need of [input.context.anchor, ...input.context.related])
        documents.set(need.id, {
          id: need.id,
          type: need.type,
          title: need.title,
          status: Option.getOrNull(need.status),
          tags: need.tags,
          body: need.body,
        });
    const verdictSchema: JsonObject = RequirementsReviewBrief.submissionSchema(
      configuration.quality,
    );
    const store: RequirementsReviewStore = new RequirementsReviewStore(
      repositoryFullPath,
    );
    try {
      const tickets: readonly ReviewTicket[] = store.issue(
        selected.map((input: ReviewInput): Omit<ReviewTicket, "token"> => ({
          id: input.context.anchor.id,
          snapshot: before,
          fingerprint: input.context.fingerprint,
          criteria: input.brief.criteria.fingerprint,
          coverage: input.coverage,
          subjects: input.subjects,
        })),
      );
      RequirementsReview.requireSnapshot(repositoryFullPath, before);
      process.stdout.write(
        JSON.stringify(
          {
            snapshot: before,
            documents: Object.fromEntries(documents),
            projections: Object.fromEntries(projections),
            body_tokens: countTokens(
              [
                ...[...documents.values()].map(
                  (need: ReviewDocument): string => need.body,
                ),
                ...projections.values(),
              ].join("\n"),
              { disallowedSpecial: new Set() },
            ),
            token_encoding: "cl100k_base",
            criteria: configuration.quality,
            verdict_schema: verdictSchema,
            reviews: selected.map(
              (input: ReviewInput, index: number): object => {
                const { id, token }: ReviewTicket = Option.getOrThrow(
                  Option.fromNullishOr(tickets[index]),
                );
                return {
                  context: {
                    anchor: input.context.anchor.id,
                    related: input.context.related.map(
                      (need: RelatedNeed): object => ({
                        id: need.id,
                        relation: need.relation,
                      }),
                    ),
                  },
                  ticket: { id, token },
                };
              },
            ),
          },
          null,
          2,
        ) + "\n",
      );
    } finally {
      store.close();
    }
  }

  /**
   * @throws {Failure<"requirements-review-protocol", {}>} record 需要 --stdin JSON 数组。
   * @throws {Failure<"review-submission-schema", { issues: object | null | undefined; }>} 检视提交不符合结构定义。
   */
  private static readSubmissions(
    values: ReturnType<typeof parseArgs>["values"],
    configuration: RequirementsConfiguration,
    readInput: () => string,
  ): readonly ReviewSubmission[] {
    if (values.stdin !== true || EffectRecord.keys(values).length !== 1)
      throw new Failure(
        "requirements-review-protocol",
        "record 需要 --stdin JSON 数组",
        {},
      );
    const submissions: readonly ReviewSubmission[] = z
      .array(
        z.strictObject({
          id: z.uuidv4(),
          token: z.hex().length(64),
          verdict: z.record(z.string(), z.json()),
        }),
      )
      .min(1)
      .parse(JSON.parse(readInput()));
    const validateSubmission: ValidateFunction = new Ajv({
      allErrors: true,
    }).compile(RequirementsReviewBrief.submissionSchema(configuration.quality));
    for (const submission of submissions)
      if (!validateSubmission(submission.verdict))
        throw new Failure(
          "review-submission-schema",
          "检视提交不符合结构定义",
          {
            issues: validateSubmission.errors,
          },
        );
    return submissions;
  }

  private static validateTickets(
    repositoryFullPath: string,
    submissions: readonly ReviewSubmission[],
  ): void {
    const store: RequirementsReviewStore = new RequirementsReviewStore(
      repositoryFullPath,
    );
    try {
      for (const submission of submissions)
        store.ticket(submission.id, submission.token);
    } finally {
      store.close();
    }
  }

  /**
   * @throws {Failure<"requirements-review-protocol", {}>} 受审 HEAD、index 或合并上下文已变化。
   * @throws {Failure<"requirements-review-store", {}>} 批量登记包含重复条目、令牌或领取凭据已变化。
   * @throws {Failure<"requirements-graph", {}>} 需求图不存在条目。
   */
  private static async record(
    repositoryFullPath: string,
    graph: RequirementsGraph,
    configuration: RequirementsConfiguration,
    before: ReviewSnapshot,
    submissions: readonly ReviewSubmission[],
  ): Promise<void> {
    const store: RequirementsReviewStore = new RequirementsReviewStore(
      repositoryFullPath,
    );
    try {
      const publications: ReviewPublication[] = submissions.map(
        /**
         * @throws {Failure<"requirements-review-protocol", { id: string; }>} 正文、覆盖或评分标准已变化。
         * @throws {Failure<"requirements-review-protocol", { key: string; }>} 评分轴缺失、超限或未满分缺少建议。
         * @throws {Failure<"review-verdict-schema", { issues: object | null | undefined; }>} 检视意见不符合结构定义。
         * @throws {Failure<"review-verdict-invalid", { issues: readonly object[]; }>} 检视意见无效。
         * @throws {Failure<"requirements-graph", {}>} 需求图不存在条目。
         */
        (submission: ReviewSubmission): ReviewPublication => {
          const ticket: ReviewTicket = store.ticket(
            submission.id,
            submission.token,
          );
          const input: ReviewInput = RequirementsReview.input(
            graph,
            configuration,
            RequirementsReviewContext.read(graph, submission.id),
          );
          if (!RequirementsReview.matches(ticket, input))
            throw new Failure(
              "requirements-review-protocol",
              submission.id + ": 正文、覆盖或评分标准已变化，请重新领取",
              { id: submission.id },
            );
          const ajv: Ajv = new Ajv({ allErrors: true });
          const verdict: JsonObject = {
            ...submission.verdict,
            schema: 2,
            need: ticket.id,
            criteria: input.brief.criteria.pack,
            criteria_fingerprint: ticket.criteria,
            reviewed_fingerprint: ticket.fingerprint,
          };
          ajv.addFormat("uuid", {
            type: "string",
            validate: (value: string): boolean =>
              z.uuidv4().safeParse(value).success,
          });
          const validator: ValidateFunction = ajv.compile(
            input.brief.verdict_schema,
          );
          if (!validator(verdict))
            throw new Failure(
              "review-verdict-schema",
              "检视意见不符合结构定义",
              {
                issues: validator.errors,
              },
            );
          const parsed: ReturnType<
            typeof RequirementsReviewBrief.VerdictSchema.safeParse
          > = RequirementsReviewBrief.VerdictSchema.safeParse(verdict);
          if (!parsed.success)
            throw new Failure("review-verdict-invalid", "检视意见无效", {
              issues: parsed.error.issues,
            });
          for (const criterion of input.brief.criteria.axes) {
            const axis: Option.Option<StoredVerdictAxis> = EffectRecord.get<
              string,
              StoredVerdictAxis
            >(parsed.data.axes, criterion.key);
            if (Option.isNone(axis))
              throw new Failure(
                "requirements-review-protocol",
                criterion.key + ": 缺少评分轴",
                {
                  key: criterion.key,
                },
              );
            if (axis.value.score > criterion.max_score)
              throw new Failure(
                "requirements-review-protocol",
                criterion.key + ": 评分超过上限",
                {
                  key: criterion.key,
                },
              );
            if (
              axis.value.score < criterion.max_score &&
              Option.isNone(axis.value.suggestion)
            )
              throw new Failure(
                "requirements-review-protocol",
                criterion.key + ": 未满分必须提供建议",
                { key: criterion.key },
              );
          }
          return {
            ticket,
            verdict: JSON.stringify(verdict, null, 2) + "\n",
            recordedAt: new Date().toISOString(),
          };
        },
      );
      RequirementsReview.requireSnapshot(repositoryFullPath, before);
      store.record(publications);
    } finally {
      store.close();
    }
    await RequirementsReview.publish(
      repositoryFullPath,
      join(repositoryFullPath, RequirementsConfig.projectRelativePath),
      graph,
      configuration,
      before,
    );
    process.stdout.write("检视意见已登记\n");
  }

  /**
   * @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  private static input(
    graph: RequirementsGraph,
    configuration: RequirementsConfiguration,
    context: NativeContext,
  ): ReviewInput {
    const brief: NativeBrief = RequirementsReviewBrief.brief(
      graph,
      context,
      configuration.quality,
    );
    const coverage: string = RequirementsFingerprint.coverage([
      context.anchor.id,
      context.related
        .map((need: RelatedNeed): readonly string[] => [
          need.id,
          need.type,
          need.relation,
        ])
        .sort((left: readonly string[], right: readonly string[]): number =>
          JSON.stringify(left).localeCompare(JSON.stringify(right), "en"),
        ),
      EffectRecord.toEntries(context.links).sort(
        (
          [left]: [string, readonly string[]],
          [right]: [string, readonly string[]],
        ): number => left.localeCompare(right, "en"),
      ),
    ]);
    const subjects: ReviewSubject[] = [
      { ...context.anchor, relation: "anchor" },
      ...context.related,
    ].map((need: RelatedNeed): ReviewSubject => ({
      id: need.id,
      type: need.type,
      relation: need.relation,
      hash: Option.getOrThrow(
        EffectRecord.get<string, string>(brief.fingerprints, need.id),
      ),
    }));
    return { context, brief, coverage, subjects };
  }

  public static snapshot(repositoryFullPath: string): ReviewSnapshot {
    const head: string = Git.run(repositoryFullPath, ["rev-parse", "HEAD"]);
    const tree: string = Git.indexTree(repositoryFullPath);
    // @non-environment-variable MERGE_HEAD 是 Git 原生合并状态文件名。
    const mergeFullPath: string = Git.privatePath(
      repositoryFullPath,
      "MERGE_HEAD",
    );
    return {
      head,
      index: tree,
      tree,
      parents: existsSync(mergeFullPath)
        ? [
            head,
            ...readFileSync(mergeFullPath, "utf8").split("\n").filter(Boolean),
          ]
        : [head],
    };
  }

  /**
   * @throws {Failure<"requirements-review-protocol", {}>} 受审 HEAD、index 或合并上下文已变化。
   */
  private static requireSnapshot(
    repositoryFullPath: string,
    expected: ReviewSnapshot,
  ): void {
    if (
      JSON.stringify(RequirementsReview.snapshot(repositoryFullPath)) !==
      JSON.stringify(expected)
    )
      throw new Failure(
        "requirements-review-protocol",
        "受审 HEAD、index 或合并上下文已变化",
        {},
      );
  }

  private static subjectChanges(
    input: ReviewInput,
    proof: ReviewPublication,
  ): readonly ReviewChange[] {
    const changes: ReviewChange[] = [];
    for (const current of input.subjects) {
      const prior: Option.Option<ReviewSubject> = Option.fromNullishOr(
        proof.ticket.subjects.find(
          (subject: ReviewSubject): boolean =>
            subject.id === current.id && subject.relation === current.relation,
        ),
      );
      if (
        Option.isNone(prior) ||
        prior.value.hash !== current.hash ||
        prior.value.type !== current.type
      )
        changes.push({
          id: current.id,
          relation: current.relation,
          change: Option.isNone(prior) ? "added" : "modified",
        });
    }
    for (const previous of proof.ticket.subjects)
      if (
        !input.subjects.some(
          (subject: ReviewSubject): boolean =>
            subject.id === previous.id &&
            subject.relation === previous.relation,
        )
      )
        changes.push({
          id: previous.id,
          relation: previous.relation,
          change: "removed",
        });
    return changes;
  }

  private static state(
    projectFullPath: string,
    input: ReviewInput,
  ): ReviewState {
    const proofFullPath: string = join(
      projectFullPath,
      ".pharaoh/receipts",
      input.context.anchor.id + ".json",
    );
    const verdictFullPath: string = join(
      projectFullPath,
      ".pharaoh/verdicts",
      input.context.anchor.id + ".json",
    );
    if (!existsSync(proofFullPath) || !existsSync(verdictFullPath))
      return {
        valid: false,
        reason: "首次审计：缺少领取证明或正式意见",
        changes: input.subjects.map((subject: ReviewSubject): ReviewChange => ({
          id: subject.id,
          relation: subject.relation,
          change: "added",
        })),
      };
    const proof: ReviewPublication =
      RequirementsReviewStore.publicationSchema.parse(
        JSON.parse(readFileSync(proofFullPath, "utf8")),
      );
    const verdict: string = readFileSync(verdictFullPath, "utf8");
    const valid: boolean =
      proof.ticket.id === input.context.anchor.id &&
      proof.ticket.fingerprint === input.context.fingerprint &&
      proof.ticket.criteria === input.brief.criteria.fingerprint &&
      proof.ticket.coverage === input.coverage &&
      isDeepStrictEqual(proof.ticket.subjects, input.subjects) &&
      proof.verdict === verdict;
    const changes: readonly ReviewChange[] = RequirementsReview.subjectChanges(
      input,
      proof,
    );
    const reasons: string[] = [];
    if (changes.length > 0) reasons.push("关系两侧正文变化");
    if (proof.ticket.fingerprint !== input.context.fingerprint)
      reasons.push("关联正文变化");
    if (proof.ticket.coverage !== input.coverage) reasons.push("主体覆盖变化");
    if (proof.ticket.criteria !== input.brief.criteria.fingerprint)
      reasons.push("评分标准变化");
    if (
      proof.ticket.id !== input.context.anchor.id ||
      proof.verdict !== verdict
    )
      reasons.push("领取证明与正式意见失配");
    return {
      valid,
      reason: valid ? "正文、覆盖、标准和领取证明匹配" : reasons.join("；"),
      changes,
    };
  }

  /**
   * @throws {Failure<"requirements-review-protocol", { relativePath: string; }>} 工作树意见与受检输入不同。
   */
  public static prune(
    repositoryFullPath: string,
    inspectedRequirementsFullPath: string,
    ids: readonly string[],
  ): readonly string[] {
    const destinationFullPath: string = join(
      repositoryFullPath,
      RequirementsConfig.projectRelativePath,
    );
    const relativePaths: ReadonlySet<string> = new Set([
      ...RequirementsReview.proofFiles(inspectedRequirementsFullPath),
      ...RequirementsReview.proofFiles(destinationFullPath),
    ]);
    const store: RequirementsReviewStore = new RequirementsReviewStore(
      repositoryFullPath,
    );
    try {
      const removed: string[] = [];
      for (const relativePath of relativePaths) {
        if (ids.includes(basename(relativePath, ".json"))) continue;
        const destination: string = join(destinationFullPath, relativePath);
        const inspected: string = join(
          inspectedRequirementsFullPath,
          relativePath,
        );
        if (
          existsSync(destination) &&
          existsSync(inspected) &&
          readFileSync(destination, "utf8") !== readFileSync(inspected, "utf8")
        )
          throw new Failure(
            "requirements-review-protocol",
            relativePath + ": 工作树意见与受检输入不同",
            { relativePath },
          );
        if (!existsSync(destination)) continue;
        unlinkSync(destination);
        removed.push(relativePath);
      }
      store.retain(ids);
      return removed;
    } finally {
      store.close();
    }
  }

  public static leftoverProofs(
    requirementsFullPath: string,
    ids: readonly string[],
  ): readonly string[] {
    return RequirementsReview.proofFiles(requirementsFullPath).filter(
      (relativePath: string): boolean =>
        !ids.includes(basename(relativePath, ".json")),
    );
  }

  private static proofFiles(requirementsFullPath: string): readonly string[] {
    if (!existsSync(join(requirementsFullPath, ".pharaoh"))) return [];
    return globSync(".pharaoh/{verdicts,receipts}/*.json", {
      cwd: requirementsFullPath,
    }).map((relativePath: string): string =>
      relativePath.replaceAll("\\", "/"),
    );
  }

  /**
   * @throws {CommandDiagnosticsFailure} 检视证明无效。
   * @throws {Failure<"requirements-graph", {}>} 需求图不存在条目。
   */
  public static verify(
    projectFullPath: string,
    graph: RequirementsGraph,
    configuration: RequirementsConfiguration,
  ): void {
    if (configuration.workflow.audit === "off") return;
    const ids: readonly string[] = RequirementsReviewSelection.ids(graph);
    const failures: string[] = [];
    for (const id of ids) {
      const state: ReviewState = RequirementsReview.state(
        projectFullPath,
        RequirementsReview.input(
          graph,
          configuration,
          RequirementsReviewContext.read(graph, id),
        ),
      );
      if (!state.valid) failures.push(id + ": " + state.reason);
    }
    for (const relativePath of RequirementsReview.leftoverProofs(
      projectFullPath,
      ids,
    ))
      failures.push(
        basename(relativePath, ".json") + ": 保留已删除或不再受审条目的证明",
      );
    if (failures.length > 0)
      throw new CommandDiagnosticsFailure(
        "requirements-review-protocol-diagnostics",
        failures,
      );
  }

  /**
   * @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  public static subjects(
    projectFullPath: string,
    graph: RequirementsGraph,
    configuration: RequirementsConfiguration,
  ): readonly ReviewDebtSubject[] {
    if (configuration.workflow.audit === "off") return [];
    const subjects: ReviewDebtSubject[] = [];
    const invalid = new Set<string>();
    for (const file of globSync(".pharaoh/receipts/*.json", {
      cwd: projectFullPath,
    })) {
      try {
        RequirementsReviewStore.publicationSchema.parse(
          JSON.parse(readFileSync(join(projectFullPath, file), "utf8")),
        );
      } catch (error) {
        if (
          configuration.workflow.audit !== "on" ||
          !(error instanceof SyntaxError || error instanceof z.ZodError)
        )
          throw error;
        invalid.add(basename(file, ".json"));
      }
    }
    const criteria: string = RequirementsFingerprint.criteria(
      configuration.quality,
    );
    for (const id of RequirementsReviewSelection.ids(graph)) {
      const present: boolean =
        existsSync(join(projectFullPath, ".pharaoh/receipts", id + ".json")) &&
        existsSync(join(projectFullPath, ".pharaoh/verdicts", id + ".json"));
      subjects.push({
        id,
        fingerprint: RequirementsFingerprint.need(graph.need(id)),
        criteria,
        valid:
          present &&
          !invalid.has(id) &&
          RequirementsReview.state(
            projectFullPath,
            RequirementsReview.input(
              graph,
              configuration,
              RequirementsReviewContext.read(graph, id),
            ),
          ).valid,
      });
    }
    return subjects;
  }

  /**
   * @throws {Failure<"requirements-review-protocol", {}>} 缺少本次 rebase 输入。
   * @throws {Failure<"review-rewrite-mismatch", { source: string; head: string; mapping: string[]; }>} 重写映射与本次 rebase 输入及 HEAD 不匹配。
   */
  private static async requireRewriteSource(
    store: RequirementsReviewStore,
    before: ReviewSnapshot,
  ): Promise<Option.Option<string>> {
    const source: Option.Option<string> = store.rewriteHead();
    if (Option.isNone(source))
      throw new Failure(
        "requirements-review-protocol",
        "缺少本次 rebase 输入",
        {},
      );
    const mapping: string[] = [];
    for await (const line of createInterface({
      input: process.stdin,
      crlfDelay: Infinity,
    }))
      mapping.push(line);
    if (
      !mapping.some(
        (line: string): boolean => line === source.value + " " + before.head,
      )
    )
      throw new Failure(
        "review-rewrite-mismatch",
        "重写映射与本次 rebase 输入及 HEAD 不匹配",
        {
          source: source.value,
          head: before.head,
          mapping,
        },
      );
    return source;
  }

  /**
   * @throws {Failure<"git", { object: string; }>} git cat-file 输出不符合 batch 协议。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  private static inheritCandidates(
    repositoryFullPath: string,
    revisions: readonly string[],
    id: string,
    input: ReviewInput,
  ): readonly ReviewPublication[] {
    const paths: readonly [string, string] = [
      "requirements/.pharaoh/receipts/" + id + ".json",
      "requirements/.pharaoh/verdicts/" + id + ".json",
    ];
    const candidates: ReviewPublication[] = [];
    for (const revision of revisions) {
      if (
        !paths.every((relativePath: string): boolean =>
          Git.succeeds(repositoryFullPath, [
            "cat-file",
            "-e",
            revision + ":" + relativePath,
          ]),
        )
      )
        continue;
      const objects: readonly string[] = paths.map(
        (relativePath: string): string => revision + ":" + relativePath,
      );
      const contents: ReadonlyMap<string, string> = Git.blobs(
        repositoryFullPath,
        objects,
      );
      const publication: ReviewPublication =
        RequirementsReviewStore.publicationSchema.parse(
          JSON.parse(
            Option.getOrThrow(
              Option.fromNullishOr(contents.get(revision + ":" + paths[0])),
            ),
          ),
        );
      if (
        publication.ticket.id === id &&
        publication.ticket.fingerprint === input.context.fingerprint &&
        publication.ticket.coverage === input.coverage &&
        publication.ticket.criteria === input.brief.criteria.fingerprint &&
        isDeepStrictEqual(publication.ticket.subjects, input.subjects) &&
        publication.verdict === contents.get(revision + ":" + paths[1])
      )
        candidates.push(publication);
    }
    return candidates;
  }

  /**
   * @throws {Failure<"requirements-review-protocol", { relativePath: string; }>} 工作树意见与受检输入不同。
   */
  private static async writeInherited(
    destinationFullPath: string,
    projectFullPath: string,
    inherited: readonly ReviewPublication[],
  ): Promise<void> {
    await mkdir(join(destinationFullPath, ".pharaoh/verdicts"), {
      recursive: true,
    });
    await mkdir(join(destinationFullPath, ".pharaoh/receipts"), {
      recursive: true,
    });
    for (const publication of inherited) {
      const files: readonly (readonly [string, string])[] = [
        ["verdicts", publication.verdict],
        ["receipts", JSON.stringify(publication, null, 2) + "\n"],
      ];
      for (const [directory, body] of files) {
        const relativePath: string =
          ".pharaoh/" + directory + "/" + publication.ticket.id + ".json";
        const destination: string = join(destinationFullPath, relativePath);
        const inspected: string = join(projectFullPath, relativePath);
        if (
          existsSync(destination) !== existsSync(inspected) ||
          (existsSync(destination) &&
            readFileSync(destination, "utf8") !==
              readFileSync(inspected, "utf8"))
        )
          throw new Failure(
            "requirements-review-protocol",
            relativePath + ": 工作树意见与受检输入不同",
            { relativePath },
          );
        writeFileAtomic.sync(destination, body);
      }
    }
  }

  /**
   * @throws {Failure<"requirements-review-protocol", {}>} reconcile 仅接受互斥的 --rewrite 或 --relocate。
   * @throws {Failure<string, object>} 检视重写失败。
   */
  private static async reconcileCommand(
    repositoryFullPath: string,
    projectFullPath: string,
    graph: RequirementsGraph,
    configuration: RequirementsConfiguration,
    before: ReviewSnapshot,
    options: ReturnType<typeof parseArgs>["values"],
    removed: readonly string[],
    loadRelocation: () => Promise<ReviewRelocation>,
  ): Promise<void> {
    const keys: readonly string[] = EffectRecord.keys(options);
    if (keys.length === 1 && options.relocate === true) {
      await RequirementsReview.relocate(
        repositoryFullPath,
        projectFullPath,
        graph,
        configuration,
        before,
        await loadRelocation(),
      );
      return;
    }
    if (keys.some((key: string): boolean => key !== "rewrite"))
      throw new Failure(
        "requirements-review-protocol",
        "reconcile 仅接受互斥的 --rewrite 或 --relocate",
        {},
      );
    await RequirementsReview.reconcile(
      repositoryFullPath,
      projectFullPath,
      graph,
      configuration,
      before,
      options.rewrite === true,
      removed,
    );
  }

  /**
   * @throws {Failure<"requirements-review-protocol", {}>} 受审 HEAD、index 或合并上下文已变化。
   * @throws {Failure<"review-rewrite-mismatch", {}>} 重写映射与本次 rebase 输入及 HEAD 不匹配。
   * @throws {Failure<"requirements-graph", {}>} 需求图不存在条目。
   * @throws {Failure<"git", {}>} git cat-file 输出包含未消费内容。
   */
  private static async reconcile(
    repositoryFullPath: string,
    projectFullPath: string,
    graph: RequirementsGraph,
    configuration: RequirementsConfiguration,
    before: ReviewSnapshot,
    rewrite: boolean,
    removed: readonly string[],
  ): Promise<void> {
    const store: RequirementsReviewStore = new RequirementsReviewStore(
      repositoryFullPath,
    );
    try {
      const source: Option.Option<string> = rewrite
        ? await RequirementsReview.requireRewriteSource(store, before)
        : Option.none();
      const parents: readonly string[] = Git.run(repositoryFullPath, [
        "rev-list",
        "--parents",
        "-n",
        "1",
        before.head,
      ])
        .split(" ")
        .slice(1);
      const revisions: readonly string[] = [
        ...new Set([...before.parents, ...parents, ...Option.toArray(source)]),
      ];
      const inherited: ReviewPublication[] = [];
      const pending: string[] = [];
      const ids: readonly string[] = RequirementsReviewSelection.ids(graph);
      for (const id of ids) {
        const input: ReviewInput = RequirementsReview.input(
          graph,
          configuration,
          RequirementsReviewContext.read(graph, id),
        );
        if (RequirementsReview.state(projectFullPath, input).valid) continue;
        const candidates: readonly ReviewPublication[] =
          RequirementsReview.inheritCandidates(
            repositoryFullPath,
            revisions,
            id,
            input,
          );
        const opinions: ReadonlySet<string> = new Set(
          candidates.map(
            (candidate: ReviewPublication): string => candidate.verdict,
          ),
        );
        if (opinions.size !== 1) {
          pending.push(
            id +
              (opinions.size === 0
                ? ": 有限输入没有匹配证明"
                : ": 有限输入意见冲突，需重新检视"),
          );
          continue;
        }
        inherited.push(Option.getOrThrow(Option.fromNullishOr(candidates[0])));
      }
      RequirementsReview.requireSnapshot(repositoryFullPath, before);
      const destinationFullPath: string = join(
        repositoryFullPath,
        RequirementsConfig.projectRelativePath,
      );
      await RequirementsReview.writeInherited(
        destinationFullPath,
        projectFullPath,
        inherited,
      );
      if (Option.isSome(source)) store.finishRewrite(source.value);
      process.stdout.write(
        JSON.stringify(
          {
            inherited: inherited.map(
              (publication: ReviewPublication): string => publication.ticket.id,
            ),
            pending,
            removed,
            sources: revisions,
          },
          null,
          2,
        ) + "\n",
      );
    } finally {
      store.close();
    }
  }

  private static matches(ticket: ReviewTicket, input: ReviewInput): boolean {
    return (
      ticket.fingerprint === input.context.fingerprint &&
      ticket.criteria === input.brief.criteria.fingerprint &&
      ticket.coverage === input.coverage &&
      isDeepStrictEqual(ticket.subjects, input.subjects)
    );
  }

  /**
   * @throws {Failure<"requirements-review-protocol", {}>} 受审 HEAD、index 或合并上下文已变化。
   * @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  private static async relocate(
    repositoryFullPath: string,
    projectFullPath: string,
    graph: RequirementsGraph,
    configuration: RequirementsConfiguration,
    snapshot: ReviewSnapshot,
    relocation: ReviewRelocation,
  ): Promise<void> {
    const inherited: ReviewPublication[] = [];
    for (const [id, projection] of relocation.after) {
      if (
        relocation.before.get(id) !== projection ||
        !relocation.baseline.has(id)
      )
        continue;
      if (
        RequirementsFingerprint.need(graph.need(id)) !==
        RequirementsFingerprint.need(relocation.baseline.need(id))
      )
        continue;
      const current: ReviewInput = RequirementsReview.input(
        graph,
        configuration,
        RequirementsReviewContext.read(graph, id),
      );
      if (RequirementsReview.state(projectFullPath, current).valid) continue;
      const prior: ReviewInput = RequirementsReview.input(
        relocation.baseline,
        relocation.configuration,
        RequirementsReviewContext.read(relocation.baseline, id),
      );
      const publication: Option.Option<ReviewPublication> =
        RequirementsReview.relocatedPublication(
          snapshot,
          projectFullPath,
          relocation.requirementsFullPath,
          prior,
          current,
        );
      inherited.push(...Option.toArray(publication));
    }
    RequirementsReview.requireSnapshot(repositoryFullPath, snapshot);
    await RequirementsReview.writeInherited(
      join(repositoryFullPath, RequirementsConfig.projectRelativePath),
      projectFullPath,
      inherited,
    );
    RequirementsReview.requireSnapshot(repositoryFullPath, snapshot);
    process.stdout.write(
      JSON.stringify(
        {
          inherited: inherited.map(
            (entry: ReviewPublication): string => entry.ticket.id,
          ),
          source: snapshot.head,
        },
        null,
        2,
      ) + "\n",
    );
  }

  private static relocatedPublication(
    snapshot: ReviewSnapshot,
    projectFullPath: string,
    requirementsFullPath: string,
    prior: ReviewInput,
    current: ReviewInput,
  ): Option.Option<ReviewPublication> {
    if (
      prior.coverage !== current.coverage ||
      prior.brief.criteria.fingerprint !== current.brief.criteria.fingerprint ||
      !isDeepStrictEqual(prior.subjects.slice(1), current.subjects.slice(1)) ||
      !RequirementsReview.state(requirementsFullPath, prior).valid
    )
      return Option.none();
    const id: string = prior.context.anchor.id;
    const paths: readonly string[] = [
      ".pharaoh/receipts/" + id + ".json",
      ".pharaoh/verdicts/" + id + ".json",
    ];
    for (const relativePath of paths) {
      const currentFullPath: string = join(projectFullPath, relativePath);
      if (
        !existsSync(currentFullPath) ||
        readFileSync(currentFullPath, "utf8") !==
          readFileSync(join(requirementsFullPath, relativePath), "utf8")
      )
        return Option.none();
    }
    const proof: ReviewPublication =
      RequirementsReviewStore.publicationSchema.parse(
        JSON.parse(
          readFileSync(
            join(requirementsFullPath, ".pharaoh/receipts", id + ".json"),
            "utf8",
          ),
        ),
      );
    const verdict: JsonObject = z
      .record(z.string(), z.json())
      .parse(JSON.parse(proof.verdict));
    const reviewed: StoredVerdict =
      RequirementsReviewBrief.VerdictSchema.parse(verdict);
    if (
      reviewed.need !== id ||
      reviewed.criteria !== prior.brief.criteria.pack ||
      reviewed.criteria_fingerprint !== prior.brief.criteria.fingerprint ||
      reviewed.reviewed_fingerprint !== prior.context.fingerprint
    )
      return Option.none();
    return Option.some({
      ...proof,
      ticket: {
        ...proof.ticket,
        snapshot,
        fingerprint: current.context.fingerprint,
        subjects: current.subjects,
      },
      verdict:
        JSON.stringify(
          { ...verdict, reviewed_fingerprint: current.context.fingerprint },
          null,
          2,
        ) + "\n",
    });
  }

  /**
   * @throws {Failure<"requirements-review-protocol", {}>} 受审 HEAD、index 或合并上下文已变化。
   * @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
   */
  private static async publish(
    repositoryFullPath: string,
    projectFullPath: string,
    graph: RequirementsGraph,
    configuration: RequirementsConfiguration,
    current: ReviewSnapshot,
  ): Promise<void> {
    const store: RequirementsReviewStore = new RequirementsReviewStore(
      repositoryFullPath,
    );
    try {
      await mkdir(join(projectFullPath, ".pharaoh/verdicts"), {
        recursive: true,
      });
      await mkdir(join(projectFullPath, ".pharaoh/receipts"), {
        recursive: true,
      });
      RequirementsReview.requireSnapshot(repositoryFullPath, current);
      store.publish(
        /**
         * @throws {Failure<"requirements-review-protocol", {}>} 受审 HEAD、index 或合并上下文已变化。
         * @throws {Failure<"requirements-graph", { id: string; }>} 需求图不存在条目。
         */
        (publication: ReviewPublication): boolean => {
          if (
            !graph.has(publication.ticket.id) ||
            !RequirementsReview.matches(
              publication.ticket,
              RequirementsReview.input(
                graph,
                configuration,
                RequirementsReviewContext.read(graph, publication.ticket.id),
              ),
            )
          ) {
            process.stderr.write(
              publication.ticket.id +
                ": 待发布正文、覆盖或标准已变化，须重新领取；保留待发布记录\n",
            );
            return false;
          }
          RequirementsReview.requireSnapshot(repositoryFullPath, current);
          writeFileAtomic.sync(
            join(
              projectFullPath,
              ".pharaoh/verdicts",
              publication.ticket.id + ".json",
            ),
            publication.verdict,
          );
          writeFileAtomic.sync(
            join(
              projectFullPath,
              ".pharaoh/receipts",
              publication.ticket.id + ".json",
            ),
            JSON.stringify(publication, null, 2) + "\n",
          );
          RequirementsReview.requireSnapshot(repositoryFullPath, current);
          return true;
        },
      );
    } finally {
      store.close();
    }
  }
}
