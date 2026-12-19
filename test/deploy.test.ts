import { describe, expect, it } from 'vitest';
import { deployArgs, deployFailureLines, deployGate, parseDeployOutput, shellCommand } from '../src/core/deploy.js';

describe('deployGate', () => {
  it('deploys to sandboxes and scratch orgs, and to production only when allowed, after confirming', () => {
    expect(deployGate(false, false)).toBe('deploy');
    expect(deployGate(false, true)).toBe('deploy');
    expect(deployGate(true, false)).toBe('blocked');
    expect(deployGate(true, true)).toBe('confirm');
  });
});

describe('deployArgs', () => {
  it('deploys each source path to the org, waits, and prints JSON', () => {
    expect(deployArgs(['force-app/main/default/classes/A_Test.cls', 'b/B_Test.cls'], 'dev')).toEqual([
      'project',
      'deploy',
      'start',
      '--source-dir',
      'force-app/main/default/classes/A_Test.cls',
      '--source-dir',
      'b/B_Test.cls',
      '--target-org',
      'dev',
      '--wait',
      '33',
      '--json',
    ]);
  });

  it('refuses to deploy nothing', () => {
    expect(() => deployArgs([], 'dev')).toThrow('Nothing to deploy.');
  });
});

describe('shellCommand', () => {
  it('quotes arguments with spaces or shell characters for cmd.exe', () => {
    expect(
      shellCommand('sf', ['--source-dir', 'force-app\\my classes\\A (1).cls', '--target-org', 'me@x.com'], 'win32'),
    ).toBe('sf --source-dir "force-app\\my classes\\A (1).cls" --target-org me@x.com');
  });

  it("refuses what cmd.exe can't pass safely", () => {
    expect(() => shellCommand('sf', ['a"b'], 'win32')).toThrow("Can't pass");
    expect(() => shellCommand('sf', ['100%'], 'win32')).toThrow("Can't pass");
  });

  it('quotes for a POSIX shell elsewhere', () => {
    expect(shellCommand('sf', ['plain/path.cls', "it's here", 'a b'], 'linux')).toBe(
      "sf plain/path.cls 'it'\\''s here' 'a b'",
    );
  });
});

describe('parseDeployOutput', () => {
  it('reads a deploy that succeeded, after other output', () => {
    const json = JSON.stringify({ status: 0, result: { success: true, status: 'Succeeded', files: [] } });
    expect(parseDeployOutput(`Warning: update available\n${json}`, '')).toEqual({ success: true });
  });

  it('lists the files the org refused, with their lines', () => {
    const json = JSON.stringify({
      status: 1,
      message: 'Deploy failed.',
      result: {
        success: false,
        status: 'Failed',
        files: [
          { fullName: 'A_Test', type: 'ApexClass', state: 'Changed', filePath: '/p/A_Test.cls' },
          {
            fullName: 'A_Test',
            type: 'ApexClass',
            state: 'Failed',
            problemType: 'Error',
            error: 'Variable does not exist:\n  x (12:9)',
            filePath: '/p/A_Test.cls',
            lineNumber: 12,
            columnNumber: 9,
          },
          { fullName: 'B_Test', type: 'ApexClass', state: 'Failed', filePath: '/p/B_Test.cls', lineNumber: '0' },
        ],
      },
    });
    expect(parseDeployOutput(json, '')).toEqual({
      success: false,
      message: 'the org refused 2 components',
      failures: [
        {
          fullName: 'A_Test',
          type: 'ApexClass',
          problem: 'Variable does not exist: x',
          filePath: '/p/A_Test.cls',
          line: 12,
          column: 9,
        },
        {
          fullName: 'B_Test',
          type: 'ApexClass',
          problem: 'Failed',
          filePath: '/p/B_Test.cls',
          line: undefined,
          column: undefined,
        },
      ],
    });
  });

  it('falls back to the component failures in the details', () => {
    const one = {
      status: 1,
      result: {
        success: false,
        details: {
          componentFailures: {
            fullName: 'A_Test',
            componentType: 'ApexClass',
            problem: 'Bad',
            fileName: 'classes/A_Test.cls',
            lineNumber: '3',
          },
        },
      },
    };
    expect(parseDeployOutput(JSON.stringify(one), '')).toEqual({
      success: false,
      message: 'the org refused a component',
      failures: [
        {
          fullName: 'A_Test',
          type: 'ApexClass',
          problem: 'Bad',
          filePath: 'classes/A_Test.cls',
          line: 3,
          column: undefined,
        },
      ],
    });
    const many = { status: 1, result: { success: false, details: { componentFailures: [{}, {}] } } };
    expect(parseDeployOutput(JSON.stringify(many), '')).toMatchObject({ message: 'the org refused 2 components' });
  });

  it('says why, when the CLI fails before deploying or the org reports no component', () => {
    const noOrg = JSON.stringify({
      status: 1,
      name: 'NoOrgFound',
      message: 'No authorization information found for dev.',
    });
    expect(parseDeployOutput(noOrg, '')).toEqual({
      success: false,
      message: 'No authorization information found for dev.',
      failures: [],
    });
    const status = JSON.stringify({ status: 1, result: { success: false, status: 'Canceled' } });
    expect(parseDeployOutput(status, '')).toMatchObject({ message: 'Canceled' });
    expect(parseDeployOutput(JSON.stringify({ status: 1 }), '')).toMatchObject({ message: 'the deploy failed' });
    expect(parseDeployOutput(JSON.stringify({ status: 0, result: { success: false } }), '')).toMatchObject({
      success: false,
    });
  });

  it("says the CLI couldn't run when it prints no JSON", () => {
    expect(parseDeployOutput('', "'sf' is not recognized as an internal or external command,\r\nmore")).toEqual({
      success: false,
      message:
        "The Salesforce CLI (sf) couldn't deploy: 'sf' is not recognized as an internal or external command. Is it installed and on the PATH?",
      failures: [],
    });
    expect(parseDeployOutput('{ not json', '')).toMatchObject({
      message: "The Salesforce CLI (sf) couldn't deploy. Is it installed and on the PATH?",
    });
  });
});

describe('deployFailureLines', () => {
  it('lists each refused component, with its line and column when known', () => {
    expect(
      deployFailureLines([
        { fullName: 'A_Test', type: 'ApexClass', problem: 'Bad', line: 3, column: 7 },
        { fullName: 'B_Test', type: 'ApexClass', problem: 'Worse', line: 4 },
        { fullName: 'C', type: '', problem: 'Failed' },
      ]),
    ).toEqual(['ApexClass A_Test (line 3, column 7): Bad', 'ApexClass B_Test (line 4): Worse', 'C: Failed']);
  });
});
