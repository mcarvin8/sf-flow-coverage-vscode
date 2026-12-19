import type { DriftFlow, ReadinessResult, TestMethodCoverage } from 'sf-flow-coverage' with {
  'resolution-mode': 'import',
};
import type { LedgerDrift } from './coverage.js';
import { escapeHtml, webviewPage } from './diagramHtml.js';
import { canScaffold, scaffoldableFlows } from './scaffold.js';
import type { LastTestRun } from './testRun.js';

/** The test class open in the editor, with each test method's coverage (undefined: it ran no Flow). */
export type OpenTestClass = { name: string; methods: Array<{ name: string; coverage?: TestMethodCoverage }> };

export type SidebarState =
  | { kind: 'loading'; org?: string }
  | { kind: 'error'; message: string }
  | {
      kind: 'ready';
      org: string;
      report: ReadinessResult;
      testClass?: OpenTestClass;
      /** The ledger comparison; undefined when it couldn't be read, with the reason in `driftError`. */
      drift?: LedgerDrift;
      driftError?: string;
      /** When the org's tests last ran; undefined when that couldn't be read. */
      lastRun?: LastTestRun;
      /** Whether this window is running tests in the org. */
      running?: boolean;
      /** The current time, in milliseconds, to say how old the snapshot is. */
      now: number;
    };

/** What the sidebar asks the extension to do. */
export type SidebarMessage =
  | { type: 'refresh' }
  | { type: 'takeSnapshot' }
  | { type: 'scaffold'; flowNames: string[] }
  | { type: 'runLocalTests' }
  | { type: 'runTestClass'; className: string }
  | { type: 'deployAndRunTestClass'; className: string }
  | { type: 'openFile'; path: string }
  | { type: 'openFlow'; flowName: string; counted: boolean }
  | { type: 'openTestFlow'; className: string; methodName: string; flowName: string };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function data(message: SidebarMessage): string {
  return escapeHtml(JSON.stringify(message));
}

function bar(percent: number, marker?: number): string {
  const tick = marker === undefined ? '' : `<span class="marker" style="left:${marker}%"></span>`;
  return `<div class="bar" role="presentation"><span class="fill" style="width:${Math.min(100, Math.max(0, percent))}%"></span>${tick}</div>`;
}

/** How long ago an ISO time was, in the largest whole unit: "just now", "5 min ago", "2h ago", "3 days ago". */
export function ago(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return plural(Math.floor(hours / 24), 'day') + ' ago';
}

/** When the org's tests last ran, so a stale number is visible. */
function lastRunText(lastRun: LastTestRun | undefined, running: boolean | undefined, now: number): string {
  if (running) return 'Running tests in the org…';
  if (!lastRun) return '';
  if (lastRun.running) return 'Tests are running in the org. Refresh when they finish.';
  return lastRun.endTime ? `Tests last ran ${ago(lastRun.endTime, now)}` : 'No test runs in the org yet';
}

function readinessCard(org: string, report: ReadinessResult, snapshotAge?: string, lastRun = ''): string {
  const percent = report.salesforceCoveragePercent;
  const status = report.ready
    ? '<span class="good">✓ Ready to deploy as active</span>'
    : `<span class="bad">✗ ${plural(report.flowsNeeded, 'more Flow')} need${report.flowsNeeded === 1 ? 's' : ''} a test</span>`;
  const inactive =
    report.coveredInactiveVersions > 0
      ? `, plus ${plural(report.coveredInactiveVersions, 'inactive version')} with coverage`
      : '';
  const warnings = report.warnings.map((w) => `<p class="warning">⚠ ${escapeHtml(w)}</p>`).join('');
  return `<section class="card" aria-label="Flow coverage of ${escapeHtml(org)}">
  <div class="card-top muted"><span>${escapeHtml(org)}</span>${snapshotAge ? `<span>snapshot ${snapshotAge}</span>` : ''}</div>
  <div class="headline"><span class="percent">${percent}%</span>${status}</div>
  ${bar(percent, report.threshold)}
  <div class="muted">${report.coveredFlows} of ${report.totalFlows} active counted Flows have a test${inactive} · threshold ${report.threshold}%${report.thresholdAssumed ? ' (assumed)' : ''}</div>
  ${lastRun ? `<div class="muted last-run">${escapeHtml(lastRun)}</div>` : ''}
  ${warnings}
</section>`;
}

