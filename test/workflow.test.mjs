import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  cpSync,
  rmSync,
} from "node:fs";
import { parse, stringify } from "smol-toml";
import { resolve, join } from "node:path";
import { RequirementsBuilder, RequirementsGraphReader } from "../dist/index.js";
import { ArchitectureReachability } from "../dist/ArchitectureReachability.js";

test("multiple entries retain shortest paths through cycles", () => {
  const graph = new ArchitectureReachability();
  graph.connect("entry", "relay");
  graph.connect("relay", "cli");
  graph.connect("cli", "relay");
  graph.connect("second", "cli");
  graph.connect("cli", "native");
  const seeds = new Set(["entry", "second"]);
  const previous = graph.predecessors(seeds);
  assert.deepEqual(
    [...graph.expand(seeds)],
    ["entry", "second", "relay", "cli", "native"],
  );
  assert.deepEqual(ArchitectureReachability.path(previous, "native"), [
    "second",
    "cli",
    "native",
  ]);
  assert.deepEqual(ArchitectureReachability.path(previous, "entry"), ["entry"]);
  assert.throws(
    () => ArchitectureReachability.path(previous, "missing"),
    /missing/,
  );
});

const sourceId = "11111111-1111-4111-8111-111111111111";
const designId = "44444444-4444-4444-8444-444444444444";
function fixture(t) {
  mkdirSync("_build", { recursive: true });
  const cwd = mkdtempSync(resolve("_build/trace-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  cpSync("example/requirements", join(cwd, "requirements"), {
    recursive: true,
  });
  const git = (...args) =>
    execFileSync("git", args, { cwd, windowsHide: true });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("add", "requirements");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-qm",
    "fixture",
  );
  function cli(args, input, success = true) {
    const r = spawnSync(
      process.execPath,
      [resolve("dist/main.js"), ...args.split(" ")],
      { cwd, input, encoding: "utf8", windowsHide: true },
    );
    if (success) assert.equal(r.status, 0, r.stderr + r.stdout);
    else assert.notEqual(r.status, 0, r.stdout);
    return r;
  }
  const file = join(cwd, "requirements/index.rst");
  const settings = join(cwd, "requirements/ubproject.toml");
  const configure = (audit, bdd) => {
    const doc = parse(readFileSync(settings, "utf8"));
    doc.workflow.audit = audit;
    doc.workflow.bdd = bdd;
    writeFileSync(settings, stringify(doc));
  };
  return {
    cwd,
    git,
    cli,
    file,
    configure,
    settings,
    text: readFileSync(file, "utf8"),
  };
}
test("RST projects use their ID pattern and declared relationships without bindings", (t) => {
  const { cwd, cli, file, settings, git } = fixture(t);
  const doc = parse(readFileSync(settings, "utf8"));
  doc.workflow.audit = "off";
  doc.workflow.bdd = false;
  delete doc.workflow.stages;
  doc.needs.id_regex = "^[a-z][a-z-]+$";
  writeFileSync(settings, stringify(doc));
  rmSync(join(cwd, "requirements/bindings.json"));
  const text = [
    ".. source:: Goal",
    "   :id: game-entry",
    "   :status: approved",
    "",
    ".. interpretation:: Scope",
    "   :id: game-scope",
    "   :status: active",
    "   :implements: game-entry",
    "",
  ].join("\n");
  writeFileSync(file, text);
  git("add", "requirements");
  cli("check");
  cli("build local");
  cli("context --id game-scope");
  cli("impact --id game-entry");
  cli("verify index");
  writeFileSync(file, text.replace("game-scope", "BAD"));
  assert.match(cli("check", undefined, false).stderr, /无效的需求类型或 ID/);
  writeFileSync(
    file,
    text.replace("implements: game-entry", "implements: missing"),
  );
  assert.match(cli("check", undefined, false).stderr, /关联目标不存在/);
});

