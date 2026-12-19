/** A component the org refused, with where in its file when the org says. */
export type DeployFailure = {
  fullName: string;
  type: string;
  problem: string;
  /** As the Salesforce CLI gives it: absolute, or relative to the project. */
  filePath?: string;
  /** 1-based, as the org reports it. */
  line?: number;
  column?: number;
};

export type DeployOutcome = { success: true } | { success: false; message: string; failures: DeployFailure[] };

/** Whether to deploy to the org: always to a sandbox, scratch org or trial; to production only when allowed, after typing its name. */
export type DeployGate = 'deploy' | 'confirm' | 'blocked';

export function deployGate(production: boolean, allowProduction: boolean): DeployGate {
  if (!production) return 'deploy';
  return allowProduction ? 'confirm' : 'blocked';
}

/** The sf arguments that deploy the source files to the org and wait for the result, as JSON. */
export function deployArgs(sourcePaths: readonly string[], targetOrg: string): string[] {
  if (sourcePaths.length === 0) throw new Error('Nothing to deploy.');
  return [
    'project',
    'deploy',
    'start',
    ...sourcePaths.flatMap((path) => ['--source-dir', path]),
    '--target-org',
    targetOrg,
    '--wait',
    '33',
    '--json',
  ];
}

/**
 * One command line for a shell. Windows runs `sf` through cmd.exe (it's `sf.cmd`), so each argument
 * is quoted there; quotes and `%` can't be passed safely through cmd.exe, so they're refused.
 */
export function shellCommand(command: string, args: readonly string[], platform: string): string {
  const quote = (arg: string) => {
    if (platform === 'win32') {
      if (/["%\r\n]/.test(arg)) throw new Error(`Can't pass ${arg} to the Salesforce CLI on Windows.`);
      return /^[\w@.:/\\=+-]+$/.test(arg) ? arg : `"${arg}"`;
    }
    return /^[\w@.:/=+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
  };
  return [command, ...args.map(quote)].join(' ');
}

type SfComponent = {
  fullName?: string;
  type?: string;
  componentType?: string;
  state?: string;
  /** In details.componentFailures. */
  problem?: string;
  /** In files, as the Salesforce CLI gives it, ending with (line:column). */
  error?: string;
  filePath?: string;
  fileName?: string;
  lineNumber?: number | string;
  columnNumber?: number | string;
};

type SfJson = {
  status?: number;
  message?: string;
  result?: {
    success?: boolean;
    status?: string;
    files?: SfComponent[];
    details?: { componentFailures?: SfComponent | SfComponent[] };
  };
};

const number = (value: number | string | undefined): number | undefined => {
  const n = typeof value === 'string' ? Number.parseInt(value, 10) : value;
  return n !== undefined && Number.isFinite(n) && n > 0 ? n : undefined;
};

function failure(component: SfComponent): DeployFailure {
  return {
    fullName: component.fullName ?? '',
    type: component.type ?? component.componentType ?? '',
    problem: (component.problem ?? component.error ?? 'Failed')
      .replace(/\s+/g, ' ')
      .replace(/\s*\(\d+:\d+\)$/, '')
      .trim(),
    filePath: component.filePath ?? component.fileName,
    line: number(component.lineNumber),
    column: number(component.columnNumber),
  };
}

/** The JSON the Salesforce CLI prints, which may follow other output. */
function parseJson(stdout: string): SfJson | undefined {
  const start = stdout.indexOf('{');
  if (start < 0) return undefined;
  try {
    return JSON.parse(stdout.slice(start)) as SfJson;
  } catch {
    return undefined;
  }
}

/** What `sf project deploy start --json` printed: success, or why it failed and which components the org refused. */
export function parseDeployOutput(stdout: string, stderr: string): DeployOutcome {
  const json = parseJson(stdout);
  if (!json) {
    const detail = stderr
      .trim()
      .split(/\r?\n/)[0]
      ?.replace(/[.,;:\s]+$/, '');
    return {
      success: false,
      message: `The Salesforce CLI (sf) couldn't deploy${detail ? `: ${detail}` : ''}. Is it installed and on the PATH?`,
      failures: [],
    };
  }
  const result = json.result;
  if (json.status === 0 && result?.success !== false) return { success: true };
  const fromFiles = (result?.files ?? []).filter((f) => f.state === 'Failed').map(failure);
  const details = result?.details?.componentFailures;
  const fromDetails = (Array.isArray(details) ? details : details ? [details] : []).map(failure);
  const failures = fromFiles.length ? fromFiles : fromDetails;
  const message =
    failures.length > 0
      ? `the org refused ${failures.length === 1 ? 'a component' : `${failures.length} components`}`
      : (json.message ?? result?.status ?? 'the deploy failed').replace(/\s+/g, ' ').trim();
  return { success: false, message, failures };
}

/** One output line per refused component. */
export function deployFailureLines(failures: readonly DeployFailure[]): string[] {
  return failures.map((f) => {
    const where = f.line ? ` (line ${f.line}${f.column ? `, column ${f.column}` : ''})` : '';
    return `${f.type ? `${f.type} ` : ''}${f.fullName}${where}: ${f.problem}`;
  });
}
