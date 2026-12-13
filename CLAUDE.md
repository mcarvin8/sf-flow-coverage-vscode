# sf-flow-coverage-vscode

VS Code extension for Apex developers writing tests that cover Salesforce Flows. Above each `@IsTest` method it shows the Flows the method runs, and opens a Flow's diagram beside the test with each element marked as run by this test, only by other tests, or by none. It reads coverage with the sf-flow-coverage package (github.com/mcarvin8/sf-flow-coverage): `OrgCoverageSource.getTestMethodCoverage`, `getFlowCoverage`, `getFlowDiagramGraph`, and `testCoverageDiagram`.

- Logic in `src/core` (finding test methods in Apex, caching coverage, lens text, the diagram page), unit-tested without VS Code. `src/org.ts` connects to the org with `@salesforce/core`. `src/extension.ts` is only VS Code glue: CodeLens, commands, the webview.
- Never compute coverage here. Every number comes from sf-flow-coverage; add what's missing to the plugin's API first and release it.
- sf-flow-coverage is ESM-only and this extension is CommonJS: import its values with `await import('sf-flow-coverage')` and its types with `with { 'resolution-mode': 'import' }`. Keep `@salesforce/core` at the version sf-flow-coverage uses, so there's one copy.
- `esbuild.mjs` bundles `src/extension.ts` and every dependency into `dist/extension.js` (CommonJS); `tsc` only type-checks. The package ships no `node_modules`. Two settings keep `@salesforce/core` and sf-flow-coverage working in the bundle, as in Salesforce's own bundled extensions: `SF_DISABLE_LOG_FILE` is defined as `'true'`, so core's logger doesn't start pino's file-writing worker thread (which loads files by path the bundle doesn't have), and `import.meta.url` points at `dist/sf-flow-coverage/package.json`, a copy sf-flow-coverage reads for its version. After changing either dependency, check a real org connection from the bundle (F5, open an Apex test class).
- Tooling: npm, TypeScript (type-checking), esbuild (bundling to `dist/`), Biome, Vitest (100% coverage of `src/core`, 95% threshold), husky + commitlint, release-please. Package with `vsce`.
- Never add Claude/AI attribution (Co-Authored-By trailers, "Generated with Claude Code") to commits or PRs.

Commits follow Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `ci:`, `chore:`); release-please uses them to version releases. Never pass `--no-verify`.

Verify with `npm run lint`, `npm run build`, `npm test`, and `npx vsce package`. Try it with F5 ("Run Extension"), which opens a VS Code window with the extension loaded.
