import { ConfigAggregator, Org } from '@salesforce/core';
import type { CoverageApi, Flowcov } from './core/coverage.js';

/** The org to read from: the setting, else the project's target-org (sf config). */
export async function targetOrg(projectPath: string, setting: string | undefined): Promise<string | undefined> {
  if (setting?.trim()) return setting.trim();
  const config = await ConfigAggregator.create({ projectPath });
  const value = config.getPropertyValue('target-org');
  return typeof value === 'string' && value ? value : undefined;
}

/** sf-flow-coverage's coverage reader for the org, signed in with the sf CLI's saved auth. */
export async function coverageApi(aliasOrUsername: string): Promise<CoverageApi> {
  const org = await Org.create({ aliasOrUsername });
  const { OrgCoverageSource, toolingQuery } = await import('sf-flow-coverage');
  return new OrgCoverageSource(toolingQuery(org.getConnection()));
}

/** sf-flow-coverage's reports and diagrams. It's ESM, so it's imported when first needed. */
export async function flowcov(): Promise<Flowcov> {
  return import('sf-flow-coverage');
}