function testClassSection(testClass: OpenTestClass, running: boolean | undefined): string {
  const methods = testClass.methods
    .map(({ name, coverage }) => {
      const flows = coverage?.flows.length
        ? coverage.flows
            .map((flow) => {
              const percent = flow.elementsTotal ? Math.round((flow.elementsCovered / flow.elementsTotal) * 100) : 0;
              const message = data({
                type: 'openTestFlow',
                className: testClass.name,
                methodName: coverage.methodName,
                flowName: flow.flowName,
              });
              return `<button class="row flow" data-message="${message}" title="Open ${escapeHtml(flow.flowName)} as this test sees it">
        <span class="name">${escapeHtml(flow.flowName)}</span><span class="count">${flow.elementsCovered} / ${flow.elementsTotal}</span>
        ${bar(percent)}
      </button>`;
            })
            .join('')
        : '<div class="row muted">Runs no Flows</div>';
      return `<div class="method"><div class="method-name">${escapeHtml(name)}</div>${flows}</div>`;
    })
    .join('');
  return `<details open class="group test-class">
  <summary><span>Open test · <span class="class-name">${escapeHtml(testClass.name)}</span></span><span class="count">${plural(testClass.methods.length, 'method')}</span></summary>
  ${running ? '' : `<div class="run-actions"><button class="link run" data-message="${data({ type: 'runTestClass', className: testClass.name })}" title="Run ${escapeHtml(testClass.name)} in the org with code coverage, then refresh">▶ Run with coverage</button><button class="link run" data-message="${data({ type: 'deployAndRunTestClass', className: testClass.name })}" title="Deploy ${escapeHtml(testClass.name)} to the org, then run it with code coverage. Not to production orgs.">⇧ Deploy &amp; run</button></div>`}
  ${methods}
</details>`;
}

type Row = { flowName: string; detail: string; counted: boolean; tone: string; scaffold?: boolean };

function scaffoldButton(flowName: string): string {
  return `<button class="icon" data-message="${data({ type: 'scaffold', flowNames: [flowName] })}" title="Scaffold an Apex test for ${escapeHtml(flowName)}" aria-label="Scaffold an Apex test for ${escapeHtml(flowName)}">+ Test</button>`;
}

function group(title: string, rows: Row[], open: boolean, empty: string, footer = ''): string {
  const items = rows.length
    ? rows
        .map((row) => {
          const button = `<button class="row" data-message="${data({ type: 'openFlow', flowName: row.flowName, counted: row.counted })}">
      <span class="dot ${row.tone}" aria-hidden="true"></span><span class="name">${escapeHtml(row.flowName)}</span><span class="count">${escapeHtml(row.detail)}</span>
    </button>`;
          return row.scaffold ? `<div class="row-line">${button}${scaffoldButton(row.flowName)}</div>` : button;
        })
        .join('')
    : `<div class="row muted">${empty}</div>`;
  return `<details${open ? ' open' : ''} class="group">
  <summary><span>${title}</span><span class="count">${rows.length}</span></summary>
  ${items}${footer}
</details>`;
}

const version = (n?: number) => (n === undefined ? '' : `v${n}`);

/** The Flow groups under the readiness card: no test, partly covered, fully covered, screen Flows. */
function flowGroups(report: ReadinessResult): string {
  const noTest = report.flows.filter((f) => !f.covered);
  const partly = report.flows.filter((f) => f.covered && f.elementCoveragePercent < 100);
  const fully = report.flows.filter((f) => f.covered && f.elementCoveragePercent >= 100);
  const scaffoldable = scaffoldableFlows(report);
  const scaffoldAll =
    scaffoldable.length > 1
      ? `<button class="link" data-message="${data({ type: 'scaffold', flowNames: scaffoldable })}" title="Write an Apex test class for each Flow with no test, as sf flowcov scaffold --uncovered does">Scaffold tests for all ${scaffoldable.length}</button>`
      : '';
  return [
    group(
      'No test',
      noTest.map((f) => ({
        flowName: f.flowName,
        detail: version(f.versionNumber),
        counted: true,
        tone: 'none',
        scaffold: canScaffold(f.flowName),
      })),
      true,
      'Every counted Flow has a test.',
      scaffoldAll,
    ),
    group(
      'Partly covered',
      partly.map((f) => ({
        flowName: f.flowName,
        detail: `${f.elementCoveragePercent}% of elements`,
        counted: true,
        tone: 'partly',
      })),
      true,
      'No Flow is partly covered.',
    ),
    group(
      'Fully covered',
      fully.map((f) => ({ flowName: f.flowName, detail: version(f.versionNumber), counted: true, tone: 'fully' })),
      false,
      'No Flow is fully covered yet.',
    ),
    group(
      'Screen Flows · test by hand',
      report.screenFlows.map((f) => ({
        flowName: f.flowName,
        detail: version(f.versionNumber),
        counted: false,
        tone: 'screen',
      })),
      false,
      'No active screen Flows.',
    ),
  ].join('\n');
}

