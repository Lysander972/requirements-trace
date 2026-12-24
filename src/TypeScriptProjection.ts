import { Failure } from "./Failure.ts";
import ts from "typescript";
import { Option } from "effect";
import type { SourceFragment, SourceRange } from "./source-text.ts";

export interface TypeScriptSlice {
  readonly selector: string;
  readonly fragments: readonly SourceFragment[];
  readonly nodes: readonly ts.Node[];
}

interface TypeScriptSliceEntry {
  readonly fragments: SourceFragment[];
  readonly nodes: ts.Node[];
}

export class TypeScriptProjection {
  private static readonly syntax = ts.createProgram([], {
    noLib: true,
    noResolve: true,
  });
  /**
   * @fallback 属性没有显式类型注解时，声明壳结束于属性名。
   */
  private static declarationRanges(
    node: ts.Node,
    source: ts.SourceFile,
  ): readonly SourceRange[] {
    if (
      ts.isPropertyDeclaration(node) &&
      Option.isSome(Option.fromUndefinedOr(node.initializer))
    ) {
      return [
        {
          start: node.getStart(source, true),
          end: node.type?.end ?? node.name.end,
        },
      ];
    }
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    ) {
      const body: Option.Option<ts.Node> = Option.fromUndefinedOr(node.body);
      if (Option.isSome(body))
        return [
          {
            start: node.getStart(source, true),
            end: body.value.getStart(source) + 1,
          },
          { start: body.value.end - 1, end: body.value.end },
        ];
    }
    return [{ start: node.getStart(source, true), end: node.end }];
  }

  private static declarationName(
    node: ts.Node,
    source: ts.SourceFile,
  ): Option.Option<string> {
    return ts.isConstructorDeclaration(node)
      ? Option.some("constructor")
      : ts.isInterfaceDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) ||
          ts.isEnumDeclaration(node) ||
          ts.isFunctionDeclaration(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isPropertyDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node)
        ? Option.map(
            Option.fromNullishOr(node.name),
            (declaration: ts.DeclarationName): string =>
              declaration.getText(source),
          )
        : Option.none();
  }

  private static importNames(clause: ts.ImportClause): readonly string[] {
    const localNames: string[] = [];
    const name: Option.Option<ts.Identifier> = Option.fromUndefinedOr(
      clause.name,
    );
    if (Option.isSome(name)) localNames.push(name.value.text);
    const bindings: Option.Option<ts.NamedImportBindings> =
      Option.fromUndefinedOr(clause.namedBindings);
    if (Option.isSome(bindings)) {
      if (ts.isNamespaceImport(bindings.value))
        localNames.push(bindings.value.name.text);
      else
        for (const specifier of bindings.value.elements)
          localNames.push(specifier.name.text);
    }
    return localNames;
  }

  /**
   * @throws {Failure<"typescript-source-invalid", { diagnostics: readonly ts.Diagnostic[]; }>} TypeScript 源码解析失败。
   * @throws {Failure<"typescript-source", { fileName: string; selector: string; }>} 切片选择器歧义。
   */
  public slices(source: ts.SourceFile): readonly TypeScriptSlice[] {
    const diagnostics: readonly ts.Diagnostic[] =
      TypeScriptProjection.syntax.getSyntacticDiagnostics(source);
    if (diagnostics.length > 0)
      throw new Failure(
        "typescript-source-invalid",
        "TypeScript 源码解析失败",
        { diagnostics },
      );
    const slices: Map<string, TypeScriptSliceEntry> = new Map();
    const add: (
      selector: string,
      node: ts.Node,
      ranges: readonly SourceRange[],
    ) => void =
      /**
       * @throws {Failure<"typescript-source", { fileName: string; selector: string; }>} 切片选择器歧义。
       */
      (
        selector: string,
        node: ts.Node,
        ranges: readonly SourceRange[],
      ): void => {
        const existing: Option.Option<TypeScriptSliceEntry> =
          Option.fromNullishOr(slices.get(selector));
        const entry: TypeScriptSliceEntry = Option.getOrElse(
          existing,
          (): TypeScriptSliceEntry => ({
            fragments: [],
            nodes: [],
          }),
        );
        if (
          Option.isSome(existing) &&
          !ts.isFunctionDeclaration(node) &&
          !ts.isMethodDeclaration(node) &&
          !ts.isConstructorDeclaration(node)
        )
          throw new Failure(
            "typescript-source",
            source.fileName + ": 切片选择器歧义 " + selector,
            {
              fileName: source.fileName,
              selector,
            },
          );
        for (const range of ranges)
          entry.fragments.push({
            ...range,
            content: source.text.slice(range.start, range.end),
          });
        entry.nodes.push(node);
        slices.set(selector, entry);
      };
    const visit: (node: ts.Node, owners: readonly string[]) => void = (
      node: ts.Node,
      owners: readonly string[],
    ): void => {
      if (ts.isClassDeclaration(node)) {
        const name: string = Option.getOrThrow(
          Option.fromNullishOr(node.name),
        ).text;
        const names: readonly string[] = [...owners, name];
        const members: SourceRange[] = node.members.flatMap(
          (member: ts.ClassElement): readonly SourceRange[] =>
            ts.isClassStaticBlockDeclaration(member)
              ? []
              : TypeScriptProjection.declarationRanges(member, source),
        );
        add(names.join("/"), node, [
          { start: node.getStart(source, true), end: node.members.pos },
          ...members,
          { start: node.end - 1, end: node.end },
        ]);
        for (const member of node.members) visit(member, names);
        return;
      }

      if (ts.isModuleDeclaration(node)) {
        const body: Option.Option<ts.ModuleBody> = Option.fromUndefinedOr(
          node.body,
        );
        if (Option.isNone(body) || !ts.isModuleBlock(body.value)) return;
        const names: readonly string[] = [...owners, node.name.text];
        add(names.join("/"), node, [
          {
            start: node.getStart(source, true),
            end: body.value.statements.pos,
          },
          { start: node.end - 1, end: node.end },
        ]);
        for (const statement of body.value.statements) visit(statement, names);
        return;
      }
      if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations)
          add(
            [...owners, declaration.name.getText(source)].join("/"),
            declaration,
            [
              {
                start: node.getStart(source, true),
                end: node.declarationList.declarations.pos,
              },
              {
                start: declaration.getStart(source, true),
                end: Option.match(Option.fromUndefinedOr(declaration.type), {
                  onSome: (type: ts.TypeNode): number => type.end,
                  onNone: (): number => declaration.name.end,
                }),
              },
            ],
          );
        return;
      }

      const name: Option.Option<string> = TypeScriptProjection.declarationName(
        node,
        source,
      );
      if (Option.isNone(name)) return;
      add(
        [...owners, name.value].join("/"),
        node,
        TypeScriptProjection.declarationRanges(node, source),
      );
    };
    for (const statement of source.statements) visit(statement, []);
    return [...slices].map(
      ([selector, entry]: [string, TypeScriptSliceEntry]): TypeScriptSlice => {
        const names: Set<string> = new Set();
        const visitIdentifiers: (node: ts.Node) => void = (
          node: ts.Node,
        ): void => {
          if (
            ts.isIdentifier(node) &&
            entry.fragments.some(
              (fragment: SourceFragment): boolean =>
                fragment.start <= node.getStart(source) &&
                node.end <= fragment.end,
            )
          )
            names.add(node.text);
          ts.forEachChild(node, visitIdentifiers);
        };
        for (const node of entry.nodes) visitIdentifiers(node);
        const imports: SourceFragment[] = [];
        for (const statement of source.statements) {
          if (!ts.isImportDeclaration(statement)) continue;
          const clause: Option.Option<ts.ImportClause> = Option.fromUndefinedOr(
            statement.importClause,
          );
          if (Option.isNone(clause)) continue;
          const localNames: readonly string[] =
            TypeScriptProjection.importNames(clause.value);
          if (localNames.some((name: string): boolean => names.has(name)))
            imports.push({
              start: statement.getStart(source, true),
              end: statement.end,
              content: statement.getText(source),
            });
        }
        return {
          selector,
          fragments: [...imports, ...entry.fragments],
          nodes: entry.nodes,
        };
      },
    );
  }
}
