import type { ReadinessResult, ScaffoldResult } from 'sf-flow-coverage' with { 'resolution-mode': 'import' };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * The Flows a test can be scaffolded for: active counted Flows with no test. Managed (namespaced)
 * Flows are left out, as `sf flowcov scaffold --uncovered` does, because the project has no file for them.
 */
export function scaffoldableFlows(report: ReadinessResult): string[] {
  return report.flows.filter((f) => !f.covered && !f.flowName.includes('__')).map((f) => f.flowName);
}

/** Whether a test can be scaffolded for the Flow: it's in the project, not a managed package's. */
export const canScaffold = (flowName: string): boolean => !flowName.includes('__');

/** What to tell the user after scaffolding: a summary, warnings, and the classes to open. */
export type ScaffoldSummary = { message?: string; warnings: string[]; files: string[] };

export function scaffoldSummary(result: ScaffoldResult): ScaffoldSummary {
  const todos = result.created.reduce((sum, test) => sum + test.todos.length, 0);
  const todoText = todos ? ` with ${plural(todos, 'TODO')} to fill in` : '';
  let message: string | undefined;
  const [only] = result.created;
  if (result.created.length === 1 && only) {
    message = `Created ${only.className} for ${only.flowName}${todoText}.`;
  } else if (result.created.length > 1) {
    message = `Created ${result.created.length} test classes${todoText}.`;
  }
  if (message) {
    message +=
      result.created.length === 1
        ? ' Use Deploy & run above the class to deploy it and see its Flow coverage.'
        : ' Use Deploy & run above each class to deploy it and see its Flow coverage.';
  }
  const warnings = [
    ...result.skipped.map((skip) => `Skipped ${skip.flowName}: ${skip.reason}`),
    ...result.inaccessibleFields.map(
      (hidden) =>
        `${hidden.flowName} uses ${hidden.object} fields you can't see: ${hidden.fields.join(', ')}. If the user who runs tests can't see them either, the test fails with "fields being inaccessible": grant access with a permission set.`,
    ),
  ];
  return { message, warnings, files: result.created.map((test) => test.path) };
}
