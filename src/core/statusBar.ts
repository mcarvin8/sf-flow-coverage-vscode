import type { ReadinessResult } from 'sf-flow-coverage' with { 'resolution-mode': 'import' };

/** What the status bar item shows: codicon text, hover text, and whether to draw it as a warning. */
export type StatusBarView = { text: string; tooltip: string; warning: boolean };

const CLICK = 'Click to open the Flow Coverage sidebar.';

/** The org's Flow coverage, as Salesforce calculates it for deploying Flows as active, against the threshold. */
export function statusBarView(org: string, report: ReadinessResult): StatusBarView {
  const percent = report.salesforceCoveragePercent;
  const threshold = `${report.threshold}%${report.thresholdAssumed ? ' (assumed)' : ''}`;
  if (report.ready) {
    return {
      text: `$(pass) Flows ${percent}%`,
      tooltip: `Flow coverage of ${org}: ${percent}%, as Salesforce calculates it for deploying Flows as active. That meets the ${threshold} threshold. ${CLICK}`,
      warning: false,
    };
  }
  const needed = `${report.flowsNeeded} more Flow${report.flowsNeeded === 1 ? ' needs' : 's need'} a test`;
  return {
    text: `$(warning) Flows ${percent}% / ${report.threshold}%`,
    tooltip: `Flow coverage of ${org}: ${percent}%, as Salesforce calculates it for deploying Flows as active, below the ${threshold} threshold. ${needed}. ${CLICK}`,
    warning: true,
  };
}

/** While the coverage is read, or when it couldn't be. */
export function statusBarMessage(state: 'loading' | 'error', detail?: string): StatusBarView {
  return state === 'loading'
    ? {
        text: '$(sync~spin) Flows',
        tooltip: `Reading Flow coverage${detail ? ` from ${detail}` : ''}…`,
        warning: false,
      }
    : {
        text: '$(error) Flows',
        tooltip: `Flow coverage couldn't be read${detail ? `: ${detail}` : ''}. ${CLICK}`,
        warning: true,
      };
}
