import { randomBytes } from 'node:crypto';
import { relative, resolve } from 'node:path';
import * as vscode from 'vscode';
import { findTestClass } from './core/apexTests.js';
import { type ConnectedOrg, TestCoverageCache } from './core/coverage.js';
import { type DeployFailure, deployFailureLines, deployGate } from './core/deploy.js';
import { diagramHtml, flowHtml, type WebviewAssets } from './core/diagramHtml.js';
import { type FlowFileMarks, flowFileMarks } from './core/flowMarks.js';
import { classLens, methodLenses } from './core/lenses.js';
import { canScaffold, scaffoldableFlows, scaffoldSummary } from './core/scaffold.js';
import { type OpenTestClass, type SidebarMessage, type SidebarState, sidebarHtml } from './core/sidebar.js';
import { type StatusBarView, statusBarMessage, statusBarView } from './core/statusBar.js';
import { failureLines, outcomeText, progressText, runTests, type TestRunRequest } from './core/testRun.js';
import { connectOrg, deploySource, flowcov, targetOrg } from './org.js';

const NAME = 'SF Flow Coverage';

let output: vscode.OutputChannel;
let extensionUri: vscode.Uri;
/** Where the org refused a deployed class, in the Problems panel. */
let deployProblems: vscode.DiagnosticCollection;
/** One reader per workspace folder, made on first use and dropped on refresh or a settings change. */
const caches = new Map<string, { org: string; cache: TestCoverageCache }>();
const coverageChanged = new vscode.EventEmitter<void>();
/** Workspace folders this window is running tests for, so a second run isn't started on top. */
const running = new Set<string>();

/** No org is set for the folder: not an error to flag in the status bar, since the project may not use one. */
class NoOrgError extends Error {}

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel(NAME);
  extensionUri = context.extensionUri;
  deployProblems = vscode.languages.createDiagnosticCollection('SF Flow Coverage deploy');
  const sidebar = new Sidebar();
  const statusBar = new StatusBar();
  const flowFiles = new FlowFileMarker(context.extensionUri);
  context.subscriptions.push(
    output,
    deployProblems,
    coverageChanged,
    statusBar,
    flowFiles,
    vscode.languages.registerCodeLensProvider({ scheme: 'file', pattern: '**/*.flow-meta.xml' }, new FlowFileLenses()),
    vscode.commands.registerCommand('sfFlowCoverage.showFlow', (folder: string, flowName: string) =>
      showFlow(vscode.Uri.parse(folder), flowName, true),
    ),
    vscode.window.onDidChangeVisibleTextEditors((editors) => flowFiles.update(editors)),
    vscode.window.registerWebviewViewProvider('sfFlowCoverage.sidebar', sidebar),
    vscode.languages.registerCodeLensProvider(
      [{ language: 'apex' }, { scheme: 'file', pattern: '**/*.cls' }],
      new FlowCoverageLenses(),
    ),
    vscode.commands.registerCommand('sfFlowCoverage.refresh', refresh),
    vscode.commands.registerCommand('sfFlowCoverage.scaffoldTests', pickAndScaffold),
    vscode.commands.registerCommand('sfFlowCoverage.runLocalTests', async () => {
      const folder = currentFolder();
      if (!folder) {
        vscode.window.showErrorMessage(`${NAME}: open a Salesforce DX project folder.`);
        return;
      }
      await runInOrg(folder, { kind: 'local' });
    }),
    vscode.commands.registerCommand('sfFlowCoverage.runTestClass', (folder: string, className: string) =>
      runInOrg(folderOf(vscode.Uri.parse(folder)), { kind: 'classes', classNames: [className] }),
    ),
    vscode.commands.registerCommand(
      'sfFlowCoverage.deployAndRunTestClass',
      (folder: string, file: string, className: string) =>
        deployAndRun(folderOf(vscode.Uri.parse(folder)), vscode.Uri.parse(file), className),
    ),
    vscode.commands.registerCommand('sfFlowCoverage.showDiagram', (folder: string, ...ref: [string, string, string]) =>
      showTestFlow(vscode.Uri.parse(folder), ...ref),
    ),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('sfFlowCoverage')) refresh();
    }),
    vscode.window.onDidChangeActiveTextEditor(() => {
      sidebar.update();
      statusBar.update();
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (/\.flow-meta\.xml$/i.test(document.fileName)) {
        for (const { cache } of caches.values()) cache.clearFlowFiles();
        coverageChanged.fire();
      } else if (document === vscode.window.activeTextEditor?.document) sidebar.update();
    }),
    coverageChanged.event(() => {
      sidebar.update();
      statusBar.update();
      flowFiles.update();
    }),
  );
  statusBar.update();
  flowFiles.update();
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
    throw new NoOrgError(
      'No org to read coverage from. Set a default org (sf config set target-org) or the sfFlowCoverage.targetOrg setting.',
    );
  }
  let connected: Promise<ConnectedOrg> | undefined;
  const cache = new TestCoverageCache(() => {
    connected ??= connectOrg(org);
    connected.catch(() => {
      connected = undefined;
    });
    return connected;
  }, flowcov);
  const entry = { org, cache };
  caches.set(key, entry);
  return entry;
}

