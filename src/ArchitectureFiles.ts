import { posix, join } from "node:path";
import { readFileSync, statSync, type Stats } from "node:fs";
import { Option } from "effect";
import ts from "typescript";
import {
  StaticExemptionTag,
  TypeScriptLineTags,
  TypeScriptSource,
} from "./typescript-source.ts";
import {
  type ArchitectureBinding,
  CodeRole,
  ArchitectureGapKind,
  type ArchitectureGap,
  DomainLayer,
  type ArchitectureContainer,
  type ArchitectureDeclarations,
  type ArchitectureElement,
  ArchitecturePurpose,
} from "./ArchitectureRules.ts";
import type { ReadonlyDeep } from "type-fest";

/** @anchor architecture-files */
interface SourceDeclarations {
  readonly symbols: ReadonlyMap<string, readonly ts.Node[]>;
}

export interface ArchitectureFileReport {
  violations: string[];
}

/** @anchor architecture-files */
export class ArchitectureFiles {
  public static indexElements(
    elements: readonly ReadonlyDeep<ArchitectureElement>[],
  ): ReadonlyMap<string, ReadonlyDeep<ArchitectureElement>> {
    return new Map(
      elements.map(
        (
          element: ReadonlyDeep<ArchitectureElement>,
        ): [string, ReadonlyDeep<ArchitectureElement>] => [element.id, element],
      ),
    );
  }

  private constructor() {}

  public static inspect(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    repositoryFullPath: string,
    files: readonly string[],
  ): { violations: string[]; sources: ReadonlyMap<string, string> } {
    const report: ArchitectureFileReport = ArchitectureFiles.check(
      model,
      files,
    );
    report.violations.push(
      ...ArchitectureFiles.sourceFolderViolations(model),
      ...model.onboardingModuleViolations,
    );
    for (const todo of model.gaps.filter(
      (gap: ReadonlyDeep<ArchitectureGap>): boolean =>
        gap.kind === ArchitectureGapKind.Todo,
    )) {
      process.stderr.write(`${todo.target}: 执行待办 #todo: ${todo.reason}\n`);
    }
    report.violations.unshift(
      ...model.gaps
        .filter(
          (gap: ReadonlyDeep<ArchitectureGap>): boolean =>
            gap.kind === ArchitectureGapKind.Gap,
        )
        .map(
          (gap: ReadonlyDeep<ArchitectureGap>): string =>
            `${gap.target}: 架构未收敛 #gap: ${gap.reason}`,
        ),
    );
    for (const container of [
      { id: model.rootElementId, sourceRelativePath: model.sourceRelativePath },
      ...model.containers,
    ]) {
      const directoryFullPath: string = join(
        repositoryFullPath,
        container.sourceRelativePath,
      );
      const directory: Option.Option<Stats> = Option.fromNullishOr(
        statSync(directoryFullPath, { throwIfNoEntry: false }),
      );
      if (Option.isNone(directory) || !directory.value.isDirectory()) {
        report.violations.push(
          `${container.id}: sourcePath 必须是实际目录: ${container.sourceRelativePath}`,
        );
      }
    }
    const hashSites: ReadonlyMap<string, readonly string[]> = model.hashSites();
    const referencedPaths: ReadonlySet<string> = new Set([
      ...hashSites.keys(),
      ...model.elements.flatMap(
        (element: ReadonlyDeep<ArchitectureElement>): readonly string[] =>
          element.code.map(
            (binding: ArchitectureBinding): string => binding.relativePath,
          ),
      ),
    ]);
    const lifecyclePatterns: readonly string[] = model.elements
      .filter(
        (element: ReadonlyDeep<ArchitectureElement>): boolean =>
          element.lifecycleDeclared,
      )
      .flatMap(
        (element: ReadonlyDeep<ArchitectureElement>): readonly string[] =>
          element.files,
      );
    const sources: Map<string, string> = new Map();
    for (const relativePath of files) {
      if (
        referencedPaths.has(relativePath) ||
        ((relativePath.endsWith(".ts") || relativePath.endsWith(".tsx")) &&
          lifecyclePatterns.some((pattern: string): boolean =>
            ArchitectureFiles.matches(relativePath, pattern),
          ))
      )
        sources.set(
          relativePath,
          readFileSync(join(repositoryFullPath, relativePath), "utf8"),
        );
    }
    report.violations.push(...ArchitectureFiles.codeReferences(model, sources));
    return { violations: report.violations, sources };
  }

