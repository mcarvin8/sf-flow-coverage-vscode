import { describe, expect, it, vi } from 'vitest';
import {
  failureLines,
  orgTestRunner,
  outcomeText,
  progressText,
  runTests,
  type TestRunConnection,
  type TestRunner,
  type TestRunProgress,
} from '../src/core/testRun.js';

const JOB = '707gw000006ZTkQ';

function fakeConnection(overrides: { tooling?: unknown[][]; data?: unknown[][] } = {}) {
  const tooling = [...(overrides.tooling ?? [])];
  const data = [...(overrides.data ?? [])];
  const update = vi.fn(async () => []);
  const connection = {
    getApiVersion: () => '65.0',
    tooling: {
      request: vi.fn(async () => JOB),
      query: vi.fn(async () => ({ records: tooling.shift() ?? [] })),
    },
    query: vi.fn(async () => ({ records: data.shift() ?? [] })),
    sobject: vi.fn(() => ({ update })),
  };
  return { connection: connection as unknown as TestRunConnection, raw: connection, update };
}

describe('orgTestRunner', () => {
  it('starts test classes or every local test with code coverage', async () => {
    const { connection, raw } = fakeConnection();
    const runner = orgTestRunner(connection);
    expect(await runner.start({ kind: 'classes', classNames: ['A_Test', 'B_Test'] })).toBe(JOB);
    expect(raw.tooling.request).toHaveBeenCalledWith({
      method: 'POST',
      url: '/services/data/v65.0/tooling/runTestsAsynchronous/',
      body: JSON.stringify({ classNames: 'A_Test,B_Test', skipCodeCoverage: false }),
      headers: { 'content-type': 'application/json' },
    });
    await runner.start({ kind: 'local' });
    expect(raw.tooling.request).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: JSON.stringify({ testLevel: 'RunLocalTests', skipCodeCoverage: false }) }),
    );
  });

  it("reads the run's progress, with missing counts as 0", async () => {
    const { connection, raw } = fakeConnection({
      tooling: [
        [{ Status: 'Processing', MethodsEnqueued: 4, MethodsCompleted: 1, MethodsFailed: 0 }],
        [{ Status: 'Queued', MethodsEnqueued: null, MethodsCompleted: null, MethodsFailed: null }],
        [],
      ],
    });
    const runner = orgTestRunner(connection);
    expect(await runner.progress(JOB)).toEqual({ status: 'Processing', enqueued: 4, completed: 1, failed: 0 });
    expect(raw.tooling.query).toHaveBeenCalledWith(expect.stringContaining(`WHERE AsyncApexJobId = '${JOB}'`));
    expect(await runner.progress(JOB)).toEqual({ status: 'Queued', enqueued: 0, completed: 0, failed: 0 });
    expect(await runner.progress(JOB)).toBeUndefined();
  });

  it("refuses an Id that isn't one, so it can't change the query", async () => {
    const { connection } = fakeConnection();
    await expect(orgTestRunner(connection).progress("x' OR Name != '")).rejects.toThrow('Not a Salesforce Id');
  });

  it("aborts the run's unfinished tests, and does nothing when none are left", async () => {
    const { connection, raw, update } = fakeConnection({
      data: [[{ Id: '709000000000001' }, { Id: '709000000000002' }], []],
    });
    const runner = orgTestRunner(connection);
    await runner.abort(JOB);
    expect(raw.sobject).toHaveBeenCalledWith('ApexTestQueueItem');
    expect(update).toHaveBeenCalledWith([
      { Id: '709000000000001', Status: 'Aborted' },
      { Id: '709000000000002', Status: 'Aborted' },
    ]);
    await runner.abort(JOB);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('lists the test methods that did not pass', async () => {
    const { connection } = fakeConnection({
      data: [
        [
          { MethodName: 'createsTask', Outcome: 'Fail', Message: 'Assertion failed', ApexClass: { Name: 'A_Test' } },
          { MethodName: 'other', Outcome: 'CompileFail', Message: null, ApexClass: null },
        ],
      ],
    });
    expect(await orgTestRunner(connection).failures(JOB)).toEqual([
      { className: 'A_Test', methodName: 'createsTask', outcome: 'Fail', message: 'Assertion failed' },
      { className: '', methodName: 'other', outcome: 'CompileFail', message: undefined },
    ]);
  });

  it('tells production from sandboxes, scratch orgs and trials', async () => {
    const isProduction = (rows: unknown[]) => orgTestRunner(fakeConnection({ data: [rows] }).connection).isProduction();
    expect(await isProduction([{ IsSandbox: false, TrialExpirationDate: null }])).toBe(true);
    expect(await isProduction([{ IsSandbox: true, TrialExpirationDate: null }])).toBe(false);
    expect(await isProduction([{ IsSandbox: false, TrialExpirationDate: '2026-12-20' }])).toBe(false);
    expect(await isProduction([])).toBe(false);
  });

  it("says when the org's last test run ended, or that one is running", async () => {
    const lastRun = (rows: unknown[]) => orgTestRunner(fakeConnection({ tooling: [rows] }).connection).lastRun();
    expect(await lastRun([{ Status: 'Completed', EndTime: '2026-12-13T21:27:06.000+0000' }])).toEqual({
      endTime: '2026-12-13T21:27:06.000+0000',
      running: false,
    });
    expect(await lastRun([{ Status: 'Aborted', EndTime: null }])).toEqual({ endTime: undefined, running: false });
    expect(await lastRun([{ Status: 'Processing', EndTime: null }])).toEqual({ running: true });
    expect(await lastRun([])).toEqual({ running: false });
  });
});

