import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { findTestClass } from './core/apexTests.js';
import { type CoverageApi, TestCoverageCache } from './core/coverage.js';
import { diagramHtml, flowHtml, type WebviewAssets } from './core/diagramHtml.js';
import { classLens, methodLenses } from './core/lenses.js';
import { type OpenTestClass, type SidebarMessage, type SidebarState, sidebarHtml } from './core/sidebar.js';
import { coverageApi, flowcov, targetOrg } from './org.js';

const NAME = 'SF Flow Coverage';

let output: vscode.OutputChannel;
let extensionUri: vscode.Uri;
/** One reader per workspace folder, made on first use and dropped on refresh or a settings change. */
const caches = new Map<string, { org: string; cache: TestCoverageCache }>();
const coverageChanged = new vscode.EventEmitter<void>();

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel(NAME);
  extensionUri = context.extensionUri;
  const sidebar = new Sidebar();
  context.subscriptions.push(
    output,
    coverageChanged,
    vscode.window.registerWebviewViewProvider('sfFlowCoverage.sidebar', sidebar),
    vscode.languages.registerCodeLensProvider(
      [{ language: 'apex' }, { scheme: 'file', pattern: '**/*.cls' }],
      new FlowCoverageLenses(),
    ),
    vscode.commands.registerCommand('sfFlowCoverage.refresh', refresh),
    vscode.commands.registerCommand('sfFlowCoverage.showDiagram', (folder: string, ...ref: [string, string, string]) =>
      showTestFlow(vscode.Uri.parse(folder), ...ref),
    ),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('sfFlowCoverage')) refresh();
    }),
    vscode.window.onDidChangeActiveTextEditor(() => sidebar.update()),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (document === vscode.window.activeTextEditor?.document) sidebar.update();
    }),
    coverageChanged.event(() => sidebar.update()),
  );
}

function refresh(): void {
  caches.clear();
  coverageChanged.fire();
}

function log(subject: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  output.appendLine(`${new Date().toLocaleTimeString()} ${subject}: ${message}`);
  return message;
}

async function cacheFor(folder: vscode.WorkspaceFolder): Promise<{ org: string; cache: TestCoverageCache }> {
  const key = folder.uri.toString();
  const existing = caches.get(key);
  if (existing) return existing;
  const setting = vscode.workspace.getConfiguration('sfFlowCoverage', folder).get<string>('targetOrg');
  const org = await targetOrg(folder.uri.fsPath, setting);
  if (!org) {
    throw new Error(
      'No org to read coverage from. Set a default org (sf config set target-org) or the sfFlowCoverage.targetOrg setting.',
    );
  }
  let api: Promise<CoverageApi> | undefined;
  const cache = new TestCoverageCache(() => {
    api ??= coverageApi(org);
    api.catch(() => {
      api = undefined;
    });
    return api;
  }, flowcov);
  const entry = { org, cache };
  caches.set(key, entry);
  return entry;
}

/** The workspace folder of the active editor, else the first one. */
function currentFolder(): vscode.WorkspaceFolder | undefined {
  const uri = vscode.window.activeTextEditor?.document.uri;
  return (uri && vscode.workspace.getWorkspaceFolder(uri)) || vscode.workspace.workspaceFolders?.[0];
}

function nonce(): string {
  return randomBytes(16).toString('base64');
}

class Sidebar implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private folder?: vscode.WorkspaceFolder;
  private generation = 0;

  public resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    view.webview.onDidReceiveMessage((message: SidebarMessage) => this.handle(message));
    view.onDidChangeVisibility(() => {
      if (view.visible) this.update();
    });
    this.update();
  }

  /** Redraws the sidebar for the current folder and open test class. A later call wins over a slower earlier one. */
  public async update(): Promise<void> {
    const view = this.view;
    if (!view?.visible) return;
    const generation = ++this.generation;
    const show = (state: SidebarState) => {
      if (generation === this.generation) {
        view.webview.html = sidebarHtml(state, { cspSource: view.webview.cspSource, nonce: nonce() });
      }
    };
    const folder = currentFolder();
    this.folder = folder;
    if (!folder) return show({ kind: 'error', message: 'Open a Salesforce DX project folder.' });
    try {
      const { org, cache } = await cacheFor(folder);
      // Only show "loading" when reading takes a moment, so switching editors doesn't flicker.
      const loading = setTimeout(() => show({ kind: 'loading', org }), 150);
      try {
        const [report, testClass] = await Promise.all([cache.readiness(), openTestClass(cache)]);
        show({ kind: 'ready', org, report, testClass });
      } finally {
        clearTimeout(loading);
      }
    } catch (error) {
      show({ kind: 'error', message: log('Sidebar', error) });
    }
  }

  private handle(message: SidebarMessage): void {
    if (message.type === 'refresh') return refresh();
    if (!this.folder) return;
    if (message.type === 'openFlow') showFlow(this.folder.uri, message.flowName, message.counted);
    else showTestFlow(this.folder.uri, message.className, message.methodName, message.flowName);
  }
}