  public static sourceFolderViolations(
    model: ReadonlyDeep<ArchitectureDeclarations>,
  ): string[] {
    const violations: string[] = [];
    for (const [
      architectureRelativePath,
      locations,
    ] of model.reviewLocations()) {
      const actualRelativePath: string = posix.dirname(
        architectureRelativePath,
      );
      for (const location of locations) {
        if (location.key !== "sourcePath") continue;
        for (const sourceRelativePath of location.values.filter(
          (value: string): boolean => value.startsWith("src/"),
        )) {
          // @non-manual-path 将已声明的源码目录投影到固定的架构目录。
          const expectedRelativePath: string = posix.join(
            "tools/architecture",
            posix.relative("src", sourceRelativePath),
          );
          if (actualRelativePath !== expectedRelativePath)
            violations.push(
              `${architectureRelativePath}: ${sourceRelativePath} 的声明目录应为 ${expectedRelativePath}`,
            );
        }
      }
    }
    return violations;
  }

  private static matchesRole(node: ts.Node, role: CodeRole): boolean {
    if (ts.isMethodSignature(node))
      return (
        role === CodeRole.Signatures &&
        ts.isInterfaceDeclaration(node.parent) &&
        ArchitectureFiles.exported(node.parent)
      );
    if (ts.isMethodDeclaration(node))
      return ArchitectureFiles.matchesMethod(node, role);
    if (ts.isInterfaceDeclaration(node))
      return role === CodeRole.Interfaces && ArchitectureFiles.exported(node);
    if (!ts.isClassDeclaration(node) || !ArchitectureFiles.exported(node))
      return false;
    return (
      role === CodeRole.Classes ||
      role === CodeRole.ApplicationServices ||
      role === CodeRole.PresentationAdapters
    );
  }

  private static matchesMethod(
    node: ts.MethodDeclaration,
    role: CodeRole,
  ): boolean {
    if (
      !ts.isClassDeclaration(node.parent) ||
      !ArchitectureFiles.exported(node.parent)
    )
      return false;
    const flags: ts.ModifierFlags = ts.getCombinedModifierFlags(node);
    if ((flags & ts.ModifierFlags.Protected) !== 0) return false;
    const isStatic: boolean = (flags & ts.ModifierFlags.Static) !== 0;
    if ((flags & ts.ModifierFlags.Private) !== 0)
      return (
        role ===
        (isStatic ? CodeRole.PrivateStaticMethods : CodeRole.PrivateMethods)
      );
    return role === (isStatic ? CodeRole.StaticMethods : CodeRole.Methods);
  }

