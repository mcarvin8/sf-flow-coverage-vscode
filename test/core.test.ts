import type {
  DriftFlow,
  DriftResult,
  FlowCoverage,
  FlowDiagramGraph,
  FlowFileCoverageReport,
  LedgerSnapshot,
  ReadinessResult,
  ScaffoldResult,
  TestMethodCoverage,
  TestMethodFlow,
} from 'sf-flow-coverage';
import { describe, expect, it, vi } from 'vitest';
import { blankCommentsAndStrings, findTestClass } from '../src/core/apexTests.js';
import {
  type ConnectedOrg,
  type CoverageApi,
  type Flowcov,
  TestCoverageCache,
  type TestFlowView,
} from '../src/core/coverage.js';
import { diagramHtml, escapeHtml, flowHtml } from '../src/core/diagramHtml.js';
import { flowFileMarks, flowNameOf } from '../src/core/flowMarks.js';
import { classLens, methodLenses } from '../src/core/lenses.js';
import { canScaffold, scaffoldableFlows, scaffoldSummary } from '../src/core/scaffold.js';
import { ago, sidebarHtml } from '../src/core/sidebar.js';
import { statusBarMessage, statusBarView } from '../src/core/statusBar.js';

describe('findTestClass', () => {
  it('finds the test class and its @IsTest and testMethod methods, with their lines', () => {
    const source = `/** Tests for the Account Flow. */
@IsTest(SeeAllData=false)
private class AccountFlowTest {
  @TestSetup
  static void setup() {}

  @isTest
  static void createsTask() {
    String s = 'not a method(';
  }

  @IsTest(SeeAllData=true) @SuppressWarnings('PMD')
  private static List<Account> withAnnotations() { return null; }

  static testMethod void legacy() {}

  // @IsTest static void commentedOut() {}
  /* @IsTest
     static void blockCommented() {} */
  private static void helper() {}

  @IsTest
  private class Inner {}
}`;
    expect(findTestClass(source)).toEqual({
      name: 'AccountFlowTest',
      line: 2,
      methods: [
        { name: 'createsTask', line: 7 },
        { name: 'withAnnotations', line: 12 },
        { name: 'legacy', line: 14 },
      ],
    });
  });

  it('lists a method marked both ways once', () => {
    expect(findTestClass('@IsTest class T {\n  @IsTest static testMethod void both() {}\n}')?.methods).toEqual([
      { name: 'both', line: 1 },
    ]);
  });

  it('ignores classes that are not test classes', () => {
    expect(findTestClass('public class Service { @IsTest static void notReally() {} }')).toBeUndefined();
    expect(findTestClass('// @IsTest\npublic class Service {}')).toBeUndefined();
    expect(findTestClass('trigger T on Account (before insert) {}')).toBeUndefined();
  });

  it('keeps offsets when blanking comments and strings', () => {
    const source = "a // b\nc /* d\ne */ 'f\\'g' h";
    const blanked = blankCommentsAndStrings(source);
    expect(blanked).toHaveLength(source.length);
    expect(blanked).toBe('a     \nc     \n            h');
  });
});

const flow = (overrides: Partial<TestMethodFlow> = {}): TestMethodFlow => ({
  flowName: 'Account_Flow',
  flowVersionId: '301000000000001AAA',
  versionNumber: 3,
  processType: 'AutoLaunchedFlow',
  status: 'Active',
  counted: true,
  elementsCovered: 2,
  elementsTotal: 5,
  coveredElementNames: ['a', 'b'],
  ...overrides,
});

const method = (methodName: string, flows: TestMethodFlow[]): TestMethodCoverage => ({
  className: 'AccountFlowTest',
  methodName,
  flows,
});

describe('methodLenses', () => {
  it('labels each Flow the method runs, and links it to the diagram', () => {
    const lenses = methodLenses(
      method('createsTask', [flow(), flow({ flowName: 'Screen', counted: false, versionNumber: undefined })]),
    );
    expect(lenses).toEqual([
      {
        title: 'Account_Flow: 2 of 5 elements',
        tooltip: 'This test ran 2 of the 5 elements of Account_Flow version 3. Click to open its diagram.',
        flowName: 'Account_Flow',
      },
      {
        title: 'Screen: 2 of 5 elements',
        tooltip:
          "This test ran 2 of the 5 elements of Screen. This Flow type doesn't count toward Salesforce's Flow coverage requirement. Click to open its diagram.",
        flowName: 'Screen',
      },
    ]);
  });

  it('says when the method runs no Flow', () => {
    expect(methodLenses(undefined)).toEqual([
      { title: 'Runs no Flows', tooltip: 'Its last run with code coverage ran no Flow.' },
    ]);
    expect(methodLenses(method('x', []))[0].title).toBe('Runs no Flows');
  });
});

describe('classLens', () => {
  it('names the org and counts methods and distinct Flows', () => {
    expect(
      classLens(
        [method('a', [flow()]), method('b', [flow({ flowName: 'ACCOUNT_FLOW' }), flow({ flowName: 'Other' })])],
        'dev',
      ).title,
    ).toBe('Flow coverage from dev: 2 test methods run 2 Flows');
    expect(classLens([method('a', [flow()])], 'dev').title).toBe('Flow coverage from dev: 1 test method run 1 Flow');
    expect(classLens([], 'dev').title).toBe('Flow coverage from dev: no Flows run');
  });
});

