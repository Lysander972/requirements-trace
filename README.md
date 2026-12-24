# @lilysandros/requirements-trace

A TypeScript CLI and library for Git-backed requirements, scoped review and executable specifications. Requires Node.js 24.11 or later and Git. RST is parsed with tree-sitter-rst. The parser and tree-sitter ship native prebuilds for Windows, macOS and Linux x64 and arm64.

## Try the example

Install with `npm install --save-dev @lilysandros/requirements-trace`. In an empty Git repository, copy the included `example/requirements` directory to the repository root. Commit the example before using review commands. Ignore `_build/`.

```sh
npx requirements-trace check
npx requirements-trace build local
npx requirements-trace context --id 44444444-4444-4444-8444-444444444444
npx requirements-trace impact --id 11111111-1111-4111-8111-111111111111
npx requirements-trace bdd lint
npx requirements-trace bdd run
npx requirements-trace debt status
npx requirements-trace verify HEAD
```

Run from the repository root. Build writes HTML and needs.json under `_build/requirements/local/graph/output/`. Use separate build names for concurrent runs. Use `verify` for the working tree, `verify index` for staged content and `verify --strict` to include existing debt. Normal verification compares individual obligations against HEAD. Use `--base <commit>` to add another baseline. Diff delegates to Git.

## Authoring and integration

The example includes the workflow, scoring criteria, bindings and Chinese Gherkin steps. Keep IDs stable. UUID v4 is the default and is required for review. With audit off, RST projects can set `needs.id_regex` to retain existing IDs for build, check, context and impact. An RST-only project can omit bindings.json. The one-active-interpretation rule applies when the workflow declares a trace from interpretation to source via implements. Use the six configured RST directives from source through verification, and point each downstream item at its immediate upstream items with `:implements:`. The supported document subset includes toctree, note, code-block, needimport and needtable. Use a single needimport for the generated source data. The HTML view presents author text, code, navigation and a linked requirements index. The JSON graph preserves the original content and both edge directions.

Keep TypeScript selectors in `versions.2.designs` in bindings.json. Run `slices src/file.ts` to list available declarations. Use `withProject(host, () => RequirementsCli.run(root, args))` to supply the project glossary validator and scenario executor. Each invocation has its own asynchronous scope. The standalone CLI loads the named export `register` from `requirements/steps.mjs` for executable scenarios. Use only trusted projects when executing their steps.

## Architecture and code alignment

Put a LikeC4 project in `tools/**/*.c4`, with one `model.c4`. The package loads the model, TypeScript sources, and requirements from the same Git snapshot. A requirements-only project can omit the model. Run `requirements-trace architecture` for file ownership, symbol roles, real TypeScript dependencies and declared dependency edges. The dependency check uses the root tsconfig.json. Declare shared files such as package.json in the root system’s `files` and `publicFiles` to allow imports from source containers. Standalone declaration bundles retain file ownership. The dependency scan starts from implementation modules and follows their type imports. The library exports the same checks from `@lilysandros/requirements-trace/CheckArchitecture`.

For dependency diagnostics, import `ArchitectureReachability` from `@lilysandros/requirements-trace/ArchitectureReachability`. Call `connect(source, target)` for each edge and `predecessors(entries)` once per set of entry points. Use `ArchitectureReachability.path(previous, target)` for a reachable target.

Mark the root system with `checks 'selfcheck'` and its sourcePath. Use files and sourcePath on source containers, and specPath with files on documentation containers under requirements/sources. Link each source container to its specification. Use `coverage` to inspect ownership and `slices tools/architecture/model.c4` to list projection targets.

For a design UUID, use an array of bindings in `versions.2.designs`. For example:

```json
[
  {"kind":"architecture","element":"app.math"},
  {"kind":"architecture","element":"relation::app.math->app.contract"},
  {"kind":"typescript","relativePath":"tools/math.ts","selector":"MathService/add"}
]
```

The matching LikeC4 method declaration is `methods ['tools/math.ts#MathService.add']`. The review projection includes the selected declaration and architecture text. Missing code, incorrect roles and dangling anchors fail even with audit and BDD disabled.

## Workflow switches

Set these options in the existing `[workflow]` section of `requirements/ubproject.toml`.

```toml
[workflow]
audit = "on"
bdd = true
require_all_staged = false
```

| audit | Behavior |
| --- | --- |
| `"off"` | Skip scoring, receipts, ticket issuance and proof cleanup. No quality file is needed. |
| `"on"` | Enable review and report findings under `audit.findings` in `debt status`. Review findings do not fail verification. |
| `"required"` | Enforce review debt against Git. Strict verification checks every item. |

The boolean `bdd` controls extraction, lint, coverage and execution independently. When false, Gherkin stays visible as code in HTML and `bdd lint` and `bdd run` report a skip. Graph integrity and structural debt checks remain active in every mode. Explicit Git targets use their own configuration. Snapshots without switches retain the original required audit and enabled BDD. Remove the old unused `quality.enabled` field when updating your configuration.

The boolean `require_all_staged` controls the commit gate and `verify index`. It defaults to true. When enabled, unstaged edits, deletions and untracked files in the LikeC4 guarded paths block the gate. Projects without a model check `requirements/`. When disabled, drafts can stay in the working tree. Git supplies the staged configuration, architecture, code and review inputs. Changing the index during verification still fails. Stage the configuration change for it to take effect.

## Review

Stage author files first. Run `review status --pending`, then `review audit --id <uuid>` for each item or repeat the id option for a batch. Read the full documents, direct upstream relationships, design projections and criteria. Serialize the array of ticket IDs, tokens and assessed verdicts using the returned verdict_schema. Send it directly to `review record --stdin`. Each token is single use. The private SQLite store belongs to the worktree. Stage the resulting verdicts and receipts in `requirements/.pharaoh/` with the reviewed files. Run `verify index` before committing.

Use `review publish` to resume an interrupted local proof write. Use `review reconcile` to inherit matching proofs from direct Git inputs. Review and default verification remove orphan proof files in the working tree. Use `debt status` for read-only inspection.

## Development

Install with npm ci. Run npm run build and npm test. The test suite uses temporary Git repositories and the compiled package entry point.

## Publishing

Each push to main builds and tests the package on GitHub Actions. Set a new version in package.json and package-lock.json with `npm version patch --no-git-tag-version` (or select a minor or major release). The publish job releases the tested archive through npm trusted publishing and checks its SHA-512 integrity. Published versions are skipped. Re-run the workflow on main to resume an interrupted release.

The trusted publisher is `Lysander972/requirements-trace`, workflow `publish.yml`, with publish permission. No npm token is needed.

MIT