test("graph, reverse links, execution and Git input isolation", (t) => {
  const { cwd, cli, text, file, git } = fixture(t);
  cli("check");
  cli("build sample");
  const graph = RequirementsGraphReader.load(
    join(cwd, "_build/requirements/sample/graph/output/needs.json"),
  );
  assert.equal(graph.ids().length, 6);
  assert.deepEqual(graph.need(sourceId).implementsBack, [
    "22222222-2222-4222-8222-222222222222",
  ]);
  assert.equal(graph.need(sourceId).content, "1. 返回两个整数之和。");
  cli("bdd run");
  cli("verify HEAD");
  cli("debt status");
  writeFileSync(file, text.replace("结果为 5", "结果为 6"));
  assert.match(cli("bdd run", undefined, false).stderr, /index.rst:/);
  writeFileSync(file, text.replace("zh-CN", "en"));
  git("add", "requirements");
  cli("bdd lint HEAD");
  assert.match(cli("bdd lint index", undefined, false).stderr, /zh-CN/);
  cli("verify", undefined, false);
});
test("review from the index, atomic record, replay and invalidation", (t) => {
  const { cli, git, file, text } = fixture(t);
  writeFileSync(file, text.replace("两个整数", "三个整数"));
  const batch = JSON.parse(cli("review audit --id " + sourceId).stdout);
  assert.equal(batch.documents[sourceId].body.trim(), "1. 返回两个整数之和。");
  const { ticket } = batch.reviews[0];
  const input = JSON.stringify([
    {
      ...ticket,
      verdict: {
        axes: {
          parent_fit: { score: 5, reason: "来源指定两个整数。" },
          reasoning: { score: 5, reason: "相加的两个输入和求和目标明确。" },
          evidence: { score: 5, reason: "暂存正文明确要求返回和。" },
        },
      },
    },
  ]);
  cli("review record --stdin", input);
  cli("review record --stdin", input, false);
  git("add", "requirements/.pharaoh");
  const pending = () =>
    JSON.parse(cli("review status --pending").stdout).some(
      (x) => x.id === sourceId,
    );
  assert.equal(pending(), false);
  git("add", "requirements/index.rst");
  assert.equal(pending(), true);
});
test("nested directives preserve line offsets and literal examples stay inert", (t) => {
  const { cwd, file } = fixture(t);
  const doc = [
    ".. note::",
    "",
    "   .. design:: 嵌套",
    "      :id: " + designId,
    "",
    "      .. code-block:: gherkin",
    "",
    "         # language: zh-CN",
    "         功能: 示例",
    "",
    "      .. code-block:: text",
    "",
    "         .. code-block:: gherkin",
  ].join("\r\n");
  const read = () =>
    RequirementsBuilder.read(cwd, cwd, "unused", ["requirements/index.rst"]);
  writeFileSync(file, doc);
  const result = read();
  assert.equal(result.blocks.length, 1);
  assert.deepEqual(result.blocks[0].lines[0], { line: 8, column: 10 });
  assert.equal(result.blocks[0].needId, designId);
  writeFileSync(file, doc + "\r\n\r\n" + doc);
  assert.throws(read, /重复需求/);
  writeFileSync(file, ".. code-block:: gherkin\n\n   bad");
  assert.throws(read, /design/);
  writeFileSync(
    file,
    ".. design:: 未找到上游\n   :id: " +
      designId +
      "\n   :implements: " +
      sourceId +
      "\n\n   示例",
  );
  assert.throws(read, /关联目标不存在/);
});

test("paragraph boundaries preserve author indentation and HTML escapes input", async (t) => {
  const { cwd, text, file, cli } = fixture(t);
  writeFileSync(
    file,
    text.replace("   对两个整数", "    <em>保留缩进</em> 对两个整数"),
  );
  cli("build sample");
  const output = join(cwd, "_build/requirements/sample/graph/output");
  const graph = RequirementsGraphReader.load(join(output, "needs.json"));
  assert.equal(
    graph.ofType("interpretation")[0].content,
    " <em>保留缩进</em> 对两个整数执行加法并返回数值结果。",
  );
  assert.match(
    readFileSync(join(output, "index.html"), "utf8"),
    /&lt;em&gt;保留缩进/,
  );
  cli("context --id " + designId);
  cli("impact --id " + sourceId);
});