const readinessFlow = (flowName: string, covered: boolean, elementCoveragePercent: number) => ({
  flowName,
  processType: 'AutoLaunchedFlow',
  versionNumber: 2,
  covered,
  elementCoveragePercent,
  tests: [],
});

function report(overrides: Partial<ReadinessResult> = {}): ReadinessResult {
  return {
    threshold: 75,
    thresholdAssumed: true,
    totalFlows: 4,
    coveredFlows: 3,
    uncoveredFlows: 1,
    coveragePercent: 75,
    salesforceCoveragePercent: 82.4,
    coveredInactiveVersions: 1,
    ready: true,
    flowsNeeded: 0,
    processBuilderProcesses: 0,
    warnings: [],
    flows: [
      readinessFlow('Case_Escalation', false, 0),
      readinessFlow('Account_<Discount>', true, 78),
      readinessFlow('Lead_Router', true, 100),
    ],
    screenFlows: [{ flowName: 'Intake_Screen', processType: 'Flow' } as ReadinessResult['screenFlows'][number]],
    ...overrides,
  };
}

const graph: FlowDiagramGraph = { nodes: [{ name: 'a', label: 'A', type: 'Assignment' }], edges: [] };

const allTests = {
  flowName: 'Account_Flow',
  flowVersionId: '301000000000001',
  covered: true,
  elementsCovered: 4,
  elementsTotal: 5,
  tests: [{ className: 'AccountFlowTest', methodName: 'createsTask' }],
  coveredElementNames: ['a', 'b', 'c', 'd'],
} as FlowCoverage;

function fakeApi(overrides: Partial<CoverageApi> = {}): CoverageApi {
  return {
    getTestMethodCoverage: vi.fn(async () => [method('createsTask', [flow()])]),
    getFlowCoverage: vi.fn(async () => [allTests]),
    getFlowDiagramGraph: vi.fn(async () => graph),
    ...overrides,
  } as CoverageApi;
}

const runner = {
  lastRun: vi.fn(async () => ({ endTime: '2026-12-13T09:00:00Z', running: false })),
} as unknown as ConnectedOrg['tests'];

const connected = (api: CoverageApi): ConnectedOrg => ({
  api,
  orgId: '00D000000000001AAA',
  username: 'ada@example.com',
  connection: { instanceUrl: 'https://example.my.salesforce.com' } as ConnectedOrg['connection'],
  tests: runner,
});

const snapshotAt = (takenAt: string) => ({ takenAt, trigger: 'ci' }) as LedgerSnapshot;

const driftResult = (flows: DriftFlow[]): DriftResult =>
  ({ flows, drifted: flows.some((f) => f.status !== 'matches'), warnings: [] }) as unknown as DriftResult;

const fileReport = (overrides: Partial<FlowFileCoverageReport> = {}): FlowFileCoverageReport => ({
  files: [
    {
      flowName: 'Account_Flow',
      path: 'force-app/main/default/flows/Account_Flow.flow-meta.xml',
      lines: [
        { line: 12, covered: true, element: 'Set_Rating', type: 'assignment' },
        { line: 30, covered: false, element: 'Is_Banking', type: 'decision' },
        { line: 51, covered: true, element: 'Update_Account', type: 'recordUpdate' },
      ],
    },
    {
      flowName: 'Lead_Flow',
      path: 'force-app/main/default/flows/Lead_Flow.flow-meta.xml',
      lines: [{ line: 9, covered: false, element: 'Assign', type: 'assignment' }],
    },
  ],
  skipped: [{ flowName: 'Case_Flow', reason: 'The org did not report which elements tests ran.' }],
  warnings: [
    'No Flow coverage recorded.',
    'Account_Flow: force-app/main/default/flows/Account_Flow.flow-meta.xml has 3 elements, but version 4 in the org has 4. Its line coverage may be off; retrieve or deploy the Flow so they match.',
  ],
  ...overrides,
});

const readers = {
  describe: vi.fn(),
  validationRules: vi.fn(),
  lookupFilters: vi.fn(),
  emailAlerts: vi.fn(),
  recordTypePicklists: vi.fn(),
} as unknown as ReturnType<Flowcov['orgScaffoldReaders']>;

const scaffoldResult = (overrides: Partial<ScaffoldResult> = {}): ScaffoldResult => ({
  created: [],
  skipped: [],
  inaccessibleFields: [],
  testPlans: [],
  ...overrides,
});

const createdTest = (flowName: string, todos: number) => ({
  flowName,
  className: `${flowName}_FlowTest`,
  path: `/p/classes/${flowName}_FlowTest.cls`,
  todos: Array.from({ length: todos }, () => ({}) as ScaffoldResult['created'][number]['todos'][number]),
});

function fakeFlowcov(overrides: Partial<Flowcov> = {}): Flowcov {
  return {
    buildReadinessReport: vi.fn(async () => report()),
    coverageDiagram: vi.fn(() => 'flowchart all'),
    testCoverageDiagram: vi.fn(() => 'flowchart one'),
    readSnapshots: vi.fn(async () => [snapshotAt('2026-12-12T10:00:00Z'), snapshotAt('2026-12-13T10:00:00Z')]),
    readSourceFlows: vi.fn(async () => ({ flows: new Map(), warnings: ['Skipped one'] })),
    driftFromSource: vi.fn(() => driftResult([{ flowName: 'A', status: 'differs' }])),
    takeSnapshot: vi.fn(async () => ({ snapshot: snapshotAt('2026-12-13T11:00:00Z'), file: 'ledger/x.json' })),
    scaffoldTests: vi.fn(async () => scaffoldResult()),
    buildFlowFileCoverage: vi.fn(async () => fileReport()),
    orgScaffoldReaders: vi.fn(() => readers),
    ...overrides,
  };
}

