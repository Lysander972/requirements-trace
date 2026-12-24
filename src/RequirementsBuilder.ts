import Parser from "tree-sitter";
import rst from "tree-sitter-rst";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, dirname, posix, resolve } from "node:path";
import { z } from "zod";
import { RequirementsConfig } from "./RequirementsConfig.ts";
import type { GherkinBlock } from "./ExecutableRequirements.ts";

export interface RequirementsGraphBuild {
  readonly documents: readonly string[];
  readonly code: number;
  readonly needsJsonFullPath: string;
  readonly gherkinJsonFullPath: string;
}
const needSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  title: z.string().min(1),
  status: z.string().nullable().default(null),
  source: z.string().nullable().default(null),
  content: z.string(),
  tags: z.array(z.string()).default([]),
  implements: z.array(z.string()).default([]),
  anchors: z.string().default(""),
});
type Need = z.infer<typeof needSchema> & {
  docname: string;
  lineno: number;
  is_import: boolean;
  implements_back: string[];
};
const importSchema = z.object({
  current_version: z.string(),
  versions: z.record(
    z.string(),
    z.object({ needs: z.record(z.string(), needSchema) }),
  ),
  anchors: z.record(z.string(), z.string()),
});
const optionsSchema = z.strictObject({
  id: z.string().min(1),
  status: z.string().optional(),
  source: z.string().optional(),
  tags: z.string().optional(),
  implements: z.string().optional(),
});
interface DocumentSet {
  needs: Map<string, Need>;
  blocks: GherkinBlock[];
  pages: Map<string, string>;
}
class DocumentError extends Error {}
function escape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
function field(
  node: Parser.SyntaxNode,
  kind: string,
): Parser.SyntaxNode | undefined {
  return node.namedChildren.find((child) => child.type === kind);
}
function list(value: string | undefined): string[] {
  return value
    ? value
        .split(";")
        .flatMap((group) => group.split(","))
        .map((v) => v.trim())
        .filter(Boolean)
    : [];
}
function inline(node: Parser.SyntaxNode): string {
  let offset = node.startIndex;
  let html = "";
  for (const literal of node.descendantsOfType([
    "literal",
    "interpreted_text",
  ])) {
    html +=
      escape(
        node.text.substring(
          offset - node.startIndex,
          literal.startIndex - node.startIndex,
        ),
      ) +
      "<code>" +
      escape(literal.text) +
      "</code>";
    offset = literal.endIndex;
  }
  return html + escape(node.text.substring(offset - node.startIndex));
}
function expandTabs(line: string): string {
  let expanded = "";
  for (const c of line)
    expanded += c === "\t" ? " ".repeat(8 - (expanded.length % 8)) : c;
  return expanded.trimEnd();
}
export class RequirementsBuilder {
  static read(
    repositoryFullPath: string,
    projectFullPath: string,
    sourceRelativePath: string,
    files: readonly string[],
    html = false,
    collectBdd = true,
  ): DocumentSet {
    return this.parse(
      projectFullPath,
      files,
      () =>
        JSON.parse(
          readFileSync(resolve(repositoryFullPath, sourceRelativePath), "utf8"),
        ),
      html,
      collectBdd,
    );
  }
  static parse(
    projectFullPath: string,
    files: readonly string[],
    imports: () => unknown,
    html = false,
    collectBdd = true,
  ): DocumentSet {
    const parser = new Parser();
    // The grammar exports a native language handle with an opaque binding type.
    parser.setLanguage(rst as Parser.Language);
    const configuration = RequirementsConfig.readDocument(
      join(projectFullPath, "requirements"),
    );
    const types = new Set(configuration.needs.types.map((t) => t.directive));
    const pattern = configuration.needs.id_regex
      ? new RegExp(configuration.needs.id_regex, "u")
      : undefined;
    const needs = new Map<string, Need>();
    const blocks: GherkinBlock[] = [];
    const pages = new Map<string, string>();
    const anchors = new Map<string, string>();
    const documents = new Set(
      files.map((f) =>
        posix.relative("requirements", f).replace(/\.rst$/u, ""),
      ),
    );
    const scheduled = [...files];
    const add = (need: Need): void => {
      const where = need.docname + ":" + need.lineno;
      if (
        !types.has(need.type) ||
        (pattern && !pattern.test(need.id)) ||
        ((!pattern || configuration.workflow.audit !== "off") &&
          !z.uuidv4().safeParse(need.id).success)
      )
        throw new DocumentError(
          where + " 无效的需求类型或 ID " + need.type + " " + need.id,
        );
      if (needs.has(need.id))
        throw new DocumentError(where + " 重复需求 ID " + need.id);
      needs.set(need.id, need);
    };
    for (const fileRelativePath of scheduled) {
      const docname = posix
        .relative("requirements", fileRelativePath)
        .replace(/\.rst$/u, "");
      if (docname.startsWith("../") || posix.isAbsolute(docname))
        throw new DocumentError("文档路径越界 " + fileRelativePath);
      const lines = readFileSync(
        join(projectFullPath, fileRelativePath),
        "utf8",
      )
        .split(/\r\n?|\n/u)
        .map(expandTabs);
      function render(
        text: string,
        row: number,
        column: number,
        parent?: Need,
      ): string {
        const tree = parser.parse(text, undefined, {
          bufferSize: Math.max(32768, text.length * 4 + 1),
        });
        const parts: string[] = [];
        for (const node of tree.rootNode.descendantsOfType([
          "directive",
          "section",
          "paragraph",
          "bullet_list",
          "enumerated_list",
          "literal_block",
          "definition_list",
          "block_quote",
        ])) {
          if (node.parent?.type !== "document" && node.type !== "directive")
            continue;
          const lineno = row + node.startPosition.row + 1;
          const where = fileRelativePath + ":" + lineno + ": ";
          if (node.type !== "directive") {
            if (html) {
              if (node.type === "section")
                parts.push(
                  "<h1>" + escape(field(node, "title")!.text) + "</h1>",
                );
              else if (node.type === "literal_block")
                parts.push("<pre>" + escape(node.text) + "</pre>");
              else parts.push("<p>" + inline(node) + "</p>");
            }
            continue;
          }
          if (node.hasError) throw new DocumentError(where + "指令语法错误");
          const type = field(node, "type")!.text;
          const body = field(node, "body");
          const arg = body ? (field(body, "arguments")?.text.trim() ?? "") : "";
          const content = body && field(body, "content");
          const fields = body && field(body, "options");
          // RST directive options end at the first paragraph boundary. The field-list grammar can attach indented body paragraphs to the last option.
          const lastField = fields?.lastNamedChild;
          const lastValue =
            lastField && field(lastField, "field_body")?.firstNamedChild;
          let start =
            row +
            (lastValue
              ? lastValue.endPosition.row + 1
              : (content?.startPosition.row ?? node.endPosition.row + 1));
          const end = row + node.endPosition.row;
          while (start <= end && !lines[start]) start++;
          const indent =
            column +
            (fields?.startPosition.column ??
              content?.startPosition.column ??
              0);
          const values = lines
            .slice(start, end + 1)
            .map((line) => line.substring(indent));
          const source = values.join("\n").trimEnd();
          if (types.has(type)) {
            const opts = new Map<string, string>();
            for (const option of fields?.namedChildren ?? []) {
              const key = field(option, "field_name")!.text;
              if (opts.has(key))
                throw new DocumentError(where + "重复字段 " + key);
              opts.set(
                key,
                field(option, "field_body")?.firstNamedChild?.text.trim() ?? "",
              );
            }
            const parsed = optionsSchema.safeParse(Object.fromEntries(opts));
            if (!parsed.success || !arg)
              throw new DocumentError(
                where + "需求标题或字段无效 " + (parsed.error?.message ?? type),
              );
            const data = parsed.data;
            const need: Need = {
              ...needSchema.parse({
                ...data,
                type,
                title: arg,
                content: source,
                implements: list(data.implements),
                tags: list(data.tags),
              }),
              docname,
              lineno,
              is_import: false,
              implements_back: [],
            };
            add(need);
            const description = render(source, start, indent, need);
            if (html)
              parts.push(
                '<article id="' +
                  escape(need.id) +
                  '"><h2>' +
                  escape(type + " · " + arg) +
                  "</h2><small>" +
                  escape(need.id) +
                  "</small>" +
                  description +
                  "</article>",
              );
          } else if (type === "code-block") {
            if (/\s/u.test(arg))
              throw new DocumentError(where + "code-block 仅允许一个语言参数");
            if (collectBdd && configuration.workflow.bdd && arg === "gherkin") {
              if (parent?.type !== "design")
                throw new DocumentError(
                  where + "gherkin 代码块必须位于 design 节点",
                );
              if (!source) throw new DocumentError(where + "空 Gherkin 代码块");
              const locations = values.map((line, i) => ({
                line: start + i + 1,
                column: line.length ? indent + 1 : 1,
              }));
              locations.push({ line: start + values.length + 1, column: 1 });
              blocks.push({
                fileRelativePath,
                needId: parent.id,
                blockIndex: blocks.length,
                startLine: lineno,
                startColumn: 1,
                endLine: start + values.length,
                endColumn: indent + values.at(-1)!.length + 1,
                lines: locations,
                source,
              });
            }
            if (html)
              parts.push("<pre><code>" + escape(source) + "</code></pre>");
          } else if (type === "needimport") {
            if (!arg) throw new DocumentError(where + "缺少导入名称");
            const document = importSchema.parse(imports());
            const version = document.versions[document.current_version];
            if (!version) throw new DocumentError(where + "需求导入版本不存在");
            for (const [id, need] of Object.entries(version.needs)) {
              if (need.id !== id)
                throw new DocumentError(where + "导入 ID 与键不一致 " + id);
              add({
                ...need,
                is_import: true,
                docname,
                lineno,
                implements_back: [],
              });
              if (html)
                parts.push(
                  '<details id="' +
                    escape(id) +
                    '"><summary>' +
                    escape(need.title) +
                    "</summary><pre>" +
                    escape(need.content) +
                    "</pre></details>",
                );
            }
            for (const [id, value] of Object.entries(document.anchors))
              anchors.set(id, value);
          } else if (type === "toctree") {
            for (const entry of values.filter(Boolean)) {
              const target = posix.join(posix.dirname(docname), entry);
              if (!documents.has(target)) {
                if (target.startsWith("../") || posix.isAbsolute(target))
                  throw new DocumentError(where + "导航路径越界 " + target);
                documents.add(target);
                scheduled.push(posix.join("requirements", target + ".rst"));
              }
              if (html)
                parts.push(
                  '<a href="' +
                    escape(entry) +
                    '.html">' +
                    escape(entry) +
                    "</a><br/>",
                );
            }
          } else if (type === "note") {
            parts.push(
              "<aside>" + render(source, start, indent, parent) + "</aside>",
            );
          } else if (type === "needtable") parts.push("<!--needtable-->");
          else throw new DocumentError(where + "未知指令 " + type);
        }
        return parts.join("\n");
      }
      const result = render(lines.join("\n"), 0, 0);
      if (html) pages.set(docname, result);
    }
    for (const [id, value] of anchors) {
      const design = needs.get(id);
      if (design?.type !== "design")
        throw new DocumentError("绑定目标不是同一需求图中的有效 design：" + id);
      design.anchors = value;
    }
    for (const need of needs.values())
      for (const id of need.implements) {
        const target = needs.get(id);
        if (!target)
          throw new DocumentError(
            need.docname + ":" + need.lineno + " 关联目标不存在 " + id,
          );
        target.implements_back.push(need.id);
      }
    return { needs, blocks, pages };
  }