/** The ledger folder: the sfFlowCoverage.ledgerDir setting, relative to the project folder. */
function ledgerDir(folder: vscode.WorkspaceFolder): string {
  const setting = vscode.workspace.getConfiguration('sfFlowCoverage', folder).get<string>('ledgerDir');
  return resolve(folder.uri.fsPath, setting?.trim() || 'flow-ledger');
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
        // The ledger is optional, so a problem reading it shows in the drift section rather than failing the sidebar.
        const drift = cache.drift(ledgerDir(folder), folder.uri.fsPath).then(
          (value) => ({ value, error: undefined }),
          (error: unknown) => ({ value: undefined, error: log('Drift', error) }),
        );
        const lastRun = cache.lastRun().catch((error: unknown) => {
          log('Last test run', error);
          return undefined;
        });
        const [report, testClass, ledger, last] = await Promise.all([
          cache.readiness(),
          openTestClass(cache),
          drift,
          lastRun,
        ]);
        show({
          kind: 'ready',
          org,
          report,
          testClass,
          drift: ledger.value,
          driftError: ledger.error,
          lastRun: last,
          running: running.has(folder.uri.toString()),
          now: Date.now(),
        });
      } finally {
        clearTimeout(loading);
      }
    } catch (error) {
      show({ kind: 'error', message: log('Sidebar', error) });
    }
  }

  private handle(message: SidebarMessage): void {
    if (message.type === 'refresh') return refresh();
    const folder = this.folder;
    if (!folder) return;
    switch (message.type) {
      case 'takeSnapshot':
        takeSnapshot(folder).then(() => this.update());
        break;
      case 'scaffold':
        scaffold(folder, message.flowNames);
        break;
      case 'runLocalTests':
        runInOrg(folder, { kind: 'local' });
        break;
      case 'runTestClass':
        runInOrg(folder, { kind: 'classes', classNames: [message.className] });
        break;
      case 'deployAndRunTestClass': {
        const file = vscode.window.activeTextEditor?.document.uri;
        if (file) deployAndRun(folder, file, message.className);
        break;
      }
      case 'openFile':
        vscode.window.showTextDocument(vscode.Uri.joinPath(folder.uri, message.path));
        break;
      case 'openFlow':
        showFlow(folder.uri, message.flowName, message.counted);
        break;
      default:
        showTestFlow(folder.uri, message.className, message.methodName, message.flowName);
    }
  }
}

/** Saves a snapshot of the org to the ledger, and offers to open it. */
async function takeSnapshot(folder: vscode.WorkspaceFolder): Promise<void> {
  try {
    const { cache } = await cacheFor(folder);
    const { file, activationsError } = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `${NAME}: reading active Flows and their coverage…` },
      () => cache.takeSnapshot(ledgerDir(folder), folder.uri.fsPath),
    );
    if (activationsError) log('Snapshot saved without activations', activationsError);
    const shown = vscode.workspace.asRelativePath(file);
    const choice = await vscode.window.showInformationMessage(
      `${NAME}: saved snapshot to ${shown}${activationsError ? ', without who activated each Flow (see the output panel)' : ''}.`,
      'Open',
    );
    if (choice) await vscode.window.showTextDocument(vscode.Uri.file(file));
  } catch (error) {
    const message = log('Snapshot', error);
    vscode.window.showErrorMessage(`${NAME}: the snapshot couldn't be taken. ${message}`);
  }
}