const cacheWith = (api: Partial<CoverageApi> = {}, flowcov: Partial<Flowcov> = {}) =>
  new TestCoverageCache(
    async () => connected(fakeApi(api)),
    async () => fakeFlowcov(flowcov),
  );

describe('TestCoverageCache', () => {
  it('reads each class once, finds methods without case, and reads again after clear', async () => {
    const api = fakeApi();
    const cache = new TestCoverageCache(
      async () => connected(api),
      async () => fakeFlowcov(),
    );
    expect((await cache.method('accountflowtest', 'CREATESTASK'))?.methodName).toBe('createsTask');
    expect(await cache.method('AccountFlowTest', 'other')).toBeUndefined();
    expect(api.getTestMethodCoverage).toHaveBeenCalledTimes(1);
    cache.clear();
    await cache.methods('AccountFlowTest');
    expect(api.getTestMethodCoverage).toHaveBeenCalledTimes(2);
  });

  it("doesn't keep a failed read", async () => {
    const getTestMethodCoverage = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
    const cache = cacheWith({ getTestMethodCoverage });
    await expect(cache.methods('AccountFlowTest')).rejects.toThrow('offline');
    await expect(cache.methods('AccountFlowTest')).resolves.toEqual([]);
  });

  it('builds the readiness report with sf-flow-coverage, once until cleared', async () => {
    const flowcov = fakeFlowcov();
    const api = fakeApi();
    const cache = new TestCoverageCache(
      async () => connected(api),
      async () => flowcov,
    );
    expect((await cache.readiness()).salesforceCoveragePercent).toBe(82.4);
    await cache.readiness();
    expect(flowcov.buildReadinessReport).toHaveBeenCalledTimes(1);
    expect(flowcov.buildReadinessReport).toHaveBeenCalledWith({ source: api });
    cache.clear();
    await cache.readiness();
    expect(flowcov.buildReadinessReport).toHaveBeenCalledTimes(2);
  });

  it('compares the latest snapshot with source, once until a Flow file changes', async () => {
    const flowcov = fakeFlowcov();
    const cache = new TestCoverageCache(
      async () => connected(fakeApi()),
      async () => flowcov,
    );
    const drift = await cache.drift('/p/flow-ledger', '/p');
    expect(flowcov.readSnapshots).toHaveBeenCalledWith('/p/flow-ledger', '00D000000000001AAA');
    expect(flowcov.driftFromSource).toHaveBeenCalledWith(
      snapshotAt('2026-12-13T10:00:00Z'),
      new Map(),
      { kind: 'source', projectDir: '/p' },
      ['Skipped one'],
    );
    expect(drift).toEqual({
      orgId: '00D000000000001AAA',
      snapshot: { takenAt: '2026-12-13T10:00:00Z', trigger: 'ci' },
      drift: driftResult([{ flowName: 'A', status: 'differs' }]),
    });
    await cache.drift('/p/flow-ledger', '/p');
    expect(flowcov.readSnapshots).toHaveBeenCalledTimes(1);
    cache.clearFlowFiles();
    await cache.drift('/p/flow-ledger', '/p');
    expect(flowcov.readSnapshots).toHaveBeenCalledTimes(2);
  });

  it('has no drift without a snapshot of the org, and passes on other ledger errors', async () => {
    const missing = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    expect(await cacheWith({}, { readSnapshots: async () => Promise.reject(missing) }).drift('l', 'p')).toEqual({
      orgId: '00D000000000001AAA',
    });
    expect(await cacheWith({}, { readSnapshots: async () => [] }).drift('l', 'p')).toEqual({
      orgId: '00D000000000001AAA',
    });
    await expect(
      cacheWith({}, { readSnapshots: async () => Promise.reject(new Error('bad JSON')) }).drift('l', 'p'),
    ).rejects.toThrow('bad JSON');
  });

  it('takes a snapshot of the signed-in org, then compares again', async () => {
    const flowcov = fakeFlowcov();
    const cache = new TestCoverageCache(
      async () => connected(fakeApi()),
      async () => flowcov,
    );
    await cache.drift('l', 'p');
    expect((await cache.takeSnapshot('l', 'p')).file).toBe('ledger/x.json');
    expect(flowcov.takeSnapshot).toHaveBeenCalledWith({
      connection: { instanceUrl: 'https://example.my.salesforce.com' },
      org: { orgId: '00D000000000001AAA', username: 'ada@example.com' },
      ledgerDir: 'l',
      projectDir: 'p',
    });
    await cache.drift('l', 'p');
    expect(flowcov.readSnapshots).toHaveBeenCalledTimes(2);
  });

  it("maps element coverage onto the project's Flow files once, until a Flow file changes", async () => {
    const flowcov = fakeFlowcov();
    const api = fakeApi();
    const cache = new TestCoverageCache(
      async () => connected(api),
      async () => flowcov,
    );
    expect(await cache.fileCoverage('/p')).toEqual(fileReport());
    await cache.fileCoverage('/p');
    expect(flowcov.buildFlowFileCoverage).toHaveBeenCalledTimes(1);
    expect(flowcov.buildFlowFileCoverage).toHaveBeenCalledWith({ source: api, projectDir: '/p' });
    cache.clearFlowFiles();
    await cache.fileCoverage('/p');
    cache.clear();
    await cache.fileCoverage('/p');
    expect(flowcov.buildFlowFileCoverage).toHaveBeenCalledTimes(3);
  });

  it("reads when the org's tests last ran once, until cleared, and gives the org's test runner", async () => {
    const cache = cacheWith();
    expect(await cache.lastRun()).toEqual({ endTime: '2026-12-13T09:00:00Z', running: false });
    await cache.lastRun();
    expect(runner.lastRun).toHaveBeenCalledTimes(1);
    cache.clear();
    await cache.lastRun();
    expect(runner.lastRun).toHaveBeenCalledTimes(2);
    expect(await cache.tests()).toBe(runner);
  });

  it("scaffolds tests with the org's readers, as sf flowcov scaffold --target-org does", async () => {
    const flowcov = fakeFlowcov();
    const org = connected(fakeApi());
    const cache = new TestCoverageCache(
      async () => org,
      async () => flowcov,
    );
    expect(await cache.scaffold(['Case_Escalation'], '/p')).toEqual(scaffoldResult());
    expect(flowcov.orgScaffoldReaders).toHaveBeenCalledWith(org.connection);
    expect(flowcov.scaffoldTests).toHaveBeenCalledWith({
      flowNames: ['Case_Escalation'],
      projectDir: '/p',
      ...readers,
    });
  });

  it("draws the Flow with this test's elements and all tests' elements, from the same version", async () => {
    const testCoverageDiagram = vi.fn(() => 'flowchart one');
    const view = await cacheWith({}, { testCoverageDiagram }).testFlowView(
      'AccountFlowTest',
      'createsTask',
      'account_flow',
    );
    expect(testCoverageDiagram).toHaveBeenCalledWith(graph, ['a', 'b'], ['a', 'b', 'c', 'd']);
    expect(view).toMatchObject({ mermaid: 'flowchart one', elementsCoveredByAnyTest: 4, methodName: 'createsTask' });
    expect(await cacheWith().testFlowView('AccountFlowTest', 'createsTask', 'Missing')).toBeUndefined();
  });

  it('draws the Flow as all tests see it', async () => {
    const coverageDiagram = vi.fn(() => 'flowchart all');
    const view = await cacheWith({}, { coverageDiagram }).flowView('Account_Flow');
    expect(coverageDiagram).toHaveBeenCalledWith(graph, ['a', 'b', 'c', 'd']);
    expect(view).toEqual({ flow: allTests, mermaid: 'flowchart all' });
    expect(await cacheWith({ getFlowCoverage: async () => [] }).flowView('Gone')).toBeUndefined();
  });

  it('says why a Flow is not drawn, and draws without the all-tests list when the org lacks it', async () => {
    const view = await cacheWith({
      getFlowDiagramGraph: async () => undefined,
      getFlowCoverage: async () => [],
    }).testFlowView('AccountFlowTest', 'createsTask', 'Account_Flow');
    expect(view?.note).toContain("couldn't be read");
    expect(view?.elementsCoveredByAnyTest).toBeUndefined();

    const testCoverageDiagram = vi.fn(() => 'flowchart one');
    await cacheWith({ getFlowCoverage: async () => [] }, { testCoverageDiagram }).testFlowView(
      'AccountFlowTest',
      'createsTask',
      'Account_Flow',
    );
    expect(testCoverageDiagram).toHaveBeenCalledWith(graph, ['a', 'b'], []);

    const noNames = cacheWith({
      getTestMethodCoverage: async () => [method('createsTask', [flow({ coveredElementNames: undefined })])],
    });
    expect((await noNames.testFlowView('AccountFlowTest', 'createsTask', 'Account_Flow'))?.note).toContain(
      "didn't report",
    );

    const tooBig = cacheWith({}, { coverageDiagram: () => undefined });
    expect((await tooBig.flowView('Account_Flow'))?.note).toContain('too many');
  });
});

