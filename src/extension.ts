import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { findTestClass } from './core/apexTests.js';
import { type CoverageApi, TestCoverageCache } from './core/coverage.js';
import { diagramHtml } from './core/diagramHtml.js';
import { classLens, methodLenses } from './core/lenses.js';
import { coverageApi, drawDiagram, targetOrg } from './org.js';

const NAME = 'SF Flow Coverage';

let output: vscode.OutputChannel;
/** One reader per workspace folder, made on first use and dropped on refresh or a settings change. */
const caches = new Map<string, { org: string; cache: TestCoverageCache }>();
const lensesChanged = new vscode.EventEmitter<void>();

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel(NAME);
  context.subscriptions.push(
    output,
    lensesChanged,
    vscode.languages.registerCodeLensProvider(
      [{ language: 'apex' }, { scheme: 'file', pattern: '**/*.cls' }],
      new FlowCoverageLenses(),
    ),
    vscode.commands.registerCommand('sfFlowCoverage.refresh', refresh),
    vscode.commands.registerCommand('sfFlowCoverage.showDiagram', (folder: string, ...ref: [string, string, string]) =>
      showDiagram(context, folder, ...ref),
    ),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('sfFlowCoverage')) refresh();
    }),
  );
}

function refresh(): void {
  caches.clear();
  lensesChanged.fire();
}

async function cacheFor(folder: vscode.WorkspaceFolder): Promise<{ org: string; cache: TestCoverageCache }> {
  const key = folder.uri.toString();
  const existing = caches.get(key);
  if (existing) return existing;
  const setting = vscode.workspace.getConfiguration('sfFlowCoverage', folder).get<string>('targetOrg');
  const org = await targetOrg(folder.uri.fsPath, setting);
  if (!org)
    throw new Error(
      'No org to read coverage from. Set a default org (sf config set target-org) or the sfFlowCoverage.targetOrg setting.',
    );
  let api: Promise<CoverageApi> | undefined;
  const cache = new TestCoverageCache(() => {
    api ??= coverageApi(org);
    api.catch(() => {
      api = undefined;
    });
    return api;
  }, drawDiagram);
  const entry = { org, cache };
  caches.set(key, entry);
  return entry;
}

class FlowCoverageLenses implements vscode.CodeLensProvider {
  public readonly onDidChangeCodeLenses = lensesChanged.event;

  public async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    const testClass = findTestClass(document.getText());
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!testClass || testClass.methods.length === 0 || !folder) return [];
    const at = (line: number) => new vscode.Range(line, 0, line, 0);
    let org: string;
    let methods: Awaited<ReturnType<TestCoverageCache['methods']>>;
    let cache: TestCoverageCache;
    try {
      ({ org, cache } = await cacheFor(folder));
      methods = await cache.methods(testClass.name);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output.appendLine(`${new Date().toLocaleTimeString()} ${testClass.name}: ${message}`);
      return [
        new vscode.CodeLens(at(testClass.line), {
          title: "Flow coverage couldn't be read. Click to retry",
          tooltip: message,
          command: 'sfFlowCoverage.refresh',
        }),
      ];
    }
    const header = classLens(methods, org);
    const lenses = [
      new vscode.CodeLens(at(testClass.line), {
        title: header.title,
        tooltip: header.tooltip,
        command: 'sfFlowCoverage.refresh',
      }),
    ];
    for (const method of testClass.methods) {
      const coverage = await cache.method(testClass.name, method.name);
      for (const lens of methodLenses(coverage)) {
        lenses.push(
          new vscode.CodeLens(at(method.line), {
            title: lens.title,
            tooltip: lens.tooltip,
            command: lens.flowName ? 'sfFlowCoverage.showDiagram' : '',
            arguments: lens.flowName
              ? [folder.uri.toString(), testClass.name, coverage?.methodName ?? method.name, lens.flowName]
              : undefined,
          }),
        );
      }
    }
    return lenses;
  }
}

async function showDiagram(
  context: vscode.ExtensionContext,
  folderUri: string,
  className: string,
  methodName: string,
  flowName: string,
): Promise<void> {
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.parse(folderUri));
  if (!folder) return;
  try {
    const { cache } = await cacheFor(folder);
    const view = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: `${NAME}: drawing ${flowName}` },
      () => cache.flowView(className, methodName, flowName),
    );
    if (!view) {
      vscode.window.showInformationMessage(
        `${NAME}: ${className}.${methodName} no longer runs ${flowName}. Refresh to update.`,
      );
      return;
    }
    const mermaidRoot = vscode.Uri.joinPath(context.extensionUri, 'media');
    const panel = vscode.window.createWebviewPanel(
      'sfFlowCoverage.diagram',
      `${flowName} · ${methodName}`,
      vscode.ViewColumn.Beside,
      { enableScripts: true, localResourceRoots: [mermaidRoot] },
    );
    panel.webview.html = diagramHtml(view, {
      mermaidUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(mermaidRoot, 'mermaid.min.js')).toString(),
      cspSource: panel.webview.cspSource,
      nonce: randomBytes(16).toString('base64'),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(`${new Date().toLocaleTimeString()} ${flowName}: ${message}`);
    vscode.window.showErrorMessage(`${NAME}: ${message}`, 'Show Output').then((choice) => {
      if (choice) output.show();
    });
  }
}
