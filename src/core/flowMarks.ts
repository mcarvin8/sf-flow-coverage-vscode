import type { FlowFileCoverageReport } from 'sf-flow-coverage' with { 'resolution-mode': 'import' };

/** One element's mark: the 0-based line of its `<name>`, and the hover text. */
export type ElementMark = { line: number; hover: string };

/** What to draw on a Flow file: marks per element, and the summary above the file. */
export type FlowFileMarks = {
  flowName: string;
  covered: ElementMark[];
  uncovered: ElementMark[];
  /** The summary at the top of the file, and its hover text. */
  title: string;
  tooltip: string;
  /** Whether the Flow has coverage to draw as a diagram. */
  counted: boolean;
};

const FILE = /([^/\\]+)\.flow-meta\.xml$/i;

/** The Flow's API name from its file path, such as `Account_Flow` from `flows/Account_Flow.flow-meta.xml`. */
export function flowNameOf(path: string): string | undefined {
  return FILE.exec(path)?.[1];
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** `decision` → `Decision`, `recordUpdate` → `Record Update`. */
const typeLabel = (type: string) => type.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());

/**
 * The org's element coverage for one Flow file, from sf-flow-coverage's `buildFlowFileCoverage` (as
 * `sf flowcov transform` maps it): a mark per executable element, run by a test or by none.
 * `path` is the file's path relative to the project, with any separators.
 */
export function flowFileMarks(report: FlowFileCoverageReport, path: string, org: string): FlowFileMarks | undefined {
  const flowName = flowNameOf(path);
  if (!flowName) return undefined;
  const relative = path.replace(/\\/g, '/').toLowerCase();
  const file = report.files.find((f) => f.path.toLowerCase() === relative);
  if (!file) {
    const skipped = report.skipped.find((s) => s.flowName.toLowerCase() === flowName.toLowerCase());
    return {
      flowName,
      covered: [],
      uncovered: [],
      title: 'Flow coverage: none to show',
      tooltip: skipped
        ? `${org} has no element coverage to show for this file: ${skipped.reason}`
        : `${org} has no active version of ${flowName} that counts toward Flow coverage. Inactive Flows and screen Flows aren't marked.`,
      counted: false,
    };
  }
  const covered: ElementMark[] = [];
  const uncovered: ElementMark[] = [];
  for (const line of file.lines) {
    const what = `${typeLabel(line.type)} ${line.element}`;
    if (line.covered) covered.push({ line: line.line - 1, hover: `✅ ${what}: run by a test in ${org}` });
    else uncovered.push({ line: line.line - 1, hover: `❌ ${what}: run by no test in ${org}` });
  }
  const total = covered.length + uncovered.length;
  const warnings = report.warnings
    .filter((w) => w.toLowerCase().startsWith(`${file.flowName.toLowerCase()}: `))
    .map((w) => `⚠ ${w.slice(file.flowName.length + 2)}`);
  const title =
    covered.length === 0
      ? `Flow coverage: no test runs ${file.flowName} in ${org}`
      : `Flow coverage: tests run ${covered.length} of ${plural(total, 'element')} in ${org}`;
  return {
    flowName: file.flowName,
    covered,
    uncovered,
    title: warnings.length ? `⚠ ${title}` : title,
    tooltip: [
      'The org recorded this coverage at the last test run with code coverage. Click to open the Flow diagram.',
      ...warnings,
    ].join('\n\n'),
    counted: true,
  };
}
