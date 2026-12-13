import type {
  CoverageSource,
  DriftAgainst,
  DriftResult,
  FlowCoverage,
  FlowDiagramGraph,
  FlowFileCoverageOptions,
  FlowFileCoverageReport,
  LedgerSnapshot,
  ReadinessResult,
  ScaffoldOptions,
  ScaffoldOrgReaders,
  ScaffoldResult,
  SourceFlow,
  TakeSnapshotOptions,
  TakeSnapshotResult,
  TestMethodCoverage,
  TestMethodFlow,
} from 'sf-flow-coverage' with { 'resolution-mode': 'import' };
import type { LastTestRun, TestRunner } from './testRun.js';

/** What the extension reads from the org: sf-flow-coverage's OrgCoverageSource. */
export type CoverageApi = CoverageSource &
  Required<Pick<CoverageSource, 'getTestMethodCoverage' | 'getFlowDiagramGraph'>>;

/** What sf-flow-coverage reads from an org to scaffold tests with its required fields and rules. */
type ScaffoldConnection = Parameters<
  typeof import('sf-flow-coverage', { with: { 'resolution-mode': 'import' }}).orgScaffoldReaders
>[0];

/** The org, signed in: its coverage reader, its Id (the ledger's folder name), and its connection for snapshots and scaffolding. */
export type ConnectedOrg = {
  api: CoverageApi;
  orgId: string;
  username?: string;
  connection: TakeSnapshotOptions['connection'] & ScaffoldConnection;
  /** Runs Apex tests in the org. */
  tests: TestRunner;
};

/** The parts of sf-flow-coverage that turn what the org reports into reports, diagrams and snapshots. */
export type Flowcov = {
  readSnapshots(ledgerDir: string, orgId: string): Promise<LedgerSnapshot[]>;
  readSourceFlows(projectDir: string): Promise<{ flows: Map<string, SourceFlow>; warnings: string[] }>;
  driftFromSource(
    snapshot: LedgerSnapshot,
    source: Map<string, SourceFlow>,
    against: Extract<DriftAgainst, { kind: 'source' }>,
    warnings?: string[],
  ): DriftResult;
  takeSnapshot(options: TakeSnapshotOptions): Promise<TakeSnapshotResult>;
  scaffoldTests(options: ScaffoldOptions): Promise<ScaffoldResult>;
  orgScaffoldReaders(connection: ScaffoldConnection): ScaffoldOrgReaders;
  buildReadinessReport(options: { source: CoverageSource }): Promise<ReadinessResult>;
  /** Element coverage mapped onto the project's Flow files, as `sf flowcov transform` maps it. */
  buildFlowFileCoverage(options: FlowFileCoverageOptions): Promise<FlowFileCoverageReport>;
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

/** The org's latest ledger snapshot compared with the project's Flow files. Without a snapshot, only the org Id. */
export type LedgerDrift = {
  orgId: string;
  snapshot?: Pick<LedgerSnapshot, 'takenAt' | 'trigger'>;
  drift?: DriftResult;
};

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
  private readonly drifts = new Map<string, Promise<LedgerDrift>>();
  private readonly fileCoverages = new Map<string, Promise<FlowFileCoverageReport>>();
  private readonly lastRuns = new Map<string, Promise<LastTestRun>>();

  public constructor(
    private readonly org: () => Promise<ConnectedOrg>,
    private readonly flowcov: () => Promise<Flowcov>,
  ) {}

  private async api(): Promise<CoverageApi> {
    return (await this.org()).api;
  }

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

  /** When the org's last test run ended, or that one is running. */
  public lastRun(): Promise<LastTestRun> {
    return remember(this.lastRuns, '', async () => (await this.org()).tests.lastRun());
  }

  /** The org's test runner. */
  public async tests(): Promise<TestRunner> {
    return (await this.org()).tests;
  }

  /** The org's element coverage on each of the project's Flow files, once until a Flow file changes. */
  public fileCoverage(projectDir: string): Promise<FlowFileCoverageReport> {
    return remember(this.fileCoverages, projectDir, async () => {
      const [api, flowcov] = await Promise.all([this.api(), this.flowcov()]);
      return flowcov.buildFlowFileCoverage({ source: api, projectDir });
    });
  }

  /** The org's latest snapshot in the ledger compared with the project's Flow files. */
  public drift(ledgerDir: string, projectDir: string): Promise<LedgerDrift> {
    return remember(
      this.drifts,
      `${ledgerDir}
${projectDir}`,
      async () => {
        const [{ orgId }, flowcov] = await Promise.all([this.org(), this.flowcov()]);
        const snapshots = await flowcov.readSnapshots(ledgerDir, orgId).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return [];
          throw error;
        });
        const latest = snapshots.at(-1);
        if (!latest) return { orgId };
        const { flows, warnings } = await flowcov.readSourceFlows(projectDir);
        return {
          orgId,
          snapshot: { takenAt: latest.takenAt, trigger: latest.trigger },
          drift: flowcov.driftFromSource(latest, flows, { kind: 'source', projectDir }, warnings),
        };
      },
    );
  }

  /** Saves a snapshot of the org to the ledger, as `sf flowcov snapshot` does, and compares it with source again. */
  public async takeSnapshot(ledgerDir: string, projectDir: string): Promise<TakeSnapshotResult> {
    const [org, flowcov] = await Promise.all([this.org(), this.flowcov()]);
    const result = await flowcov.takeSnapshot({
      connection: org.connection,
      org: { orgId: org.orgId, username: org.username },
      ledgerDir,
      projectDir,
    });
    this.drifts.clear();
    return result;
  }

  /**
   * Writes an Apex test class for each Flow, as `sf flowcov scaffold --target-org` does, reading
   * required fields and rules from the org. Classes that already exist are skipped, not overwritten.
   */
  public async scaffold(flowNames: string[], projectDir: string): Promise<ScaffoldResult> {
    const [org, flowcov] = await Promise.all([this.org(), this.flowcov()]);
    return flowcov.scaffoldTests({ flowNames, projectDir, ...flowcov.orgScaffoldReaders(org.connection) });
  }

  /** Forgets what was read from the project's Flow files (drift and element lines), after one changes. */
  public clearFlowFiles(): void {
    this.drifts.clear();
    this.fileCoverages.clear();
  }

  public clear(): void {
    this.classes.clear();
    this.reports.clear();
    this.drifts.clear();
    this.fileCoverages.clear();
    this.lastRuns.clear();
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
