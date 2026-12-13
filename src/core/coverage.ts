import type {
  CoverageSource,
  FlowCoverage,
  FlowDiagramGraph,
  ReadinessResult,
  TestMethodCoverage,
  TestMethodFlow,
} from 'sf-flow-coverage' with { 'resolution-mode': 'import' };

/** What the extension reads from the org: sf-flow-coverage's OrgCoverageSource. */
export type CoverageApi = CoverageSource &
  Required<Pick<CoverageSource, 'getTestMethodCoverage' | 'getFlowDiagramGraph'>>;

/** The parts of sf-flow-coverage that turn what the org reports into reports and diagrams. */
export type Flowcov = {
  buildReadinessReport(options: { source: CoverageSource }): Promise<ReadinessResult>;
  /** Each element run by a test or not. */
  coverageDiagram(graph: FlowDiagramGraph, coveredElementNames: readonly string[]): string | undefined;
  /** Each element run by this test, only by other tests, or by none. */
  testCoverageDiagram(
    graph: FlowDiagramGraph,
    thisTest: readonly string[],
    allTests: readonly string[],
  ): string | undefined;
};

/** Mermaid source of a Flow; undefined when it can't be drawn, with the reason in `note`. */
type Drawing = { mermaid?: string; note?: string };

/** A Flow as one test method sees it, ready to show. */
export type TestFlowView = Drawing & {
  className: string;
  methodName: string;
  flow: TestMethodFlow;
  /** Elements any test ran, this one included. Undefined when the org doesn't report the version. */
  elementsCoveredByAnyTest?: number;
};

/** A Flow as all tests together see it, ready to show. */
export type FlowView = Drawing & { flow: FlowCoverage };

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** Salesforce Ids compare by their first 15 characters; the other 3 only encode case. */
const sameId = (a: string, b: string) => a.slice(0, 15) === b.slice(0, 15);

/** Keeps a promise until cleared, but not one that failed, so the next call tries again. */
function remember<T>(map: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let value = map.get(key);
  if (!value) {
    value = load();
    map.set(key, value);
    value.catch(() => map.delete(key));
  }
  return value;
}

/**
 * Reads Flow coverage from the org once, until cleared. Every number comes from sf-flow-coverage;
 * this only looks things up and caches them.
 */
export class TestCoverageCache {
  private readonly classes = new Map<string, Promise<TestMethodCoverage[]>>();
  private readonly reports = new Map<string, Promise<ReadinessResult>>();

  public constructor(
    private readonly api: () => Promise<CoverageApi>,
    private readonly flowcov: () => Promise<Flowcov>,
  ) {}

  /** The coverage of each method of the class that ran a Flow. */
  public methods(className: string): Promise<TestMethodCoverage[]> {
    return remember(this.classes, className.toLowerCase(), async () =>
      (await this.api()).getTestMethodCoverage([className]),
    );
  }

  /** The coverage of one test method; undefined when it ran no Flow. */
  public async method(className: string, methodName: string): Promise<TestMethodCoverage | undefined> {
    return (await this.methods(className)).find((m) => sameName(m.methodName, methodName));
  }

  /** The org's readiness to deploy Flows as active, as sf flowcov readiness reports it. */
  public readiness(): Promise<ReadinessResult> {
    return remember(this.reports, '', async () => {
      const [api, flowcov] = await Promise.all([this.api(), this.flowcov()]);
      return flowcov.buildReadinessReport({ source: api });
    });
  }

  public clear(): void {
    this.classes.clear();
    this.reports.clear();
  }

  /** The Flow as the test method sees it, with its diagram. Undefined when the method didn't run the Flow. */
  public async testFlowView(
    className: string,
    methodName: string,
    flowName: string,
  ): Promise<TestFlowView | undefined> {
    const flow = (await this.method(className, methodName))?.flows.find((f) => sameName(f.flowName, flowName));
    if (!flow) return undefined;
    const view: TestFlowView = { className, methodName, flow };
    const api = await this.api();
    const [allTests] = (await api.getFlowCoverage([flow.flowName])).filter((f) =>
      sameId(f.flowVersionId, flow.flowVersionId),
    );
    if (allTests) view.elementsCoveredByAnyTest = allTests.elementsCovered;
    const flowcov = await this.flowcov();
    const drawing = await this.draw(flow.flowVersionId, flow.coveredElementNames, (graph, names) =>
      flowcov.testCoverageDiagram(graph, names, allTests?.coveredElementNames ?? []),
    );
    return { ...view, ...drawing };
  }

  /** The Flow as all tests together see it, with its diagram. Undefined when the org has no such Flow. */
  public async flowView(flowName: string): Promise<FlowView | undefined> {
    const [flow] = await (await this.api()).getFlowCoverage([flowName]);
    if (!flow) return undefined;
    const flowcov = await this.flowcov();
    const drawing = await this.draw(flow.flowVersionId, flow.coveredElementNames, (graph, names) =>
      flowcov.coverageDiagram(graph, names),
    );
    return { flow, ...drawing };
  }

  private async draw(
    flowVersionId: string,
    coveredElementNames: string[] | undefined,
    draw: (graph: FlowDiagramGraph, coveredElementNames: string[]) => string | undefined,
  ): Promise<Drawing> {
    const graph = await (await this.api()).getFlowDiagramGraph(flowVersionId);
    if (!graph) return { note: "The Flow's content couldn't be read from the org, so it isn't drawn." };
    if (!coveredElementNames) return { note: "The org didn't report which elements ran, so the Flow isn't drawn." };
    const mermaid = draw(graph, coveredElementNames);
    return mermaid ? { mermaid } : { note: 'The Flow has too many elements to draw.' };
  }
}
