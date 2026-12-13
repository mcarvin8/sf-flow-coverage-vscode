import type { FlowCoverage, FlowDiagramGraph, TestMethodCoverage, TestMethodFlow } from 'sf-flow-coverage' with {
  'resolution-mode': 'import',
};

/** What the extension reads from the org, all through sf-flow-coverage's OrgCoverageSource. */
export type CoverageApi = {
  getTestMethodCoverage(classNames: string[]): Promise<TestMethodCoverage[]>;
  getFlowCoverage(flowNames: string[]): Promise<FlowCoverage[]>;
  getFlowDiagramGraph(flowVersionId: string): Promise<FlowDiagramGraph | undefined>;
};

/** sf-flow-coverage's three-state diagram: this test, other tests only, no test. */
export type DrawDiagram = (
  graph: FlowDiagramGraph,
  thisTest: readonly string[],
  allTests: readonly string[],
) => string | undefined;

/** A Flow as one test method sees it, ready to show. */
export type TestFlowView = {
  className: string;
  methodName: string;
  flow: TestMethodFlow;
  /** Elements any test ran, this one included. Undefined when the org doesn't report the version. */
  elementsCoveredByAnyTest?: number;
  /** Mermaid source; undefined when the Flow can't be drawn, with the reason in `note`. */
  mermaid?: string;
  note?: string;
};

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** Salesforce Ids compare by their first 15 characters; the other 3 only encode case. */
const sameId = (a: string, b: string) => a.slice(0, 15) === b.slice(0, 15);

/**
 * Reads per-test Flow coverage from the org once per test class, until cleared. Every number comes
 * from sf-flow-coverage; this only looks things up and caches them.
 */
export class TestCoverageCache {
  private readonly classes = new Map<string, Promise<TestMethodCoverage[]>>();

  public constructor(
    private readonly api: () => Promise<CoverageApi>,
    private readonly draw: () => Promise<DrawDiagram>,
  ) {}

  /** The coverage of each method of the class that ran a Flow. A failed read isn't cached. */
  public methods(className: string): Promise<TestMethodCoverage[]> {
    const key = className.toLowerCase();
    let methods = this.classes.get(key);
    if (!methods) {
      methods = this.api().then((api) => api.getTestMethodCoverage([className]));
      this.classes.set(key, methods);
      methods.catch(() => this.classes.delete(key));
    }
    return methods;
  }

  /** The coverage of one test method; undefined when it ran no Flow. */
  public async method(className: string, methodName: string): Promise<TestMethodCoverage | undefined> {
    return (await this.methods(className)).find((m) => sameName(m.methodName, methodName));
  }

  public clear(): void {
    this.classes.clear();
  }

  /** The Flow as the test method sees it, with its diagram. Undefined when the method didn't run the Flow. */
  public async flowView(className: string, methodName: string, flowName: string): Promise<TestFlowView | undefined> {
    const flow = (await this.method(className, methodName))?.flows.find((f) => sameName(f.flowName, flowName));
    if (!flow) return undefined;
    const view: TestFlowView = { className, methodName, flow };
    const api = await this.api();
    const [allTests] = (await api.getFlowCoverage([flow.flowName])).filter((f) =>
      sameId(f.flowVersionId, flow.flowVersionId),
    );
    if (allTests) view.elementsCoveredByAnyTest = allTests.elementsCovered;
    const graph = await api.getFlowDiagramGraph(flow.flowVersionId);
    if (!graph) return { ...view, note: "The Flow's content couldn't be read from the org, so it isn't drawn." };
    if (!flow.coveredElementNames) {
      return { ...view, note: "The org didn't report which elements this test ran, so the Flow isn't drawn." };
    }
    const mermaid = (await this.draw())(graph, flow.coveredElementNames, allTests?.coveredElementNames ?? []);
    return mermaid ? { ...view, mermaid } : { ...view, note: 'The Flow has too many elements to draw.' };
  }
}