/** The org's Flow coverage against the threshold, in the status bar. Click it to open the sidebar. */
class StatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('sfFlowCoverage.status', vscode.StatusBarAlignment.Left, 0);
  private generation = 0;

  public constructor() {
    this.item.name = 'Flow Coverage';
    this.item.command = 'workbench.view.extension.sfFlowCoverage';
  }

  public async update(): Promise<void> {
    const generation = ++this.generation;
    const show = (view: StatusBarView) => {
      if (generation !== this.generation) return;
      this.item.text = view.text;
      this.item.tooltip = view.tooltip;
      this.item.backgroundColor = view.warning ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
      this.item.show();
    };
    const folder = currentFolder();
    if (!folder || !vscode.workspace.getConfiguration('sfFlowCoverage', folder).get<boolean>('statusBar', true)) {
      this.item.hide();
      return;
    }
    try {
      const { org, cache } = await cacheFor(folder);
      const loading = setTimeout(() => show(statusBarMessage('loading', org)), 150);
      try {
        show(statusBarView(org, await cache.readiness()));
      } finally {
        clearTimeout(loading);
      }
    } catch (error) {
      if (error instanceof NoOrgError) {
        if (generation === this.generation) this.item.hide();
        return;
      }
      show(statusBarMessage('error', log('Status bar', error)));
    }
  }

  public dispose(): void {
    this.item.dispose();
  }
}

/** Asks before running tests: always for every local test, and for any run in production. */
async function confirmRun(org: string, request: TestRunRequest, production: boolean, what: string): Promise<boolean> {
  if (request.kind === 'classes' && !production) return true;
  const where = production ? `${org} is a production org. ` : '';
  const detail =
    request.kind === 'local'
      ? "Every local test runs, which can take a long time, and the org's Apex and Flow coverage is replaced with this run's."
      : "The org's coverage of the classes and Flows this test runs is replaced with this run's.";
  const run = production ? 'Run in production' : 'Run local tests';
  const choice = await vscode.window.showWarningMessage(`${where}Run ${what} in ${org}?`, { modal: true, detail }, run);
  return choice === run;
}

/**
 * Runs tests in the org with code coverage, shows their progress, and refreshes the coverage when they end.
 * `confirmed` skips asking, when the user already confirmed a production org for this run.
 */
async function runInOrg(folder: vscode.WorkspaceFolder, request: TestRunRequest, confirmed = false): Promise<void> {
  const key = folder.uri.toString();
  const what = request.kind === 'local' ? 'the local tests' : request.classNames.join(', ');
  if (running.has(key)) {
    vscode.window.showInformationMessage(`${NAME}: tests are already running for this project. Wait for them to end.`);
    return;
  }
  try {
    const { org, cache } = await cacheFor(folder);
    const tests = await cache.tests();
    if (!confirmed && !(await confirmRun(org, request, await tests.isProduction(), what))) return;
    running.add(key);
    coverageChanged.fire();
    let outcome: Awaited<ReturnType<typeof runTests>>;
    try {
      outcome = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `${NAME}: running ${what} in ${org}`,
          cancellable: true,
        },
        (progress, token) =>
          runTests(tests, request, {
            wait: (ms) => new Promise((done) => setTimeout(done, ms)),
            cancelled: () => token.isCancellationRequested,
            onProgress: (p) => progress.report({ message: progressText(p) }),
          }),
      );
    } finally {
      running.delete(key);
      refresh();
    }
    const lines = failureLines(outcome.failures);
    if (lines.length) {
      output.appendLine(`${new Date().toLocaleTimeString()} Tests that didn't pass in ${org} (job ${outcome.jobId}):`);
      for (const line of lines) output.appendLine(`  ${line}`);
    }
    const { message, warning } = outcomeText(outcome, what);
    const items = lines.length ? ['Show Output'] : [];
    const shown = warning
      ? vscode.window.showWarningMessage(`${NAME}: ${message}`, ...items)
      : vscode.window.showInformationMessage(`${NAME}: ${message}`, ...items);
    shown.then((choice) => {
      if (choice) output.show();
    });
  } catch (error) {
    const message = log('Test run', error);
    vscode.window.showErrorMessage(`${NAME}: the tests couldn't be run. ${message}`);
  }
}

