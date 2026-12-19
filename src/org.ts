import { exec, execFile } from 'node:child_process';
import { ConfigAggregator, Org } from '@salesforce/core';
import type { ConnectedOrg, Flowcov } from './core/coverage.js';
import { type DeployOutcome, deployArgs, parseDeployOutput, shellCommand } from './core/deploy.js';
import { orgTestRunner, type TestRunConnection } from './core/testRun.js';

/**
 * Deploys the source files to the org with the Salesforce CLI, as `sf project deploy start --source-dir`
 * does, from the project folder. On Windows `sf` is a .cmd file, so it runs through the shell.
 */
export function deploySource(sourcePaths: string[], org: string, projectPath: string): Promise<DeployOutcome> {
  const args = deployArgs(sourcePaths, org);
  const options = { cwd: projectPath, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, SF_JSON_TO_STDOUT: 'true' } };
  return new Promise((done) => {
    const finish = (_error: Error | null, stdout: string, stderr: string) => done(parseDeployOutput(stdout, stderr));
    if (process.platform === 'win32') exec(shellCommand('sf', args, process.platform), options, finish);
    else execFile('sf', args, options, finish);
  });
}

/** The org to read from: the setting, else the project's target-org (sf config). */
export async function targetOrg(projectPath: string, setting: string | undefined): Promise<string | undefined> {
  if (setting?.trim()) return setting.trim();
  const config = await ConfigAggregator.create({ projectPath });
  const value = config.getPropertyValue('target-org');
  return typeof value === 'string' && value ? value : undefined;
}

/** Signs in to the org with the sf CLI's saved auth, with sf-flow-coverage's coverage reader for it. */
export async function connectOrg(aliasOrUsername: string): Promise<ConnectedOrg> {
  const org = await Org.create({ aliasOrUsername });
  const connection = org.getConnection();
  const { OrgCoverageSource, toolingQuery } = await import('sf-flow-coverage');
  return {
    api: new OrgCoverageSource(toolingQuery(connection)),
    orgId: org.getOrgId(),
    username: org.getUsername(),
    connection,
    tests: orgTestRunner(connection as unknown as TestRunConnection),
  };
}

/** sf-flow-coverage's reports and diagrams. It's ESM, so it's imported when first needed. */
export async function flowcov(): Promise<Flowcov> {
  return import('sf-flow-coverage');
}