const at = (status: TestRunProgress['status'], completed: number, failed = 0): TestRunProgress => ({
  status,
  enqueued: 4,
  completed,
  failed,
});

function fakeRunner(steps: Array<TestRunProgress | undefined>, overrides: Partial<TestRunner> = {}): TestRunner {
  const queue = [...steps];
  return {
    start: vi.fn(async () => JOB),
    progress: vi.fn(async () => queue.shift()),
    abort: vi.fn(async () => undefined),
    failures: vi.fn(async () => [{ className: 'A_Test', methodName: 'm', outcome: 'Fail', message: 'boom' }]),
    isProduction: vi.fn(async () => false),
    lastRun: vi.fn(async () => ({ running: false })),
    ...overrides,
  };
}

describe('runTests', () => {
  it('polls until the run completes, reporting progress', async () => {
    const runner = fakeRunner([undefined, at('Processing', 1), at('Completed', 4)]);
    const wait = vi.fn(async () => undefined);
    const onProgress = vi.fn();
    const outcome = await runTests(runner, { kind: 'local' }, { wait, onProgress, intervalMs: 10 });
    expect(outcome).toEqual({ jobId: JOB, progress: at('Completed', 4), failures: [] });
    expect(wait).toHaveBeenCalledWith(10);
    expect(onProgress.mock.calls).toEqual([[at('Processing', 1)], [at('Completed', 4)]]);
    expect(runner.failures).not.toHaveBeenCalled();
  });

  it('reads the failures when tests fail', async () => {
    const runner = fakeRunner([at('Completed', 4, 1)]);
    const outcome = await runTests(runner, { kind: 'local' }, { wait: async () => undefined });
    expect(outcome.failures).toHaveLength(1);
  });

  it('aborts once when cancelled, and ends when the org reports the run aborted', async () => {
    const runner = fakeRunner([at('Processing', 1), at('Processing', 2), at('Aborted', 2)]);
    const outcome = await runTests(
      runner,
      { kind: 'classes', classNames: ['A_Test'] },
      { wait: async () => undefined, cancelled: () => true },
    );
    expect(runner.abort).toHaveBeenCalledTimes(1);
    expect(runner.abort).toHaveBeenCalledWith(JOB);
    expect(outcome.progress.status).toBe('Aborted');
    expect(runner.failures).toHaveBeenCalled();
  });
});

describe('test run messages', () => {
  it('shows progress', () => {
    expect(progressText(at('Queued', 0))).toBe('Waiting for the org to start the tests…');
    expect(progressText({ ...at('Processing', 0), enqueued: 0 })).toBe('Waiting for the org to start the tests…');
    expect(progressText(at('Processing', 2))).toBe('2 of 4 test methods run');
    expect(progressText(at('Processing', 3, 1))).toBe('3 of 4 test methods run, 1 failed');
  });

  it('sums up passes, failures, and cancelled runs', () => {
    const outcome = (progress: TestRunProgress, failures = 0) => ({
      jobId: JOB,
      progress,
      failures: Array.from({ length: failures }, () => ({ className: 'A', methodName: 'm', outcome: 'Fail' })),
    });
    expect(outcomeText(outcome(at('Completed', 4)), 'A_Test')).toEqual({
      message: 'Ran A_Test: all 4 test methods passed. Flow coverage is updated.',
      warning: false,
    });
    expect(outcomeText(outcome({ ...at('Completed', 1), enqueued: 1 }), 'A_Test').message).toBe(
      'Ran A_Test: the test method passed. Flow coverage is updated.',
    );
    expect(outcomeText(outcome(at('Completed', 4, 1), 1), 'the local tests')).toEqual({
      message: 'Ran the local tests: 1 of 4 test methods failed. Flow coverage is updated with what ran.',
      warning: true,
    });
    expect(outcomeText(outcome(at('Failed', 4), 2), 'A_Test').message).toContain('2 of 4 test methods');
    expect(outcomeText(outcome(at('Aborted', 1)), 'the local tests')).toEqual({
      message: 'Cancelled the local tests after 1 test method. Flow coverage shows what the org recorded.',
      warning: true,
    });
  });

  it('writes a line per failure, on one line each', () => {
    expect(
      failureLines([
        { className: 'A_Test', methodName: 'm', outcome: 'Fail', message: 'System.AssertException:\n  Expected 1' },
        { className: 'B_Test', methodName: 'n', outcome: 'CompileFail' },
      ]),
    ).toEqual(['Fail: A_Test.m: System.AssertException: Expected 1', 'CompileFail: B_Test.n']);
  });
});