describe('diagramHtml', () => {
  const assets = { mermaidUri: 'vscode-resource:/mermaid.min.js', cspSource: 'vscode-resource:', nonce: 'n0nce' };
  const view: TestFlowView = {
    className: 'AccountFlowTest',
    methodName: 'createsTask',
    flow: flow(),
    elementsCoveredByAnyTest: 4,
    mermaid: 'flowchart TD\n  e0["✅ A<br/>x"]',
  };

  it('shows the legend, the counts, and the diagram for Mermaid to draw', () => {
    const html = diagramHtml(view, assets);
    expect(html).toContain('<h2>Account_Flow version 3</h2>');
    expect(html).toContain('ran 2 of 5 elements. All tests together ran 4 of 5.');
    expect(html).toContain('🔷 Run only by other tests');
    expect(html).toContain('<pre class="mermaid">flowchart TD\n  e0[&quot;✅ A&lt;br/&gt;x&quot;]</pre>');
    expect(html).toContain(`script-src 'nonce-n0nce'`);
    expect(html).toContain('<script nonce="n0nce" src="vscode-resource:/mermaid.min.js">');
  });

  it('shows why a Flow is not drawn, without scripts', () => {
    const html = diagramHtml(
      { ...view, flow: flow({ counted: false, versionNumber: undefined }), mermaid: undefined, note: 'Too <big>.' },
      assets,
    );
    expect(html).toContain('<h2>Account_Flow</h2>');
    expect(html).toContain("doesn't count toward");
    expect(html).toContain('<p class="note">Too &lt;big&gt;.</p>');
    expect(html).not.toContain('<script');
    expect(diagramHtml({ ...view, elementsCoveredByAnyTest: undefined, mermaid: undefined }, assets)).not.toContain(
      'All tests',
    );
  });

  it('escapes HTML', () => {
    expect(escapeHtml(`<a href="x">&</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
  });
});

describe('flowHtml', () => {
  const assets = { mermaidUri: 'vscode-resource:/mermaid.min.js', cspSource: 'vscode-resource:', nonce: 'n0nce' };

  it('shows the tests that run the Flow, and its diagram', () => {
    const html = flowHtml({ flow: allTests, mermaid: 'flowchart all' }, true, assets);
    expect(html).toContain('1 test method together ran 4 of 5 elements.');
    expect(html).toContain('<li><code>AccountFlowTest.createsTask</code></li>');
    expect(html).toContain('✅ Run by a test');
    expect(html).not.toContain("doesn't count");
    const two = { ...allTests, tests: [...allTests.tests, { className: 'Other', methodName: 'run' }] };
    expect(flowHtml({ flow: two }, true, assets)).toContain('2 test methods together ran');
  });

  it('says when no test runs the Flow, without a diagram', () => {
    const html = flowHtml(
      { flow: { ...allTests, covered: false, tests: [], versionNumber: 4 } as FlowCoverage },
      false,
      assets,
    );
    expect(html).toContain('<h2>Account_Flow version 4</h2>');
    expect(html).toContain('No Apex test runs this Flow.');
    expect(html).toContain("doesn't count toward");
    expect(html).not.toContain('Tests that run it');
    expect(html).not.toContain('<script');
  });
});

const NOW = Date.parse('2026-12-13T12:00:00Z');

describe('sidebarHtml', () => {
  const assets = { cspSource: 'vscode-resource:', nonce: 'n0nce' };
  const messageOf = (html: string, text: string) => {
    // The nearest data-message before the text: the button the text is in.
    const before = html.slice(0, html.indexOf(text));
    const attribute = [...before.matchAll(/data-message="([^"]*)"/g)].at(-1)?.[1] ?? '';
    return JSON.parse(
      attribute
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>'),
    );
  };

  it("shows Salesforce's coverage against the threshold, and the Flows grouped by coverage", () => {
    const html = sidebarHtml({ kind: 'ready', org: 'dev', report: report(), now: NOW }, assets);
    expect(html).toContain('<span class="percent">82.4%</span>');
    expect(html).toContain('✓ Ready to deploy as active');
    expect(html).toContain('style="width:82.4%"');
    expect(html).toContain('style="left:75%"');
    expect(html).toContain(
      '3 of 4 active counted Flows have a test, plus 1 inactive version with coverage · threshold 75% (assumed)',
    );
    expect(html).toMatch(/<details open class="group">\s*<summary><span>No test<\/span><span class="count">1<\/span>/);
    expect(html).toContain('Account_&lt;Discount&gt;</span><span class="count">78% of elements</span>');
    expect(html).toMatch(/<details class="group">\s*<summary><span>Fully covered<\/span><span class="count">1<\/span>/);
    expect(html).toContain('<span>Screen Flows · test by hand</span><span class="count">1</span>');
    expect(messageOf(html, 'Account_&lt;Discount&gt;</span>')).toEqual({
      type: 'openFlow',
      flowName: 'Account_<Discount>',
      counted: true,
    });
    expect(messageOf(html, 'Intake_Screen</span>')).toEqual({
      type: 'openFlow',
      flowName: 'Intake_Screen',
      counted: false,
    });
    expect(messageOf(html, '>Check readiness')).toEqual({ type: 'refresh' });
    expect(html).toContain(`<script nonce="n0nce">`);
    expect(html).not.toContain('Open test');
  });

  it('says how many Flows still need a test, with warnings and empty groups', () => {
    const html = sidebarHtml(
      {
        kind: 'ready',
        org: 'dev',
        now: NOW,
        report: report({
          ready: false,
          flowsNeeded: 2,
          thresholdAssumed: false,
          coveredInactiveVersions: 0,
          warnings: ['No Flow coverage <recorded>.'],
          flows: [],
          screenFlows: [],
        }),
      },
      assets,
    );
    expect(html).toContain('✗ 2 more Flows need a test');
    expect(html).toContain('have a test · threshold 75%</div>');
    expect(html).toContain('⚠ No Flow coverage &lt;recorded&gt;.');
    expect(html).toContain('Every counted Flow has a test.');
    expect(html).toContain('No active screen Flows.');
    expect(
      sidebarHtml({ kind: 'ready', org: 'dev', report: report({ ready: false, flowsNeeded: 1 }), now: NOW }, assets),
    ).toContain('✗ 1 more Flow needs a test');
  });

  it('shows the open test class, each method with the Flows it runs', () => {
    const html = sidebarHtml(
      {
        kind: 'ready',
        org: 'dev',
        now: NOW,
        report: report(),
        testClass: {
          name: 'AccountFlowTest',
          methods: [
            {
              name: 'createsTask',
              coverage: method('createsTask', [
                flow(),
                flow({ flowName: 'Empty', elementsTotal: 0, elementsCovered: 0 }),
              ]),
            },
            { name: 'noFlows' },
          ],
        },
      },
      assets,
    );
    expect(html).toContain(
      '<span>Open test · <span class="class-name">AccountFlowTest</span></span><span class="count">2 methods</span>',
    );
    expect(html).toContain('<span class="count">2 / 5</span>');
    expect(html).toContain('style="width:40%"');
    expect(html).toContain('style="width:0%"');
    expect(html).toContain('<div class="row muted">Runs no Flows</div>');
    expect(messageOf(html, 'Account_Flow</span>')).toEqual({
      type: 'openTestFlow',
      className: 'AccountFlowTest',
      methodName: 'createsTask',
      flowName: 'Account_Flow',
    });
  });

  it('shows loading and errors', () => {
    expect(sidebarHtml({ kind: 'loading', org: 'dev' }, assets)).toContain('Reading Flow coverage from dev…');
    expect(sidebarHtml({ kind: 'loading' }, assets)).toContain('Reading Flow coverage…');
    const error = sidebarHtml({ kind: 'error', message: 'No <org>.' }, assets);
    expect(error).toContain("Flow coverage couldn't be read.");
    expect(error).toContain('No &lt;org&gt;.');
  });
});

describe('ago', () => {
  it('says how long ago, in the largest whole unit', () => {
    expect(ago('2026-12-13T11:59:30Z', NOW)).toBe('just now');
    expect(ago('2026-12-13T11:55:00Z', NOW)).toBe('5 min ago');
    expect(ago('2026-12-13T10:00:00Z', NOW)).toBe('2h ago');
    expect(ago('2026-12-12T10:00:00Z', NOW)).toBe('1 day ago');
    expect(ago('2026-12-10T10:00:00Z', NOW)).toBe('3 days ago');
  });
});

describe('sidebar drift', () => {
  const assets = { cspSource: 'vscode-resource:', nonce: 'n0nce' };
  const ready = (extra: object) =>
    sidebarHtml({ kind: 'ready', org: 'dev', report: report(), now: NOW, ...extra }, assets);

  it("shows the snapshot's age and the Flows that differ from source, linked to their files", () => {
    const html = ready({
      drift: {
        orgId: '00D1',
        snapshot: { takenAt: '2026-12-13T10:00:00Z', trigger: 'ci' },
        drift: driftResult([
          { flowName: 'Same', status: 'matches', path: 'flows/Same.flow-meta.xml' },
          { flowName: 'Lead_<Assignment>', status: 'differs', path: 'flows/Lead.flow-meta.xml' },
          { flowName: 'Legacy_Router', status: 'only-in-org' },
          { flowName: 'New_Flow', status: 'only-in-source', path: 'flows/New_Flow.flow-meta.xml' },
          { flowName: 'Unreadable', status: 'unknown' },
        ]),
      },
    });
    expect(html).toContain('<span>snapshot 2h ago</span>');
    expect(html).toMatch(/<summary><span>Drift from source<\/span><span class="count">3<\/span>/);
    expect(html).toContain('Lead_&lt;Assignment&gt;</span><span class="count">differs</span>');
    expect(html).toContain('Legacy_Router</span><span class="count">org only</span>');
    expect(html).toContain('New_Flow</span><span class="count">source only</span>');
    expect(html).not.toContain('Same</span>');
    expect(html).not.toContain('Unreadable');
    const before = (text: string) => {
      const head = html.slice(0, html.indexOf(text));
      const attribute = [...head.matchAll(/data-message="([^"]*)"/g)].at(-1)?.[1] ?? '';
      return JSON.parse(attribute.replace(/&quot;/g, '"'));
    };
    expect(before('Lead_&lt;Assignment&gt;</span>')).toEqual({ type: 'openFile', path: 'flows/Lead.flow-meta.xml' });
    expect(before('Legacy_Router</span>')).toEqual({ type: 'openFlow', flowName: 'Legacy_Router', counted: true });
    expect(before('>Take snapshot')).toEqual({ type: 'takeSnapshot' });
  });

  it('says when every Flow matches, when there is no snapshot, and when the ledger cannot be read', () => {
    const matching = ready({
      drift: {
        orgId: '00D1',
        snapshot: { takenAt: '2026-12-13T11:59:59Z', trigger: 'manual' },
        drift: driftResult([]),
      },
    });
    expect(matching).toContain('Every Flow matches source.');
    expect(matching).toContain('snapshot just now');
    const none = ready({ drift: { orgId: '00D1' } });
    expect(none).toContain('No snapshot of this org in the ledger yet.');
    expect(none).not.toContain('<span>snapshot');
    expect(ready({ driftError: 'bad <JSON>' })).toContain("The ledger couldn't be read: bad &lt;JSON&gt;");
  });
});

describe('scaffold', () => {
  it('offers the Flows with no test that the project can have, leaving out managed ones', () => {
    const flows = report({
      flows: [
        readinessFlow('Case_Escalation', false, 0),
        readinessFlow('ns__Managed', false, 0),
        readinessFlow('Lead_Router', true, 100),
      ],
    });
    expect(scaffoldableFlows(flows)).toEqual(['Case_Escalation']);
    expect(canScaffold('Case_Escalation')).toBe(true);
    expect(canScaffold('ns__Managed')).toBe(false);
  });

  it('sums up one class with its TODOs, and the class to open', () => {
    expect(scaffoldSummary(scaffoldResult({ created: [createdTest('Case_Escalation', 3)] }))).toEqual({
      message:
        'Created Case_Escalation_FlowTest for Case_Escalation with 3 TODOs to fill in. Use Deploy & run above the class to deploy it and see its Flow coverage.',
      warnings: [],
      files: ['/p/classes/Case_Escalation_FlowTest.cls'],
    });
    expect(scaffoldSummary(scaffoldResult({ created: [createdTest('A', 1)] })).message).toContain('with 1 TODO to');
    expect(scaffoldSummary(scaffoldResult({ created: [createdTest('A', 0)] })).message).toBe(
      'Created A_FlowTest for A. Use Deploy & run above the class to deploy it and see its Flow coverage.',
    );
  });

  it('sums up several classes, and warns about skipped Flows and fields the user cannot see', () => {
    const summary = scaffoldSummary(
      scaffoldResult({
        created: [createdTest('A', 1), createdTest('B', 2)],
        skipped: [{ flowName: 'C', reason: 'the test class already exists' }],
        inaccessibleFields: [{ flowName: 'A', object: 'Account', fields: ['Secret__c', 'Hidden__c'] }],
      }),
    );
    expect(summary.message).toBe(
      'Created 2 test classes with 3 TODOs to fill in. Use Deploy & run above each class to deploy it and see its Flow coverage.',
    );
    expect(summary.files).toHaveLength(2);
    expect(summary.warnings).toEqual([
      'Skipped C: the test class already exists',
      expect.stringContaining("A uses Account fields you can't see: Secret__c, Hidden__c."),
    ]);
    expect(
      scaffoldSummary(scaffoldResult({ skipped: [{ flowName: 'C', reason: 'no file' }] })).message,
    ).toBeUndefined();
  });
});

describe('statusBarView', () => {
  it("shows Salesforce's coverage when the org is ready", () => {
    expect(statusBarView('dev', report())).toEqual({
      text: '$(pass) Flows 82.4%',
      tooltip:
        'Flow coverage of dev: 82.4%, as Salesforce calculates it for deploying Flows as active. That meets the 75% (assumed) threshold. Click to open the Flow Coverage sidebar.',
      warning: false,
    });
  });

  it('shows the threshold and how many Flows need a test when it is not', () => {
    const view = statusBarView(
      'dev',
      report({ ready: false, flowsNeeded: 2, salesforceCoveragePercent: 60, thresholdAssumed: false }),
    );
    expect(view.text).toBe('$(warning) Flows 60% / 75%');
    expect(view.tooltip).toContain('below the 75% threshold. 2 more Flows need a test.');
    expect(view.warning).toBe(true);
    expect(statusBarView('dev', report({ ready: false, flowsNeeded: 1 })).tooltip).toContain(
      '1 more Flow needs a test.',
    );
  });

  it('shows loading and errors', () => {
    expect(statusBarMessage('loading', 'dev')).toEqual({
      text: '$(sync~spin) Flows',
      tooltip: 'Reading Flow coverage from dev…',
      warning: false,
    });
    expect(statusBarMessage('loading').tooltip).toBe('Reading Flow coverage…');
    expect(statusBarMessage('error', 'offline')).toEqual({
      text: '$(error) Flows',
      tooltip: "Flow coverage couldn't be read: offline. Click to open the Flow Coverage sidebar.",
      warning: true,
    });
    expect(statusBarMessage('error').tooltip).toBe(
      "Flow coverage couldn't be read. Click to open the Flow Coverage sidebar.",
    );
  });
});

describe('scaffolding from the sidebar and the Flow page', () => {
  const assets = { mermaidUri: 'vscode-resource:/mermaid.min.js', cspSource: 'vscode-resource:', nonce: 'n0nce' };
  const messages = (html: string) =>
    [...html.matchAll(/data-message="([^"]*)"/g)].map((m) => JSON.parse((m[1] ?? '').replace(/&quot;/g, '"')));

  it('offers a test for each Flow with no test, and for all of them when there are several', () => {
    const one = sidebarHtml({ kind: 'ready', org: 'dev', report: report(), now: NOW }, assets);
    expect(one).toContain('aria-label="Scaffold an Apex test for Case_Escalation">+ Test</button>');
    expect(messages(one)).toContainEqual({ type: 'scaffold', flowNames: ['Case_Escalation'] });
    expect(one).not.toContain('Scaffold tests for all');

    const several = sidebarHtml(
      {
        kind: 'ready',
        org: 'dev',
        now: NOW,
        report: report({
          flows: [
            readinessFlow('Case_Escalation', false, 0),
            readinessFlow('Lead_Untested', false, 0),
            readinessFlow('ns__Managed', false, 0),
          ],
        }),
      },
      assets,
    );
    expect(several).toContain('>Scaffold tests for all 2</button>');
    expect(messages(several)).toContainEqual({ type: 'scaffold', flowNames: ['Case_Escalation', 'Lead_Untested'] });
    expect(messages(several)).not.toContainEqual({ type: 'scaffold', flowNames: ['ns__Managed'] });
  });

  it('offers a test on the page of a Flow no test runs', () => {
    const uncovered = { flow: { ...allTests, covered: false, tests: [] } as FlowCoverage };
    const html = flowHtml(uncovered, true, assets, true);
    expect(html).toContain('>Scaffold an Apex test</button>');
    expect(messages(html)).toEqual([{ type: 'scaffold', flowNames: ['Account_Flow'] }]);
    expect(html).toContain('<script nonce="n0nce">');
    expect(flowHtml(uncovered, true, assets)).not.toContain('Scaffold');
    expect(flowHtml({ flow: allTests }, true, assets, true)).not.toContain('Scaffold an Apex test');
  });
});

describe('flowFileMarks', () => {
  it('names the Flow from its file', () => {
    expect(flowNameOf(String.raw`force-app\flows\Account_Flow.flow-meta.xml`)).toBe('Account_Flow');
    expect(flowNameOf('classes/A.cls')).toBeUndefined();
  });

  it('marks each element run by a test or by none, with a summary and the warnings about this Flow', () => {
    const marks = flowFileMarks(
      fileReport(),
      String.raw`force-app\main\default\flows\account_flow.flow-meta.xml`,
      'dev',
    );
    expect(marks).toEqual({
      flowName: 'Account_Flow',
      covered: [
        { line: 11, hover: '✅ Assignment Set_Rating: run by a test in dev' },
        { line: 50, hover: '✅ Record Update Update_Account: run by a test in dev' },
      ],
      uncovered: [{ line: 29, hover: '❌ Decision Is_Banking: run by no test in dev' }],
      title: '⚠ Flow coverage: tests run 2 of 3 elements in dev',
      tooltip:
        'The org recorded this coverage at the last test run with code coverage. Click to open the Flow diagram.\n\n⚠ force-app/main/default/flows/Account_Flow.flow-meta.xml has 3 elements, but version 4 in the org has 4. Its line coverage may be off; retrieve or deploy the Flow so they match.',
      counted: true,
    });
  });

  it('says when no test runs the Flow', () => {
    const marks = flowFileMarks(fileReport(), 'force-app/main/default/flows/Lead_Flow.flow-meta.xml', 'dev');
    expect(marks?.title).toBe('Flow coverage: no test runs Lead_Flow in dev');
    expect(marks?.tooltip).not.toContain('⚠');
    expect(marks?.uncovered).toEqual([{ line: 8, hover: '❌ Assignment Assign: run by no test in dev' }]);
    const one = fileReport({
      files: [
        {
          flowName: 'Lead_Flow',
          path: 'flows/Lead_Flow.flow-meta.xml',
          lines: [{ line: 9, covered: true, element: 'Assign', type: 'assignment' }],
        },
      ],
    });
    expect(flowFileMarks(one, 'flows/Lead_Flow.flow-meta.xml', 'dev')?.title).toBe(
      'Flow coverage: tests run 1 of 1 element in dev',
    );
  });

  it('explains files with nothing to mark, and ignores other files', () => {
    const skipped = flowFileMarks(fileReport(), 'flows/Case_Flow.flow-meta.xml', 'dev');
    expect(skipped).toMatchObject({ flowName: 'Case_Flow', covered: [], uncovered: [], counted: false });
    expect(skipped?.title).toBe('Flow coverage: none to show');
    expect(skipped?.tooltip).toBe(
      'dev has no element coverage to show for this file: The org did not report which elements tests ran.',
    );
    expect(flowFileMarks(fileReport(), 'flows/Intake_Screen.flow-meta.xml', 'dev')?.tooltip).toContain(
      'dev has no active version of Intake_Screen that counts toward Flow coverage.',
    );
    expect(flowFileMarks(fileReport(), 'classes/A.cls', 'dev')).toBeUndefined();
  });
});

describe('sidebar test runs', () => {
  const assets = { cspSource: 'vscode-resource:', nonce: 'n0nce' };
  const testClass = { name: 'AccountFlowTest', methods: [{ name: 'createsTask' }] };
  const ready = (extra: object) =>
    sidebarHtml({ kind: 'ready', org: 'dev', report: report(), now: NOW, ...extra }, assets);
  const messages = (html: string) =>
    [...html.matchAll(/data-message="([^"]*)"/g)].map((m) => JSON.parse((m[1] ?? '').replace(/&quot;/g, '"')));

  it('says when the tests last ran, and offers to run the open class and the local tests', () => {
    const html = ready({ testClass, lastRun: { endTime: '2026-12-13T09:00:00Z', running: false } });
    expect(html).toContain('<div class="muted last-run">Tests last ran 3h ago</div>');
    expect(html).toContain('>▶ Run with coverage</button>');
    expect(html).toContain('>Run local tests</button>');
    expect(messages(html)).toContainEqual({ type: 'runTestClass', className: 'AccountFlowTest' });
    expect(html).toContain('>⇧ Deploy &amp; run</button>');
    expect(messages(html)).toContainEqual({ type: 'deployAndRunTestClass', className: 'AccountFlowTest' });
    expect(messages(html)).toContainEqual({ type: 'runLocalTests' });
  });

  it('says when tests are running, here or elsewhere, and hides the run buttons while this window runs them', () => {
    const here = ready({ testClass, running: true, lastRun: { running: true } });
    expect(here).toContain('Running tests in the org…');
    expect(here).not.toContain('Run with coverage');
    expect(here).not.toContain('Deploy &amp; run');
    expect(here).not.toContain('Run local tests');
    expect(ready({ lastRun: { running: true } })).toContain('Tests are running in the org. Refresh when they finish.');
    expect(ready({ lastRun: { running: false } })).toContain('No test runs in the org yet');
    expect(ready({})).not.toContain('class="muted last-run"');
  });
});
