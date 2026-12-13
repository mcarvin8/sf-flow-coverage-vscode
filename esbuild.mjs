// Bundles the extension and its dependencies into dist/extension.js, so the package ships a few files instead of
// thousands from node_modules. Salesforce bundles its own VS Code extensions, @salesforce/core included, the same way.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });

// sf-flow-coverage reads its own package.json through import.meta.url, which a CommonJS bundle doesn't have.
// Point it at a copy of that file, kept where it would be relative to the plugin's lib/core folder.
mkdirSync('dist/sf-flow-coverage', { recursive: true });
cpSync('node_modules/sf-flow-coverage/package.json', 'dist/sf-flow-coverage/package.json');

await build({
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.js',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['vscode'],
  minify: true,
  keepNames: true,
  sourcemap: true,
  logLevel: 'warning',
  banner: {
    js: "var __flowcovImportMetaUrl = require('node:url').pathToFileURL(require('node:path').join(__dirname, 'sf-flow-coverage', 'lib', 'core', 'index.js')).href;",
  },
  define: {
    'import.meta.url': '__flowcovImportMetaUrl',
    // @salesforce/core writes its log file through a pino worker thread, which loads files by path that a bundle
    // doesn't have. Without the log file, it logs to memory instead.
    'process.env.SF_DISABLE_LOG_FILE': "'true'",
  },
});

mkdirSync('media', { recursive: true });
cpSync('node_modules/mermaid/dist/mermaid.min.js', 'media/mermaid.min.js');
