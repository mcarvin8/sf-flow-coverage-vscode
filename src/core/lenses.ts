import type { TestMethodCoverage } from 'sf-flow-coverage' with { 'resolution-mode': 'import' };

/** A label above a test method. With `flowName`, clicking it opens that Flow's diagram. */
export type MethodLens = { title: string; tooltip: string; flowName?: string };

/** The labels above one test method: one per Flow it runs, or one saying it runs none. */
export function methodLenses(method: TestMethodCoverage | undefined): MethodLens[] {
  if (!method || method.flows.length === 0) {
    return [{ title: 'Runs no Flows', tooltip: 'Its last run with code coverage ran no Flow.' }];
  }
  return method.flows.map((flow) => ({
    title: `${flow.flowName}: ${flow.elementsCovered} of ${flow.elementsTotal} elements`,
    tooltip: [
      `This test ran ${flow.elementsCovered} of the ${flow.elementsTotal} elements of ${flow.flowName}`,
      flow.versionNumber === undefined ? '' : ` version ${flow.versionNumber}`,
      flow.counted ? '' : ". This Flow type doesn't count toward Salesforce's Flow coverage requirement",
      '. Click to open its diagram.',
    ].join(''),
    flowName: flow.flowName,
  }));
}

/** The label above the test class, saying where the coverage comes from and how to refresh it. */
export function classLens(methods: readonly TestMethodCoverage[], org: string): MethodLens {
  const flows = new Set(methods.flatMap((m) => m.flows.map((f) => f.flowName.toLowerCase())));
  const title =
    flows.size === 0
      ? `Flow coverage from ${org}: no Flows run`
      : `Flow coverage from ${org}: ${methods.length} test method${methods.length === 1 ? '' : 's'} run ${flows.size} Flow${flows.size === 1 ? '' : 's'}`;
  return {
    title,
    tooltip:
      'From the coverage the last test run with code coverage recorded (sf apex run test --code-coverage). Click to refresh.',
  };
}