/** Shows where the org refused deployed files in the Problems panel, replacing what the last deploy of them showed. */
function showDeployProblems(folder: vscode.WorkspaceFolder, files: vscode.Uri[], failures: readonly DeployFailure[]) {
  for (const file of files) deployProblems.delete(file);
  const byFile = new Map<string, { uri: vscode.Uri; diagnostics: vscode.Diagnostic[] }>();
  for (const failure of failures) {
    const uri = failure.filePath ? vscode.Uri.file(resolve(folder.uri.fsPath, failure.filePath)) : files[0];
    if (!uri) continue;
    const line = Math.max((failure.line ?? 1) - 1, 0);
    const column = Math.max((failure.column ?? 1) - 1, 0);
    const diagnostic = new vscode.Diagnostic(new vscode.Range(line, column, line, column), failure.problem);
    diagnostic.source = 'Deploy';
    const entry = byFile.get(uri.toString()) ?? { uri, diagnostics: [] };
    entry.diagnostics.push(diagnostic);
    byFile.set(uri.toString(), entry);
  }
  for (const { uri, diagnostics } of byFile.values()) deployProblems.set(uri, diagnostics);
}

/**
 * Deploys a test class to the org, then runs it with code coverage. A sandbox, scratch org or trial deploys
 * straight away; production is refused unless sfFlowCoverage.allowProductionDeploy is on, and then asks
 * for the org's name to be typed.
 */
async function deployAndRun(folder: vscode.WorkspaceFolder, file: vscode.Uri, className: string): Promise<void> {
  const key = folder.uri.toString();
  if (running.has(key)) {
    vscode.window.showInformationMessage(`${NAME}: tests are already running for this project. Wait for them to end.`);
    return;
  }
  try {
    const { org, cache } = await cacheFor(folder);
    const tests = await cache.tests();
    const production = await tests.isProduction();
    const allowed = vscode.workspace.getConfiguration('sfFlowCoverage', folder).get<boolean>('allowProductionDeploy');
    const gate = deployGate(production, allowed === true);
    if (gate === 'blocked') {
      vscode.window.showErrorMessage(
        `${NAME}: ${org} is a production org. Deploy & Run only deploys to sandboxes and scratch orgs.`,
        {
          modal: true,
          detail:
            'Deploy test classes to production through your release process. To deploy from here anyway, turn on sfFlowCoverage.allowProductionDeploy.',
        },
      );
      return;
    }
    if (gate === 'confirm') {
      const typed = await vscode.window.showInputBox({
        title: `Deploy ${className} to production`,
        prompt: `${org} is a production org. Type ${org} to deploy ${className} to it and run it.`,
        placeHolder: org,
        ignoreFocusOut: true,
        validateInput: (value) => (value === org || value === '' ? undefined : `Type ${org} exactly.`),
      });
      if (typed !== org) return;
    }
    const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === file.toString());
    if (document?.isDirty && !(await document.save())) return;
    const files = [file, file.with({ path: `${file.path}-meta.xml` })];
    running.add(key);
    coverageChanged.fire();
    let outcome: Awaited<ReturnType<typeof deploySource>>;
    try {
      outcome = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `${NAME}: deploying ${className} to ${org}…` },
        () => deploySource([relative(folder.uri.fsPath, file.fsPath)], org, folder.uri.fsPath),
      );
    } finally {
      running.delete(key);
      coverageChanged.fire();
    }
    showDeployProblems(folder, files, outcome.success ? [] : outcome.failures);
    if (!outcome.success) {
      const lines = deployFailureLines(outcome.failures);
      output.appendLine(
        `${new Date().toLocaleTimeString()} Deploy of ${className} to ${org} failed: ${outcome.message}`,
      );
      for (const line of lines) output.appendLine(`  ${line}`);
      const items = lines.length ? ['Show Problems', 'Show Output'] : ['Show Output'];
      vscode.window
        .showErrorMessage(`${NAME}: ${className} couldn't be deployed to ${org}: ${outcome.message}.`, ...items)
        .then((choice) => {
          if (choice === 'Show Problems') vscode.commands.executeCommand('workbench.actions.view.problems');
          else if (choice) output.show();
        });
      return;
    }
    output.appendLine(`${new Date().toLocaleTimeString()} Deployed ${className} to ${org}.`);
    await runInOrg(folder, { kind: 'classes', classNames: [className] }, production);
  } catch (error) {
    const message = log('Deploy', error);
    vscode.window.showErrorMessage(`${NAME}: ${className} couldn't be deployed. ${message}`);
  }
}

