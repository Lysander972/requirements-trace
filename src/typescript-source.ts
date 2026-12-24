import ts from "typescript";
import { Option } from "effect";

export enum StaticExemptionTag {
  Format = "format-exempt",
  Passthrough = "passthrough-exempt",
  ExternalInput = "external-input-exempt",
  ModulePath = "module-path-exempt",
  Fallback = "fallback",
  Escape = "not-escape",
  ServiceFactory = "ioc-factory",
  EnvironmentVariable = "@non-environment-variable",
  ManualPath = "@non-manual-path",
}

export class TypeScriptLineTags {
  private constructor() {}

  /** @format-exempt 识别行级标记与非空说明之间的空白。 */
  public static explains(text: string, tag: StaticExemptionTag): boolean {
    const position: number = text.indexOf(tag);
    return position >= 0 && /^\s+\S/u.test(text.slice(position + tag.length));
  }

  /** @anchor environment-text */
  public static lineTagRanges(
    source: ts.SourceFile,
    tag: StaticExemptionTag,
  ): readonly (readonly [number, number])[] {
    const text: string = source.text;
    const ranges: (readonly [number, number])[] = [];
    const visit: (node: ts.Node) => void = (node: ts.Node): void => {
      if (ts.isStatement(node)) {
        const comments: Option.Option<readonly ts.CommentRange[]> =
          Option.fromNullishOr(ts.getLeadingCommentRanges(text, node.pos));
        if (Option.isSome(comments)) {
          const startLine: number = source.getLineAndCharacterOfPosition(
            node.getStart(source),
          ).line;
          if (
            comments.value.some((comment: ts.CommentRange): boolean => {
              const commentLine: number = source.getLineAndCharacterOfPosition(
                comment.pos,
              ).line;
              const raw: string = text.slice(comment.pos, comment.end);
              const body: string = raw.startsWith("//")
                ? raw.slice(2)
                : raw.startsWith("/*") && raw.endsWith("*/")
                  ? raw.slice(2, -2)
                  : raw;
              let index: number = 0;
              while (
                index < body.length &&
                (body.charAt(index) === " " || body.charAt(index) === "\t")
              )
                index += 1;
              return (
                commentLine + 1 === startLine &&
                body.slice(index).startsWith(tag) &&
                TypeScriptLineTags.explains(body.slice(index), tag)
              );
            })
          ) {
            ranges.push([node.getStart(source), node.end]);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return ranges;
  }
}

export class TypeScriptSource {
  public static ownsDisposal(this: void, node: ts.Node): boolean {
    if (!ts.isMethodDeclaration(node) || node.body === undefined) return false;
    if (ts.isIdentifier(node.name)) return node.name.text === "onModuleDestroy";
    return (
      ts.isComputedPropertyName(node.name) &&
      ts.isPropertyAccessExpression(node.name.expression) &&
      ts.isIdentifier(node.name.expression.expression) &&
      node.name.expression.expression.text === "Symbol" &&
      node.name.expression.name.text === "asyncDispose"
    );
  }
  private constructor() {}

  public static parse(text: string, relativePath: string): ts.SourceFile {
    return ts.createSourceFile(
      relativePath,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
  }

  public static namedImports(
    statement: ts.ImportDeclaration,
  ): readonly ts.ImportSpecifier[] {
    const bindings: Option.Option<ts.NamedImportBindings> =
      Option.fromUndefinedOr(statement.importClause?.namedBindings);
    return Option.isSome(bindings) && ts.isNamedImports(bindings.value)
      ? bindings.value.elements
      : [];
  }

  /**
   * @fallback import 或 export 未声明别名时，原始名字与声明名字相同。
   */
  public static importedName(binding: ts.ImportOrExportSpecifier): string {
    return (binding.propertyName ?? binding.name).text;
  }

  public static localImportNames(
    source: ts.SourceFile,
    moduleName: string,
    exportedNames: readonly string[],
  ): ReadonlySet<string> {
    const names: Set<string> = new Set();
    for (const statement of source.statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.moduleSpecifier.text !== moduleName
      )
        continue;
      for (const specifier of TypeScriptSource.namedImports(statement)) {
        if (exportedNames.includes(TypeScriptSource.importedName(specifier)))
          names.add(specifier.name.text);
      }
    }
    return names;
  }

  /** @fallback 解构未声明别名时，绑定名同时是原对象的字段名。 */
  public static bindingMemberName(
    binding: ts.BindingElement,
  ): Option.Option<string> {
    const member: ts.Node = binding.propertyName ?? binding.name;
    return ts.isIdentifier(member) || ts.isStringLiteral(member)
      ? Option.some(member.text)
      : Option.none();
  }

  public static declarationNodes(
    source: ts.SourceFile,
  ): ReadonlyMap<string, readonly ts.Node[]> {
    const declarations: Map<string, ts.Node[]> = new Map();
    const visit: (node: ts.Node, owners: readonly string[]) => void = (
      node: ts.Node,
      owners: readonly string[],
    ): void => {
      if (
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isMethodSignature(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node) ||
        ts.isConstructorDeclaration(node) ||
        ts.isFunctionDeclaration(node)
      ) {
        const name: Option.Option<string> = ts.isConstructorDeclaration(node)
          ? Option.some("constructor")
          : Option.map(
              Option.fromNullishOr(ts.getNameOfDeclaration(node)),
              (declaration: ts.DeclarationName): string =>
                declaration.getText(source),
            );
        const names: readonly string[] = Option.match(name, {
          onNone: (): readonly string[] => owners,
          onSome: (value: string): readonly string[] => [...owners, value],
        });
        if (Option.isSome(name)) {
          const selector: string = names.join(".");
          const nodes: Option.Option<ts.Node[]> = Option.fromUndefinedOr(
            declarations.get(selector),
          );
          if (Option.isSome(nodes)) nodes.value.push(node);
          else declarations.set(selector, [node]);
        }
        ts.forEachChild(node, (child: ts.Node): void => {
          visit(child, names);
        });
      } else
        ts.forEachChild(node, (child: ts.Node): void => {
          visit(child, owners);
        });
    };
    visit(source, []);
    return declarations;
  }
}