const DRIFT_LABELS: Partial<Record<DriftFlow['status'], { mark: string; text: string; title: string }>> = {
  differs: { mark: '±', text: 'differs', title: "The org's active version differs from the source file" },
  'only-in-org': { mark: '−', text: 'org only', title: 'Active in the org, with no source file' },
  'only-in-source': { mark: '+', text: 'source only', title: 'An active source file the org has no active version of' },
};

/** Flows whose org version differs from source, from the latest snapshot. */
function driftGroup(drift: LedgerDrift | undefined, error: string | undefined): string {
  let items: string;
  let count = '';
  if (error) {
    items = `<div class="row muted">The ledger couldn't be read: ${escapeHtml(error)}</div>`;
  } else if (!drift?.drift) {
    items =
      '<div class="row muted">No snapshot of this org in the ledger yet. Take one to compare the org with source.</div>';
  } else {
    const drifted = drift.drift.flows.filter((f) => DRIFT_LABELS[f.status]);
    count = String(drifted.length);
    items = drifted.length
      ? drifted
          .map((f) => {
            const label = DRIFT_LABELS[f.status] as { mark: string; text: string; title: string };
            const message: SidebarMessage = f.path
              ? { type: 'openFile', path: f.path }
              : { type: 'openFlow', flowName: f.flowName, counted: true };
            return `<button class="row" data-message="${data(message)}" title="${escapeHtml(label.title)}">
      <span class="mark ${f.status}" aria-hidden="true">${label.mark}</span><span class="name">${escapeHtml(f.flowName)}</span><span class="count">${label.text}</span>
    </button>`;
          })
          .join('')
      : '<div class="row muted">Every Flow matches source.</div>';
  }
  return `<details open class="group">
  <summary><span>Drift from source</span><span class="count">${count}</span></summary>
  ${items}
</details>`;
}