for (const audit of ["off", "on", "required"])
  for (const bdd of [false, true]) {
    test("verify with audit=" + audit + " bdd=" + bdd, (t) => {
      const { cwd, file, text, configure, cli } = fixture(t);
      configure(audit, bdd);
      writeFileSync(file, text.replace("返回两个整数之和", "求出两个整数之和"));
      const r = cli("verify", undefined, audit !== "required");
      if (audit === "on") assert.match(r.stderr, /审计提示/);
      if (audit === "required") assert.match(r.stderr, /receipt/);
      if (audit === "off") assert.doesNotMatch(r.stderr, /审计提示|receipt/);
      const report = JSON.parse(
        cli("debt status", undefined, audit !== "required").stdout,
      );
      assert.equal(report.audit.mode, audit);
      assert.equal(report.audit.findings.length, audit === "on" ? 6 : 0);
      assert.equal(report.bdd?.coverage ?? null, bdd ? "1/1 个设计" : null);
      assert.equal(report.added.length, audit === "required" ? 1 : 0);
      writeFileSync(file, text.replace("结果为 5", "结果为 6"));
      const run = cli("bdd run --design " + designId, undefined, !bdd);
      if (bdd) assert.match(run.stderr, /index.rst:/);
      else assert.match(run.stdout, /BDD 已关闭/);
      writeFileSync(file, text.replace("zh-CN", "en"));
      cli("check", undefined, !bdd);
      if (audit !== "required") cli("verify --strict", undefined, !bdd);
    });
  }
test("audit off skips files, issuance, pruning and hooks without disabling graph validation", (t) => {
  const { cwd, configure, settings, file, text, cli, git } = fixture(t);
  configure("off", false);
  const document = parse(readFileSync(settings, "utf8"));
  delete document.quality;
  writeFileSync(settings, stringify(document));
  rmSync(join(cwd, "requirements/quality.toml"));
  const receipts = join(cwd, "requirements/.pharaoh/receipts");
  mkdirSync(receipts, { recursive: true });
  const invalid = join(receipts, sourceId + ".json");
  writeFileSync(invalid, "unread");
  git("add", "requirements");
  cli("verify index");
  cli("verify --strict");
  cli("rewrite-start");
  cli("review reconcile --rewrite");
  assert.deepEqual(JSON.parse(cli("review status --pending").stdout), []);
  assert.match(
    cli("review audit --id " + sourceId, undefined, false).stderr,
    /审计已关闭/,
  );
  assert.match(cli("review record --stdin", "bad", false).stderr, /审计已关闭/);
  assert.equal(existsSync(join(cwd, ".git/requirements-review.sqlite")), false);
  assert.equal(readFileSync(invalid, "utf8"), "unread");
  writeFileSync(
    file,
    text.replace("   :implements: " + sourceId, "   :implements: " + designId),
  );
  assert.match(
    cli("check", undefined, false).stderr,
    /one-active-interpretation/,
  );
});
test("snapshot modes are independent and optional audit still issues tickets", (t) => {
  const { cli, configure, file, text, git } = fixture(t);
  configure("on", false);
  writeFileSync(file, text.replace("zh-CN", "en"));
  git("add", "requirements");
  configure("required", true);
  assert.equal(
    JSON.parse(cli("review audit --id " + sourceId).stdout).reviews[0].ticket
      .id,
    sourceId,
  );
  cli("verify index");
  cli("verify --strict index");
  cli("verify HEAD");
  cli("verify HEAD --strict", undefined, false);
  cli("verify", undefined, false);
  cli("bdd lint", undefined, false);
  cli("bdd lint index");
});
test("verify index enforces the staged policy for partial edits and untracked files", (t) => {
  const { cwd, settings, file, cli, git, text } = fixture(t);
  const config = parse(readFileSync(settings, "utf8"));
  const draft = join(cwd, "requirements/draft.rst");
  const setPolicy = (value) => {
    config.workflow.require_all_staged = value;
    writeFileSync(settings, stringify(config));
  };
  setPolicy(true);
  git("add", "requirements/ubproject.toml");
  writeFileSync(file, text.replace("两个整数", "三个整数"));
  writeFileSync(draft, "Draft");
  const rejected = () => cli("verify index", undefined, false).stderr;
  const diagnostic = rejected();
  assert.match(diagnostic, /治理输入尚未全部暂存/);
  assert.match(diagnostic, /requirements\/index.rst/);
  assert.match(diagnostic, /requirements\/draft.rst/);
  setPolicy(false);
  assert.match(rejected(), /治理输入尚未全部暂存/);
  git("add", "requirements/ubproject.toml");
  setPolicy(true);
  const index = git("write-tree");
  cli("verify index");
  const batch = JSON.parse(cli("review audit --id " + sourceId).stdout);
  assert.equal(batch.documents[sourceId].body.trim(), "1. 返回两个整数之和。");
  assert.deepEqual(git("write-tree"), index);
  assert.equal(readFileSync(draft, "utf8"), "Draft");
  writeFileSync(file, text.replace("zh-CN", "en"));
  git("add", "requirements/index.rst");
  writeFileSync(file, text);
  assert.match(rejected(), /zh-CN/);
  cli("verify HEAD");
  setPolicy("false");
  assert.match(cli("check", undefined, false).stderr, /require_all_staged/);
  delete config.workflow.require_all_staged;
  writeFileSync(settings, stringify(config));
  git("add", "requirements/ubproject.toml");
  assert.match(rejected(), /治理输入尚未全部暂存/);
});