  private static exported(node: ts.Declaration): boolean {
    return (
      ts.isSourceFile(node.parent) &&
      (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0
    );
  }

  private static matchesPort(
    binding: ArchitectureBinding,
    owner: ReadonlyDeep<ArchitectureContainer>,
    declarations: ReadonlyMap<string, readonly ts.Node[]>,
  ): boolean {
    const { role, selector }: ArchitectureBinding = binding;
    if (
      role !== CodeRole.ApplicationServices &&
      role !== CodeRole.PresentationAdapters
    )
      return true;
    const application: boolean = role === CodeRole.ApplicationServices;
    if (
      !Option.contains(
        owner.domainLayer,
        application ? DomainLayer.Application : DomainLayer.Presentation,
      )
    )
      return false;
    const suffix: string = application ? "Service" : "Adapter";
    if (!selector.endsWith(suffix) || selector === suffix) return false;
    const port: string = selector.slice(0, -suffix.length) + "Port";
    const contract: Option.Option<readonly ts.Node[]> = Option.fromUndefinedOr(
      declarations.get(port),
    );
    if (
      Option.isNone(contract) ||
      !contract.value.every((node: ts.Node): boolean =>
        ArchitectureFiles.matchesRole(node, CodeRole.Interfaces),
      )
    )
      return false;
    const implementation: readonly ts.Node[] = Option.getOrThrow(
      Option.fromUndefinedOr(declarations.get(selector)),
    );
    return implementation.some(
      (node: ts.Node): boolean =>
        ts.isClassDeclaration(node) &&
        node.heritageClauses?.some(
          (clause: ts.HeritageClause): boolean =>
            clause.token === ts.SyntaxKind.ImplementsKeyword &&
            clause.types.some(
              (type: ts.ExpressionWithTypeArguments): boolean =>
                ts.isIdentifier(type.expression) &&
                type.expression.text === port,
            ),
        ) === true,
    );
  }

  public static codeReferences(
    model: ReadonlyDeep<
      Pick<ArchitectureDeclarations, "elements" | "containers">
    >,
    sources: ReadonlyMap<string, string>,
  ): string[] {
    const violations: string[] = [];
    const declarations: Map<string, SourceDeclarations> = new Map();
    const byId: ReadonlyMap<
      string,
      ReadonlyDeep<ArchitectureElement>
    > = ArchitectureFiles.indexElements(model.elements);
    const isWithinElement: (elementId: string, ownerId: string) => boolean = (
      elementId: string,
      ownerId: string,
    ): boolean => {
      let current: Option.Option<ReadonlyDeep<ArchitectureElement>> =
        Option.fromNullishOr(byId.get(elementId));
      while (Option.isSome(current)) {
        if (current.value.id === ownerId) return true;
        current = Option.isSome(current.value.parentId)
          ? Option.fromNullishOr(byId.get(current.value.parentId.value))
          : Option.none();
      }
      return false;
    };
    for (const element of model.elements) {
      for (const binding of element.code) {
        const { relativePath, selector, role }: ArchitectureBinding = binding;
        const reference: string = relativePath + "#" + selector;
        const content: Option.Option<string> = Option.fromUndefinedOr(
          sources.get(relativePath),
        );
        if (!declarations.has(relativePath) && Option.isSome(content))
          declarations.set(relativePath, {
            symbols: TypeScriptSource.declarationNodes(
              TypeScriptSource.parse(content.value, relativePath),
            ),
          });
        const file: Option.Option<SourceDeclarations> = Option.fromUndefinedOr(
          declarations.get(relativePath),
        );
        const nodes: Option.Option<readonly ts.Node[]> = Option.flatMap(
          file,
          (index: SourceDeclarations): Option.Option<readonly ts.Node[]> =>
            Option.fromUndefinedOr(index.symbols.get(selector)),
        );
        const owner: Option.Option<ReadonlyDeep<ArchitectureContainer>> =
          Option.fromUndefinedOr(
            model.containers.find(
              (container: ReadonlyDeep<ArchitectureContainer>): boolean =>
                container.files.some((declaration: string): boolean =>
                  ArchitectureFiles.matches(relativePath, declaration),
                ),
            ),
          );
        if (Option.isNone(nodes))
          violations.push(`${element.id}: 代码对应不存在: ${reference}`);
        else if (
          Option.isNone(owner) ||
          !isWithinElement(element.id, owner.value.id)
        )
          violations.push(
            `${element.id}: 代码引用越出自身架构边界: ${reference}`,
          );
        else if (
          !nodes.value.every((node: ts.Node): boolean =>
            ArchitectureFiles.matchesRole(node, role),
          )
        )
          violations.push(`${element.id}: 声明类别不符 ${role}: ${reference}`);
        else if (
          !ArchitectureFiles.matchesPort(
            binding,
            owner.value,
            Option.getOrThrow(file).symbols,
          )
        )
          violations.push(
            `${element.id}: ${role} 必须匹配所属层和同名 Port 接口及实现: ${reference}`,
          );
      }
    }
    return violations;
  }
  /** @anchor architecture-files */
  public static matches(
    relativePath: string,
    fileRelativePath: string,
  ): boolean {
    return fileRelativePath.endsWith("/")
      ? relativePath.startsWith(fileRelativePath)
      : posix.matchesGlob(relativePath, fileRelativePath);
  }

  /** @anchor architecture-files */
  private static assignOwners(
    element: ReadonlyDeep<ArchitectureElement>,
    files: readonly string[],
    owners: ReadonlyMap<string, string>,
    setOwner: (relativePath: string, id: string) => void,
    appendViolations: (value: string) => void,
  ): void {
    for (const fileRelativePath of element.files) {
      const matches: string[] = files.filter((relativePath: string): boolean =>
        ArchitectureFiles.matches(relativePath, fileRelativePath),
      );
      if (matches.length === 0) {
        appendViolations(
          `${element.id}: 文件声明未命中任何文件: ${fileRelativePath}`,
        );
      }
      for (const relativePath of matches) {
        const previous: Option.Option<string> = Option.fromNullishOr(
          owners.get(relativePath),
        );
        if (Option.isSome(previous)) {
          appendViolations(
            `${relativePath}: 重复归属 ${previous.value} 与 ${element.id} (${fileRelativePath})`,
          );
        }
        setOwner(relativePath, element.id);
      }
    }
  }

  private static checkSourceOwner(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    relativePath: string,
    ownerId: Option.Option<string>,
    appendViolations: (value: string) => void,
  ): void {
    if (
      Option.isNone(ownerId) ||
      (!relativePath.endsWith(".ts") && !relativePath.endsWith(".tsx"))
    )
      return;
    const owner: ReadonlyDeep<ArchitectureElement> = Option.getOrThrow(
      Option.fromNullishOr(
        model.elements.find(
          (element: ReadonlyDeep<ArchitectureElement>): boolean =>
            element.id === ownerId.value,
        ),
      ),
    );
    if (
      owner.kind !== "document" &&
      owner.purpose !== ArchitecturePurpose.Doc &&
      (owner.id !== model.rootElementId ||
        relativePath.startsWith(model.sourceRelativePath + "/")) &&
      !model.containers.some(
        (container: ReadonlyDeep<ArchitectureContainer>): boolean =>
          container.id === owner.id,
      )
    )
      appendViolations(
        `${owner.id}: 源码文件必须登记 sourcePath: ${relativePath}`,
      );
    for (const container of model.containers) {
      if (
        relativePath.startsWith(container.sourceRelativePath + "/") &&
        !model.containers.some(
          (child: ReadonlyDeep<ArchitectureContainer>): boolean =>
            child.sourceRelativePath.startsWith(
              container.sourceRelativePath + "/",
            ) && relativePath.startsWith(child.sourceRelativePath + "/"),
        ) &&
        ownerId.value !== container.id
      )
        appendViolations(
          `${relativePath}: sourcePath 归属 ${container.id} 与文件归属 ${ownerId.value} 冲突`,
        );
    }
  }

  public static check(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    files: readonly string[],
  ): ArchitectureFileReport {
    const report: ArchitectureFileReport = { violations: [] };
    const owners: Map<string, string> = new Map<string, string>();
    for (const element of model.elements) {
      for (const entry of [...element.entries, ...element.publicFiles]) {
        if (!files.includes(entry)) {
          report.violations.push(
            `${element.id}: 入口文件不存在或未登记: ${entry}`,
          );
        } else if (
          !element.files.some((declaration: string): boolean =>
            ArchitectureFiles.matches(entry, declaration),
          )
        ) {
          report.violations.push(
            `${element.id}: 入口文件越出自身文件边界: ${entry}`,
          );
        }
      }
      ArchitectureFiles.assignOwners(
        element,
        files,
        owners,
        owners.set.bind(owners),
        report.violations.push.bind(report.violations),
      );
    }
    for (const relativePath of files) {
      if (!owners.has(relativePath)) {
        report.violations.push(`${relativePath}: 未在架构模型中登记`);
      }
      ArchitectureFiles.checkSourceOwner(
        model,
        relativePath,
        Option.fromNullishOr(owners.get(relativePath)),
        report.violations.push.bind(report.violations),
      );
    }
    report.violations.sort();
    return report;
  }
}

/** @anchor architecture-files */
export class ManualArchitecturePaths {
  private constructor() {}

