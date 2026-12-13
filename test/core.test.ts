import type { FlowCoverage, FlowDiagramGraph, TestMethodCoverage, TestMethodFlow } from 'sf-flow-coverage';
import { describe, expect, it, vi } from 'vitest';
import { blankCommentsAndStrings, findTestClass } from '../src/core/apexTests.js';
import { type CoverageApi, TestCoverageCache, type TestFlowView } from '../src/core/coverage.js';
import { diagramHtml, escapeHtml } from '../src/core/diagramHtml.js';
import { classLens, methodLenses } from '../src/core/lenses.js';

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

const graph: FlowDiagramGraph = { nodes: [{ name: 'a', label: 'A', type: 'Assignment' }], edges: [] };

function fakeApi(overrides: Partial<CoverageApi> = {}): CoverageApi {
  return {
    getTestMethodCoverage: vi.fn(async () => [method('createsTask', [flow()])]),
    getFlowCoverage: vi.fn(
      async () =>
        [
          {
            flowName: 'Account_Flow',
            flowVersionId: '301000000000001',
            elementsCovered: 4,
            coveredElementNames: ['a', 'b', 'c', 'd'],
          },
        ] as FlowCoverage[],
    ),
    getFlowDiagramGraph: vi.fn(async () => graph),
    ...overrides,
  };
}

describe('TestCoverageCache', () => {
  it('reads each class once, finds methods without case, and reads again after clear', async () => {
    const api = fakeApi();
    const cache = new TestCoverageCache(async () => api, vi.fn());
    expect((await cache.method('accountflowtest', 'CREATESTASK'))?.methodName).toBe('createsTask');
    expect(await cache.method('AccountFlowTest', 'other')).toBeUndefined();
    expect(api.getTestMethodCoverage).toHaveBeenCalledTimes(1);
    cache.clear();
    await cache.methods('AccountFlowTest');
    expect(api.getTestMethodCoverage).toHaveBeenCalledTimes(2);
  });

  it("doesn't keep a failed read", async () => {
    const getTestMethodCoverage = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
    const cache = new TestCoverageCache(async () => fakeApi({ getTestMethodCoverage }), vi.fn());
    await expect(cache.methods('AccountFlowTest')).rejects.toThrow('offline');
    await expect(cache.methods('AccountFlowTest')).resolves.toEqual([]);
  });

  it("draws the Flow with this test's elements and all tests' elements, from the same version", async () => {
    const draw = vi.fn(() => 'flowchart TD');
    const cache = new TestCoverageCache(
      async () => fakeApi(),
      async () => draw,
    );
    const view = await cache.flowView('AccountFlowTest', 'createsTask', 'account_flow');
    expect(draw).toHaveBeenCalledWith(graph, ['a', 'b'], ['a', 'b', 'c', 'd']);
    expect(view).toMatchObject({ mermaid: 'flowchart TD', elementsCoveredByAnyTest: 4, methodName: 'createsTask' });
  });

  it('says why a Flow is not drawn, and draws without the all-tests list when the org lacks it', async () => {
    const draw = vi.fn(() => 'flowchart TD');
    const noGraph = new TestCoverageCache(
      async () => fakeApi({ getFlowDiagramGraph: async () => undefined, getFlowCoverage: async () => [] }),
      vi.fn(),
    );
    const view = await noGraph.flowView('AccountFlowTest', 'createsTask', 'Account_Flow');
    expect(view?.note).toContain("couldn't be read");
    expect(view?.elementsCoveredByAnyTest).toBeUndefined();

    const noNames = new TestCoverageCache(
      async () =>
        fakeApi({
          getTestMethodCoverage: async () => [method('createsTask', [flow({ coveredElementNames: undefined })])],
        }),
      vi.fn(),
    );
    const noAllTests = new TestCoverageCache(
      async () => fakeApi({ getFlowCoverage: async () => [] }),
      async () => draw,
    );
    await noAllTests.flowView('AccountFlowTest', 'createsTask', 'Account_Flow');
    expect(draw).toHaveBeenCalledWith(graph, ['a', 'b'], []);

    expect((await noNames.flowView('AccountFlowTest', 'createsTask', 'Account_Flow'))?.note).toContain("didn't report");

    const tooBig = new TestCoverageCache(
      async () => fakeApi(),
      async () => () => undefined,
    );
    expect((await tooBig.flowView('AccountFlowTest', 'createsTask', 'Account_Flow'))?.note).toContain('too many');

    expect(await tooBig.flowView('AccountFlowTest', 'createsTask', 'Missing')).toBeUndefined();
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