test("switches do not exempt structural debt or accept unknown settings", (t) => {
  const { cli, configure, file, text } = fixture(t);
  for (const mode of ["on", "off"]) {
    configure(mode, false);
    writeFileSync(
      file,
      text.replace(
        ".. verification:: 结果断言",
        ".. implementation:: 结果断言",
      ),
    );
    assert.match(cli("verify", undefined, false).stderr, /trace_/);
  }
  configure("sometimes", true);
  assert.match(cli("check", undefined, false).stderr, /audit/);
  configure("off", "false");
  assert.match(cli("check", undefined, false).stderr, /bdd/);
});
test("switching BDD off ignores invalid dialect in the comparison tree", (t) => {
  const { cli, configure, file, text, git } = fixture(t);
  writeFileSync(file, text.replace("zh-CN", "en"));
  git("add", "requirements");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-qm",
    "old dialect",
  );
  configure("on", false);
  cli("verify");
  assert.equal(JSON.parse(cli("debt status").stdout).bdd, null);
  cli("bdd lint HEAD", undefined, false);
});

test("on warns for broken proofs and stale opinions, required blocks, off ignores them", (t) => {
  const { cwd, configure, git, cli } = fixture(t);
  const receipts = join(cwd, "requirements/.pharaoh/receipts");
  mkdirSync(receipts, { recursive: true });
  writeFileSync(join(receipts, sourceId + ".json"), "{");
  configure("on", false);
  assert.match(cli("verify").stderr, /审计提示/);
  configure("required", false);
  cli("verify", undefined, false);
  configure("off", false);
  cli("verify");
});

test("architecture compares actual imports and ownership with declared edges", (t) => {
  const { cwd, cli } = fixture(t);
  for (const name of ["alpha", "beta", "architecture"])
    mkdirSync(join(cwd, "tools", name), { recursive: true });
  writeFileSync(
    join(cwd, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        moduleResolution: "NodeNext",
        allowImportingTsExtensions: true,
        noEmit: true,
      },
    }),
  );
  writeFileSync(join(cwd, ".gitignore"), "_build/\n");
  writeFileSync(
    join(cwd, "tools/architecture/model.c4"),
    `specification {
 element system
 element container
 tag tool
 tag doc
}
model {
 app = system 'App' {
   #tool description 'Calculator'
   metadata { checks 'selfcheck' sourcePath 'tools' publicFiles ['tsconfig.json'] files ['tools/architecture/model.c4', 'tsconfig.json', '.gitignore'] }
   alpha = container 'Caller' {
     #tool description 'Call addition'
     metadata { sourcePath 'tools/alpha' files ['tools/alpha/*.ts'] }
   }
   beta = container 'Math' {
     #tool description 'Addition'
     metadata { sourcePath 'tools/beta' files ['tools/beta/*.ts'] }
   }
   docs = container 'Requirements' {
     #doc description 'Specifications'
     metadata { specPath 'requirements' files ['requirements/'] }
   }
 }
 app.alpha -> app.beta
}`,
  );
  writeFileSync(
    join(cwd, "tools/alpha/library.d.ts"),
    "declare module 'example' { export const value: number }",
  );
  writeFileSync(
    join(cwd, "tools/alpha/index.d.ts"),
    '/// <reference path="./library.d.ts" />\nexport * from "example"',
  );
  const caller = join(cwd, "tools/alpha/use.ts");
  writeFileSync(
    caller,
    "import '../../tsconfig.json'; import {add} from '../beta/math.ts'; export const sum=add(1,2);",
  );
  writeFileSync(
    join(cwd, "tools/beta/math.ts"),
    "export function add(a:number,b:number){return a+b}",
  );
  cli("architecture");
  writeFileSync(caller, "import '../../.gitignore'; export const sum=3;");
  const invalid = cli("architecture", undefined, false).stderr;
  assert.match(invalid, /app.alpha-outside-system/);
  assert.match(invalid, /app.alpha->app.beta: 声明依赖边缺少真实代码依赖/);
  writeFileSync(join(cwd, "unowned.ts"), "export const n=1;");
  assert.match(
    cli("architecture", undefined, false).stderr,
    /unowned.ts: 未在架构模型中登记/,
  );
});

