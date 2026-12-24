import { Failure } from "./Failure.ts";
import { Option } from "effect";
import { ArchitectureFiles } from "./ArchitectureFiles.ts";
import { RequirementsConfig } from "./RequirementsConfig.ts";
import { WorkspaceTree } from "./WorkspaceTree.ts";
import { Git } from "./Git.ts";
import {
  ArchitecturePurpose,
  type ArchitectureDeclarations,
  type ArchitectureElement,
} from "./ArchitectureRules.ts";
import type { ReadonlyDeep } from "type-fest";

/** @anchor selfcheck-gate */
export class WorkspaceFiles {
  private constructor() {}

  /** @anchor selfcheck-gate */
  public static scope(
    model: ReadonlyDeep<ArchitectureDeclarations>,
  ): readonly ReadonlyDeep<ArchitectureElement>[] {
    return model.elements.filter(
      (element: ReadonlyDeep<ArchitectureElement>): boolean =>
        element.kind !== "document" &&
        (model.codeTargets.includes(element.id) ||
          (Option.isSome(element.parentId) &&
            element.parentId.value === model.rootElementId)),
    );
  }

  /** @anchor selfcheck-gate */
  public static domainTypeScript(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    files: readonly string[],
  ): readonly string[] {
    const declarations: readonly string[] = model.containers.flatMap(
      (element: ReadonlyDeep<ArchitectureElement>): readonly string[] =>
        element.files,
    );
    return WorkspaceFiles.select(declarations, files).filter(
      WorkspaceFiles.isTypeScript,
    );
  }

  /** @anchor selfcheck-gate */
  public static purposeFiles(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    purposes: readonly ArchitecturePurpose[],
    files: readonly string[],
  ): readonly string[] {
    const declarations: readonly string[] = WorkspaceFiles.scope(model)
      .filter((element: ReadonlyDeep<ArchitectureElement>): boolean =>
        purposes.includes(element.purpose),
      )
      .flatMap(
        (element: ReadonlyDeep<ArchitectureElement>): readonly string[] =>
          element.files,
      );
    return WorkspaceFiles.select(declarations, files);
  }

  /** @anchor selfcheck-gate */
  public static implementationTypeScript(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    files: readonly string[],
  ): readonly string[] {
    const implementations: ReadonlySet<string> = new Set(
      WorkspaceFiles.purposeFiles(
        model,
        [ArchitecturePurpose.Tool, ArchitecturePurpose.Common],
        files,
      ),
    );
    return WorkspaceFiles.domainTypeScript(model, files).filter(
      (relativePath: string): boolean => implementations.has(relativePath),
    );
  }

  /** @anchor complexity-budget */
  public static testTypeScript(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    files: readonly string[],
  ): readonly string[] {
    return WorkspaceFiles.purposeFiles(
      model,
      [ArchitecturePurpose.Test],
      files,
    ).filter(WorkspaceFiles.isTypeScript);
  }

  private static isTypeScript(this: void, relativePath: string): boolean {
    return relativePath.endsWith(".ts") || relativePath.endsWith(".tsx");
  }

  /** @anchor architecture-files */
  public static select(
    declarations: readonly string[],
    files: readonly string[],
  ): readonly string[] {
    return files.filter((relativePath: string): boolean =>
      declarations.some((declaration: string): boolean =>
        ArchitectureFiles.matches(relativePath, declaration),
      ),
    );
  }

  /**
   * @anchor execution-snapshot
   * @throws {Failure<"workspace-files", { changes: readonly string[]; }>} 治理输入尚未全部暂存。
   */
  public static requireStaged(
    model: ReadonlyDeep<Pick<ArchitectureDeclarations, "guardedRelativePaths">>,
    repositoryFullPath: string,
    revision: string = "",
  ): void {
    const configRelativePath =
      RequirementsConfig.projectRelativePath + "/ubproject.toml";
    // Architecture-only repositories enforce staging without a requirements project.
    const [config] = WorkspaceTree.list(repositoryFullPath, revision, [
      configRelativePath,
    ]);
    if (config !== undefined) {
      const document = RequirementsConfig.parseDocument(
        Git.treeFile(repositoryFullPath, revision, configRelativePath),
      );
      if (!document.workflow.require_all_staged) return;
    }
    const unstaged: string[] = Git.run(repositoryFullPath, [
      "diff",
      "--name-only",
      "-z",
    ]).split("\0");
    const untracked: string[] = Git.run(repositoryFullPath, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
    ]).split("\0");
    const changes: readonly string[] = WorkspaceFiles.select(
      model.guardedRelativePaths,
      [...unstaged, ...untracked].filter(Boolean),
    );
    if (changes.length > 0) {
      throw new Failure(
        "workspace-files",
        "治理输入尚未全部暂存: " + changes.join(", "),
        {
          changes,
        },
      );
    }
  }
}