/** The org's coverage of a Flow file open in an editor; undefined when it isn't one or has no org. */
async function marksFor(document: vscode.TextDocument): Promise<FlowFileMarks | undefined> {
  if (!/\.flow-meta\.xml$/i.test(document.fileName) || document.uri.scheme !== 'file') return undefined;
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!folder || !vscode.workspace.getConfiguration('sfFlowCoverage', folder).get<boolean>('flowFileMarks', true)) {
    return undefined;
  }
  const { org, cache } = await cacheFor(folder);
  const report = await cache.fileCoverage(folder.uri.fsPath);
  return flowFileMarks(report, relative(folder.uri.fsPath, document.uri.fsPath), org);
}

/** Marks each element of an open Flow file in the gutter: run by a test, or by none. */
class FlowFileMarker implements vscode.Disposable {
  private readonly covered: vscode.TextEditorDecorationType;
  private readonly uncovered: vscode.TextEditorDecorationType;

  public constructor(extensionUri: vscode.Uri) {
    const style = (icon: string, color: string): vscode.DecorationRenderOptions => ({
      gutterIconPath: vscode.Uri.joinPath(extensionUri, 'images', icon),
      gutterIconSize: 'contain',
      overviewRulerColor: new vscode.ThemeColor(color),
      overviewRulerLane: vscode.OverviewRulerLane.Left,
    });
    this.covered = vscode.window.createTextEditorDecorationType(style('gutter-covered.svg', 'testing.iconPassed'));
    this.uncovered = vscode.window.createTextEditorDecorationType(style('gutter-uncovered.svg', 'testing.iconFailed'));
  }

  public update(editors: readonly vscode.TextEditor[] = vscode.window.visibleTextEditors): void {
    for (const editor of editors) {
      if (!/\.flow-meta\.xml$/i.test(editor.document.fileName)) continue;
      marksFor(editor.document).then(
        (marks) => this.draw(editor, marks),
        (error: unknown) => {
          if (!(error instanceof NoOrgError)) log(`Marks on ${editor.document.fileName}`, error);
          this.draw(editor, undefined);
        },
      );
    }
  }

  private draw(editor: vscode.TextEditor, marks: FlowFileMarks | undefined): void {
    const options = (list: FlowFileMarks['covered']) =>
      list.map((mark) => ({ range: new vscode.Range(mark.line, 0, mark.line, 0), hoverMessage: mark.hover }));
    editor.setDecorations(this.covered, options(marks?.covered ?? []));
    editor.setDecorations(this.uncovered, options(marks?.uncovered ?? []));
  }

  public dispose(): void {
    this.covered.dispose();
    this.uncovered.dispose();
  }
}

/** A summary above a Flow file: how many of its elements tests run. Click it to open the diagram. */
class FlowFileLenses implements vscode.CodeLensProvider {
  public readonly onDidChangeCodeLenses = coverageChanged.event;

  public async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    const top = new vscode.Range(0, 0, 0, 0);
    try {
      const marks = await marksFor(document);
      const folder = vscode.workspace.getWorkspaceFolder(document.uri);
      if (!marks || !folder) return [];
      return [
        new vscode.CodeLens(top, {
          title: marks.title,
          tooltip: marks.tooltip,
          command: marks.counted ? 'sfFlowCoverage.showFlow' : '',
          arguments: marks.counted ? [folder.uri.toString(), marks.flowName] : undefined,
        }),
      ];
    } catch (error) {
      if (error instanceof NoOrgError) return [];
      const message = log(document.fileName, error);
      return [
        new vscode.CodeLens(top, {
          title: "Flow coverage couldn't be read. Click to retry",
          tooltip: message,
          command: 'sfFlowCoverage.refresh',
        }),
      ];
    }
  }
}