test("LikeC4 relations and code declarations share the reviewed Git snapshot", (t) => {
  const { cwd, cli, git, configure } = fixture(t);
  const bindings = join(cwd, "requirements/bindings.json");
  const data = JSON.parse(readFileSync(bindings, "utf8"));
  const refs = (data.versions["2"].designs[designId] = [
    { kind: "architecture", element: "app.math" },
    { kind: "architecture", element: "relation::app.math->app.contract" },
    {
      kind: "typescript",
      relativePath: "tools/math.ts",
      selector: "MathService/add",
    },
  ]);
  writeFileSync(bindings, JSON.stringify(data));
  mkdirSync(join(cwd, "tools/architecture"), { recursive: true });
  mkdirSync(join(cwd, "requirements/sources/math"), { recursive: true });
  writeFileSync(join(cwd, "requirements/sources/math/spec.md"), "# Sum\n");
  const model = join(cwd, "tools/architecture/model.c4");
  const code = join(cwd, "tools/math.ts");
  const source =
    "export class MathService { public add(a:number,b:number):number { return a+b } }";
  writeFileSync(code, source);
  writeFileSync(
    model,
    `specification {
 element system
 element container
 tag tool
 tag doc
}
model {
 app = system 'Calculator' {
   description 'Arithmetic'
   metadata { checks 'selfcheck' sourcePath 'tools' }
   math = container 'Math' {
     #tool description 'Integer addition'
     metadata { sourcePath 'tools' files ['tools/*.ts'] methods ['tools/math.ts#MathService.add'] }
   }
   contract = container 'Contract' {
     #doc description 'Math requirements'
     metadata { specPath 'requirements/sources/math' files ['requirements/sources/math/spec.md'] }
   }
 }
 app.math -> app.contract 'implements addition'
}`,
  );
  git("add", "tools", "requirements");
  cli("check");
  const coverage = JSON.parse(cli("coverage").stdout);
  assert.deepEqual(
    coverage.subjects.find((item) => item.relativePath === "tools/math.ts")
      .domains,
    ["requirements/sources/math/spec.md"],
  );
  writeFileSync(code, source.replace("public", "private"));
  assert.match(cli("check", undefined, false).stderr, /声明类别不符/);
  const review = JSON.parse(cli("review audit --id " + designId).stdout);
  assert.match(review.projections[designId], /Integer addition/);
  assert.match(review.projections[designId], /implements addition/);
  assert.match(review.projections[designId], /public add/);
  assert.doesNotMatch(review.projections[designId], /return a\+b/);
  configure("off", false);
  writeFileSync(code, source.replace("add", "subtract"));
  assert.match(cli("verify", undefined, false).stderr, /代码对应不存在/);
  writeFileSync(code, source);
  refs[1].element = "relation::app.contract->app.math";
  writeFileSync(bindings, JSON.stringify(data));
  assert.match(cli("check", undefined, false).stderr, /架构锚定目标不存在/);
  refs[1].element = "relation::app.math->app.contract";
  refs[2].selector = "MathService/subtract";
  writeFileSync(bindings, JSON.stringify(data));
  assert.match(cli("check", undefined, false).stderr, /切片不存在/);
});
test("with BDD enabled a failing step blocks advisory verification", (t) => {
  const { file, text, configure, cli } = fixture(t);
  configure("on", true);
  writeFileSync(file, text.replace("结果为 5", "结果为 6"));
  assert.match(cli("verify", undefined, false).stderr, /index.rst:/);
  configure("on", false);
  cli("verify");
});