/** The test class in the active editor, with each test method's coverage. */
async function openTestClass(cache: TestCoverageCache): Promise<OpenTestClass | undefined> {
  const document = vscode.window.activeTextEditor?.document;
  if (!document || !/\.cls$/i.test(document.fileName)) return undefined;
  const testClass = findTestClass(document.getText());
  if (!testClass || testClass.methods.length === 0) return undefined;
  const methods = await Promise.all(
    testClass.methods.map(async (m) => ({ name: m.name, coverage: await cache.method(testClass.name, m.name) })),
  );
  return { name: testClass.name, methods };
}

class FlowCoverageLenses implements vscode.CodeLensProvider {
  public readonly onDidChangeCodeLenses = coverageChanged.event;

  public async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    const testClass = findTestClass(document.getText());
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!testClass || testClass.methods.length === 0 || !folder) return [];
    const at = (line: number) => new vscode.Range(line, 0, line, 0);
    let org: string;
    let cache: TestCoverageCache;
    let methods: Awaited<ReturnType<TestCoverageCache['methods']>>;
    try {
      ({ org, cache } = await cacheFor(folder));
      methods = await cache.methods(testClass.name);
    } catch (error) {
      const message = log(testClass.name, error);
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

/** Opens a page beside the editor, drawn with Mermaid. */
async function openPage(
  title: string,
  work: () => Promise<((assets: WebviewAssets) => string) | undefined>,
): Promise<void> {
  try {
    const render = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: `${NAME}: drawing ${title}` },
      work,
    );
    if (!render) return;
    const mediaRoot = vscode.Uri.joinPath(extensionUri, 'media');
    const panel = vscode.window.createWebviewPanel('sfFlowCoverage.diagram', title, vscode.ViewColumn.Beside, {
      enableScripts: true,
      localResourceRoots: [mediaRoot],
    });
    panel.webview.html = render({
      mermaidUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'mermaid.min.js')).toString(),
      cspSource: panel.webview.cspSource,
      nonce: nonce(),
    });
  } catch (error) {
    const message = log(title, error);
    vscode.window.showErrorMessage(`${NAME}: ${message}`, 'Show Output').then((choice) => {
      if (choice) output.show();
    });
  }
}

function folderOf(uri: vscode.Uri): vscode.WorkspaceFolder {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (!folder) throw new Error('The project folder is no longer open.');
  return folder;
}

function showTestFlow(folderUri: vscode.Uri, className: string, methodName: string, flowName: string) {
  return openPage(`${flowName} · ${methodName}`, async () => {
    const { cache } = await cacheFor(folderOf(folderUri));
    const view = await cache.testFlowView(className, methodName, flowName);
    if (!view) {
      vscode.window.showInformationMessage(
        `${NAME}: ${className}.${methodName} no longer runs ${flowName}. Refresh to update.`,
      );
      return undefined;
    }
    return (assets) => diagramHtml(view, assets);
  });
}

function showFlow(folderUri: vscode.Uri, flowName: string, counted: boolean) {
  return openPage(flowName, async () => {
    const { cache } = await cacheFor(folderOf(folderUri));
    const view = await cache.flowView(flowName);
    if (!view) {
      vscode.window.showInformationMessage(`${NAME}: ${flowName} isn't in the org anymore. Refresh to update.`);
      return undefined;
    }
    return (assets) => flowHtml(view, counted, assets);
  });
}