/** Asks which Flows with no test to scaffold tests for, from the command palette. */
async function pickAndScaffold(): Promise<void> {
  const folder = currentFolder();
  if (!folder) {
    vscode.window.showErrorMessage(`${NAME}: open a Salesforce DX project folder.`);
    return;
  }
  try {
    const { org, cache } = await cacheFor(folder);
    const flows = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: `${NAME}: reading Flows with no test` },
      async () => scaffoldableFlows(await cache.readiness()),
    );
    if (flows.length === 0) {
      vscode.window.showInformationMessage(`${NAME}: every counted Flow in ${org} has a test.`);
      return;
    }
    const picked = await vscode.window.showQuickPick(
      flows.map((label) => ({ label })),
      {
        canPickMany: true,
        title: 'Scaffold Apex tests for Flows with no test',
        placeHolder: `Flows in ${org} that no test runs`,
      },
    );
    if (picked?.length)
      await scaffold(
        folder,
        picked.map((item) => item.label),
      );
  } catch (error) {
    const message = log('Scaffold', error);
    vscode.window.showErrorMessage(`${NAME}: ${message}`);
  }
}

/** Writes Apex test classes for the Flows, as sf flowcov scaffold --target-org does, and opens the new class. */
async function scaffold(folder: vscode.WorkspaceFolder, flowNames: string[]): Promise<void> {
  try {
    const { cache } = await cacheFor(folder);
    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `${NAME}: scaffolding ${flowNames.length === 1 ? `a test for ${flowNames[0]}` : `${flowNames.length} tests`}…`,
      },
      () => cache.scaffold(flowNames, folder.uri.fsPath),
    );
    const summary = scaffoldSummary(result);
    for (const file of summary.files) output.appendLine(`Created ${vscode.workspace.asRelativePath(file)}`);
    for (const warning of summary.warnings) output.appendLine(warning);
    const [first] = summary.files;
    if (summary.files.length === 1 && first) await vscode.window.showTextDocument(vscode.Uri.file(first));
    if (summary.message) {
      const more = summary.files.length > 1 || summary.warnings.length ? ['Show Output'] : [];
      vscode.window.showInformationMessage(`${NAME}: ${summary.message}`, ...more).then((choice) => {
        if (choice) output.show();
      });
    }
    if (summary.warnings.length) {
      const [only] = summary.warnings;
      const text =
        summary.warnings.length === 1 && only ? only : `${summary.warnings.length} warnings, in the output panel.`;
      vscode.window.showWarningMessage(`${NAME}: ${text}`, 'Show Output').then((choice) => {
        if (choice) output.show();
      });
    }
  } catch (error) {
    const message = log('Scaffold', error);
    vscode.window.showErrorMessage(`${NAME}: tests couldn't be scaffolded. ${message}`);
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
      new vscode.CodeLens(at(testClass.line), {
        title: running.has(folder.uri.toString()) ? '$(sync~spin) Running tests…' : '$(play) Run with coverage',
        tooltip: `Run ${testClass.name} in ${org} with code coverage, then refresh`,
        command: running.has(folder.uri.toString()) ? '' : 'sfFlowCoverage.runTestClass',
        arguments: [folder.uri.toString(), testClass.name],
      }),
    ];
    if (!running.has(folder.uri.toString())) {
      lenses.push(
        new vscode.CodeLens(at(testClass.line), {
          title: '$(cloud-upload) Deploy & run',
          tooltip: `Deploy ${testClass.name} to ${org}, then run it with code coverage. Not to production orgs.`,
          command: 'sfFlowCoverage.deployAndRunTestClass',
          arguments: [folder.uri.toString(), document.uri.toString(), testClass.name],
        }),
      );
    }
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
  onMessage?: (message: SidebarMessage) => void,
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
    if (onMessage) {
      const listener = panel.webview.onDidReceiveMessage(onMessage);
      panel.onDidDispose(() => listener.dispose());
    }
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
  return openPage(
    flowName,
    async () => {
      const { cache } = await cacheFor(folderOf(folderUri));
      const view = await cache.flowView(flowName);
      if (!view) {
        vscode.window.showInformationMessage(`${NAME}: ${flowName} isn't in the org anymore. Refresh to update.`);
        return undefined;
      }
      return (assets) => flowHtml(view, counted, assets, counted && canScaffold(flowName));
    },
    (message) => {
      if (message.type === 'scaffold') scaffold(folderOf(folderUri), message.flowNames);
    },
  );
}