  static async graph(
    repositoryFullPath: string,
    projectFullPath: string,
    sourceRelativePath: string,
    slotFullPath: string,
    html = false,
    collectBdd = true,
  ): Promise<RequirementsGraphBuild> {
    const outputFullPath = join(slotFullPath, "graph/output");
    const needsJsonFullPath = join(outputFullPath, "needs.json");
    const gherkinJsonFullPath = join(slotFullPath, "graph/gherkin.json");
    const files = RequirementsConfig.files(
      join(projectFullPath, "requirements"),
    ).map((f) => posix.join("requirements", f));
    if (!files.length) throw new DocumentError("配置范围内没有需求文档");
    try {
      const { needs, blocks, pages } = this.read(
        repositoryFullPath,
        projectFullPath,
        sourceRelativePath,
        files,
        html,
        collectBdd,
      );
      await mkdir(outputFullPath, { recursive: true });
      await writeFile(
        needsJsonFullPath,
        JSON.stringify({
          current_version: "1",
          versions: { "1": { needs: Object.fromEntries(needs) } },
        }),
      );
      await writeFile(gherkinJsonFullPath, JSON.stringify({ blocks }));
      for (const [docname, body] of pages) {
        const fullPath = join(outputFullPath, docname + ".html");
        await mkdir(dirname(fullPath), { recursive: true });
        const table = (): string =>
          "<table>" +
          Array.from(
            needs.values(),
            (n) =>
              "<tr><td>" +
              escape(n.type) +
              '</td><td><a href="' +
              escape(posix.relative(posix.dirname(docname), n.docname)) +
              ".html#" +
              escape(n.id) +
              '">' +
              escape(n.title) +
              "</a></td><td>" +
              escape(n.status ?? "") +
              "</td><td>" +
              escape(n.implements.join(", ")) +
              "</td></tr>",
          ).join("") +
          "</table>";
        await writeFile(
          fullPath,
          '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>' +
            escape(docname) +
            "</title><style>body{max-width:72rem;margin:3rem auto;padding:1rem;font:16px/1.7 system-ui}article{border-top:1px solid #bbb}p,pre{white-space:pre-wrap}pre,aside{background:#f1f5f9;padding:1rem}td{vertical-align:top}body{overflow-wrap:anywhere}a{color:#056594}</style></head><body>" +
            body.replace("<!--needtable-->", table) +
            "</body></html>",
        );
      }
      return {
        documents: Array.from(pages.keys(), (name) =>
          join(outputFullPath, name + ".html"),
        ),
        code: 0,
        needsJsonFullPath,
        gherkinJsonFullPath,
      };
    } catch (error) {
      if (!(error instanceof DocumentError)) throw error;
      console.error(error.message);
      return { documents: [], code: 1, needsJsonFullPath, gherkinJsonFullPath };
    }
  }
}
