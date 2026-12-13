/** Which tests to run: some test classes, or every local test (all but managed packages'). */
export type TestRunRequest = { kind: 'classes'; classNames: string[] } | { kind: 'local' };

/** Where an asynchronous test run stands. */
export type TestRunProgress = {
  status: 'Queued' | 'Processing' | 'Completed' | 'Failed' | 'Aborted';
  enqueued: number;
  completed: number;
  failed: number;
};

/** A test method that didn't pass. */
export type TestFailure = { className: string; methodName: string; outcome: string; message?: string };

/** When the org's last test run ended, with no run in progress. */
export type LastTestRun = { endTime?: string; running: boolean };

/** What the extension asks of the org to run tests. */
export type TestRunner = {
  /** Starts the run, with code coverage, and returns its job Id. */
  start(request: TestRunRequest): Promise<string>;
  progress(jobId: string): Promise<TestRunProgress | undefined>;
  /** Aborts the run's tests that haven't finished. */
  abort(jobId: string): Promise<void>;
  failures(jobId: string): Promise<TestFailure[]>;
  /** Whether the org is production: not a sandbox, scratch org, or trial. */
  isProduction(): Promise<boolean>;
  lastRun(): Promise<LastTestRun>;
};

/** The parts of an org connection (@salesforce/core's Connection) the runner uses. */
export type TestRunConnection = {
  getApiVersion(): string;
  tooling: {
    request<T>(request: { method: string; url: string; body: string; headers: Record<string, string> }): Promise<T>;
    query<T extends Record<string, unknown>>(soql: string): Promise<{ records: T[] }>;
  };
  query<T extends Record<string, unknown>>(soql: string): Promise<{ records: T[] }>;
  sobject(type: string): { update(records: Array<{ Id: string; Status: string }>): Promise<unknown> };
};

const ID = /^[a-zA-Z0-9]{15,18}$/;
const quote = (id: string) => {
  if (!ID.test(id)) throw new Error(`Not a Salesforce Id: ${id}`);
  return `'${id}'`;
};

const FINISHED = new Set<TestRunProgress['status']>(['Completed', 'Failed', 'Aborted']);

/** Runs tests in the org through the Tooling API's runTestsAsynchronous, as `sf apex run test` does. */
export function orgTestRunner(connection: TestRunConnection): TestRunner {
  return {
    async start(request) {
      const body =
        request.kind === 'local'
          ? { testLevel: 'RunLocalTests', skipCodeCoverage: false }
          : { classNames: request.classNames.join(','), skipCodeCoverage: false };
      return connection.tooling.request<string>({
        method: 'POST',
        url: `/services/data/v${connection.getApiVersion()}/tooling/runTestsAsynchronous/`,
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
      });
    },

    async progress(jobId) {
      const [run] = (
        await connection.tooling.query<{
          Status: TestRunProgress['status'];
          MethodsEnqueued: number | null;
          MethodsCompleted: number | null;
          MethodsFailed: number | null;
        }>(
          `SELECT Status, MethodsEnqueued, MethodsCompleted, MethodsFailed FROM ApexTestRunResult WHERE AsyncApexJobId = ${quote(jobId)}`,
        )
      ).records;
      if (!run) return undefined;
      return {
        status: run.Status,
        enqueued: run.MethodsEnqueued ?? 0,
        completed: run.MethodsCompleted ?? 0,
        failed: run.MethodsFailed ?? 0,
      };
    },

    async abort(jobId) {
      const { records } = await connection.query<{ Id: string }>(
        `SELECT Id FROM ApexTestQueueItem WHERE ParentJobId = ${quote(jobId)} AND Status IN ('Holding', 'Queued', 'Preparing', 'Processing')`,
      );
      if (records.length > 0) {
        await connection.sobject('ApexTestQueueItem').update(records.map((r) => ({ Id: r.Id, Status: 'Aborted' })));
      }
    },

    async failures(jobId) {
      const { records } = await connection.query<{
        MethodName: string;
        Outcome: string;
        Message: string | null;
        ApexClass: { Name: string } | null;
      }>(
        `SELECT MethodName, Outcome, Message, ApexClass.Name FROM ApexTestResult WHERE AsyncApexJobId = ${quote(jobId)} AND Outcome != 'Pass' ORDER BY ApexClass.Name, MethodName`,
      );
      return records.map((r) => ({
        className: r.ApexClass?.Name ?? '',
        methodName: r.MethodName,
        outcome: r.Outcome,
        message: r.Message ?? undefined,
      }));
    },

    async isProduction() {
      const [org] = (
        await connection.query<{ IsSandbox: boolean; TrialExpirationDate: string | null }>(
          'SELECT IsSandbox, TrialExpirationDate FROM Organization',
        )
      ).records;
      return Boolean(org && !org.IsSandbox && !org.TrialExpirationDate);
    },

    async lastRun() {
      const { records } = await connection.tooling.query<{ Status: string; EndTime: string | null }>(
        'SELECT Status, EndTime FROM ApexTestRunResult ORDER BY StartTime DESC LIMIT 1',
      );
      const [latest] = records;
      if (!latest) return { running: false };
      if (!FINISHED.has(latest.Status as TestRunProgress['status'])) return { running: true };
      return { endTime: latest.EndTime ?? undefined, running: false };
    },
  };
}