const CSS = `
    body { padding: 8px 12px; }
    button { font: inherit; color: inherit; }
    .card { border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, transparent)); border-radius: 6px; padding: 10px 12px; margin-bottom: 12px; background: var(--vscode-sideBarSectionHeader-background, transparent); }
    .headline { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; margin: 4px 0 8px; }
    .percent { font-size: 2em; font-weight: 600; }
    .good { color: var(--vscode-testing-iconPassed, var(--vscode-charts-green)); }
    .bad { color: var(--vscode-testing-iconFailed, var(--vscode-charts-red)); }
    .warning { color: var(--vscode-editorWarning-foreground); margin: 6px 0 0; }
    .bar { position: relative; height: 6px; border-radius: 3px; background: var(--vscode-progressBar-background, #888); background: color-mix(in srgb, var(--vscode-foreground) 15%, transparent); margin: 4px 0 6px; }
    .bar .fill { position: absolute; inset: 0 auto 0 0; border-radius: 3px; background: var(--vscode-charts-green); }
    .bar .marker { position: absolute; top: -3px; bottom: -3px; width: 2px; background: var(--vscode-foreground); }
    .group { margin: 4px 0; }
    .group summary { display: flex; justify-content: space-between; cursor: pointer; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; padding: 4px 0; list-style: none; }
    .group summary::before { content: '›'; display: inline-block; width: 12px; transition: transform .1s; }
    .group[open] summary::before { transform: rotate(90deg); }
    .group summary > span:first-child { flex: 1; }
    .row { box-sizing: border-box; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; width: 100%; text-align: left; background: none; border: 0; border-radius: 3px; padding: 3px 6px 3px 12px; cursor: pointer; }
    div.row { cursor: default; }
    button.row:hover { background: var(--vscode-list-hoverBackground); }
    button.row:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
    .row-line { display: flex; align-items: center; gap: 4px; }
    .row-line .row { flex: 1; min-width: 0; }
    .icon, .link { flex: none; background: none; border: 0; border-radius: 3px; padding: 2px 6px; cursor: pointer; color: var(--vscode-textLink-foreground); }
    .icon:hover, .link:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-textLink-activeForeground); }
    .icon:focus-visible, .link:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
    .link { display: block; margin: 2px 0 0 12px; }
    .link.run { margin: 0 0 4px 0; }
    .run-actions { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 0 4px 0; }
    .run-actions .link.run { margin: 0; }
    .last-run { margin-top: 4px; }
    .row .name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .count { color: var(--vscode-descriptionForeground); font-variant-numeric: tabular-nums; }
    .row.flow .bar { flex-basis: 100%; height: 4px; margin: 2px 0 0; }
    .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
    .dot.none { background: var(--vscode-charts-orange); }
    .dot.partly { background: var(--vscode-charts-yellow); }
    .dot.fully { background: var(--vscode-charts-green); }
    .dot.screen { background: transparent; border: 1px solid var(--vscode-descriptionForeground); }
    .test-class { border-left: 2px solid var(--vscode-charts-blue); padding-left: 8px; margin-bottom: 10px; }
    .class-name { text-transform: none; letter-spacing: 0; }
    .method { margin: 4px 0 6px; }
    .method-name { font-family: var(--vscode-editor-font-family); font-size: 12px; padding-left: 12px; }
    .actions { display: flex; flex-direction: column; gap: 6px; margin-top: 14px; }
    .actions button { padding: 6px; border-radius: 3px; border: 0; cursor: pointer; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .actions button:hover { background: var(--vscode-button-hoverBackground); }
    .actions button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
    .actions button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .card-top { display: flex; justify-content: space-between; gap: 8px; }
    .mark { width: 10px; flex: none; text-align: center; font-weight: 700; }
    .mark.differs { color: var(--vscode-charts-yellow); }
    .mark.only-in-org { color: var(--vscode-charts-red); }
    .mark.only-in-source { color: var(--vscode-charts-blue); }`;

/** The sidebar: readiness card, the open test class, then the org's Flows grouped by coverage. */
export function sidebarHtml(state: SidebarState, assets: { cspSource: string; nonce: string }): string {
  let body: string;
  if (state.kind === 'loading') {
    body = `<p class="muted">Reading Flow coverage${state.org ? ` from ${escapeHtml(state.org)}` : ''}…</p>`;
  } else if (state.kind === 'error') {
    body = `<p class="bad">Flow coverage couldn't be read.</p><p class="muted">${escapeHtml(state.message)}</p>`;
  } else {
    body = [
      readinessCard(
        state.org,
        state.report,
        state.drift?.snapshot ? ago(state.drift.snapshot.takenAt, state.now) : undefined,
        lastRunText(state.lastRun, state.running, state.now),
      ),
      state.testClass ? testClassSection(state.testClass, state.running) : '',
      flowGroups(state.report),
      driftGroup(state.drift, state.driftError),
    ].join('\n');
  }
  const script = `<script nonce="${assets.nonce}">
  const vscode = acquireVsCodeApi();
  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-message]');
    if (target) vscode.postMessage(JSON.parse(target.dataset.message));
  });
</script>`;
  const running = state.kind === 'ready' && state.running;
  const runLocal = running
    ? ''
    : `<button class="secondary" data-message="${data({ type: 'runLocalTests' })}" title="Run every local test in the org with code coverage, then refresh">Run local tests</button>`;
  const actions = `<div class="actions">
  <button data-message="${data({ type: 'takeSnapshot' })}" title="Save a snapshot of the org to the ledger, as sf flowcov snapshot does">Take snapshot</button>
  ${runLocal}
  <button class="secondary" data-message="${data({ type: 'refresh' })}">Check readiness</button>
</div>`;
  return webviewPage('Flow Coverage', `${body}\n${actions}\n${script}`, assets, CSS);
}