  /**
   * @anchor architecture-files
   * @format-exempt architecture-path-annotation
   */
  public static diagnose(
    model: ReadonlyDeep<ArchitectureDeclarations>,
    source: ts.SourceFile,
  ): string[] {
    const relativePath: string = source.fileName;
    const roots: Set<string> = new Set();
    for (const element of model.elements) {
      for (const declaration of element.files) {
        const segments: string[] = declaration.split("/");
        const root: Option.Option<string> = Option.fromNullishOr(segments[0]);
        if (segments.length > 1 && Option.isSome(root)) {
          roots.add(root.value);
        }
      }
    }
    const lineTagRanges: readonly (readonly [number, number])[] =
      TypeScriptLineTags.lineTagRanges(source, StaticExemptionTag.ManualPath);
    const violations: string[] = [];
    const pathCallNames: ReadonlySet<string> = new Set([
      "readFileSync",
      "writeFileSync",
      "readdirSync",
      "mkdirSync",
      "rmSync",
      "join",
      "resolve",
      "relative",
      "treeFile",
      "file",
      "glob",
      "globSync",
    ]);
    const isPathArgument: (node: ts.Expression) => boolean = (
      node: ts.Expression,
    ): boolean => {
      const parent: ts.Node = node.parent;
      if (!ts.isCallExpression(parent)) {
        return false;
      }
      const expression: ts.Expression = parent.expression;
      const name: Option.Option<string> = ts.isIdentifier(expression)
        ? Option.some(expression.text)
        : ts.isPropertyAccessExpression(expression)
          ? Option.some(expression.name.text)
          : Option.none();
      return (
        Option.isSome(name) &&
        pathCallNames.has(name.value) &&
        parent.arguments.some(
          (argument: ts.Expression): boolean => argument === node,
        )
      );
    };
    const visit: (node: ts.Node) => void = (node: ts.Node): void => {
      if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) {
        const value: string = node.text.startsWith("./")
          ? node.text.slice(2)
          : node.text;
        const candidate: boolean = [...roots].some(
          (root: string): boolean =>
            value === root || value.startsWith(root + "/"),
        );
        if (candidate && ts.isStringLiteralLike(node) && isPathArgument(node)) {
          const exempt: boolean = lineTagRanges.some(
            ([start, end]: readonly [number, number]): boolean =>
              node.getStart(source) >= start && node.end <= end,
          );
          if (!exempt) {
            const line: number =
              source.getLineAndCharacterOfPosition(node.getStart(source)).line +
              1;
            violations.push(
              `${relativePath}:${String(line)}: 潜在手动枚举路径 ${node.text}；扫描范围须来自架构模型，其他用途需 @non-manual-path 理由`,
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return violations;
  }
}