export type RunOptions = {
  onProgress?(progress: TestRunProgress): void;
  /** Checked between polls: true aborts the run. */
  cancelled?(): boolean;
  /** Waits between polls. */
  wait(ms: number): Promise<void>;
  intervalMs?: number;
};

export type TestRunOutcome = { jobId: string; progress: TestRunProgress; failures: TestFailure[] };

/** Starts a test run and polls it until it ends, aborting it when cancelled. */
export async function runTests(
  runner: TestRunner,
  request: TestRunRequest,
  options: RunOptions,
): Promise<TestRunOutcome> {
  const jobId = await runner.start(request);
  let aborted = false;
  for (;;) {
    await options.wait(options.intervalMs ?? 5000);
    if (!aborted && options.cancelled?.()) {
      aborted = true;
      await runner.abort(jobId);
    }
    const progress = await runner.progress(jobId);
    if (!progress) continue;
    options.onProgress?.(progress);
    if (FINISHED.has(progress.status)) {
      const failures = progress.failed > 0 || progress.status !== 'Completed' ? await runner.failures(jobId) : [];
      return { jobId, progress, failures };
    }
  }
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The progress line while tests run. */
export function progressText(progress: TestRunProgress): string {
  if (progress.status === 'Queued' || progress.enqueued === 0) return 'Waiting for the org to start the tests…';
  const failed = progress.failed ? `, ${progress.failed} failed` : '';
  return `${progress.completed} of ${plural(progress.enqueued, 'test method')} run${failed}`;
}

/** What to tell the user when the run ends, and whether it's a warning. `what` names the tests, such as `A_Test`. */
export function outcomeText(outcome: TestRunOutcome, what: string): { message: string; warning: boolean } {
  const { progress, failures } = outcome;
  if (progress.status === 'Aborted') {
    return {
      message: `Cancelled ${what} after ${plural(progress.completed, 'test method')}. Flow coverage shows what the org recorded.`,
      warning: true,
    };
  }
  const failed = Math.max(progress.failed, failures.length);
  if (failed > 0) {
    return {
      message: `Ran ${what}: ${failed} of ${plural(progress.enqueued, 'test method')} failed. Flow coverage is updated with what ran.`,
      warning: true,
    };
  }
  const passed = progress.enqueued === 1 ? 'the test method passed' : `all ${progress.enqueued} test methods passed`;
  return { message: `Ran ${what}: ${passed}. Flow coverage is updated.`, warning: false };
}

/** One output line per failed test method. */
export function failureLines(failures: readonly TestFailure[]): string[] {
  return failures.map(
    (f) =>
      `${f.outcome}: ${f.className}.${f.methodName}${f.message ? `: ${f.message.replace(/\s+/g, ' ').trim()}` : ''}`,
  );
}
