import type { FlowView, TestFlowView } from './coverage.js';

/** Where a webview loads scripts from, and what its content security policy allows. */
export type WebviewAssets = { mermaidUri: string; cspSource: string; nonce: string };

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

const NOT_COUNTED = "This Flow type doesn't count toward Salesforce's Flow coverage requirement.";

/** A webview page with the VS Code theme's colors. `script` runs with the page's nonce. */
export function webviewPage(title: string, body: string, assets: Omit<WebviewAssets, 'mermaidUri'>, css = ''): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${assets.cspSource} data:; style-src ${assets.cspSource} 'unsafe-inline'; script-src 'nonce-${assets.nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0 16px; }
    .legend { display: flex; flex-wrap: wrap; gap: 16px; list-style: none; padding: 0; }
    .note, .muted { color: var(--vscode-descriptionForeground); }${css}
  </style>
</head>
<body>
${body}
</body>
</html>
`;
}

function drawing(view: { mermaid?: string; note?: string }, legend: string[], assets: WebviewAssets): string {
  if (!view.mermaid) return `<p class="note">${escapeHtml(view.note ?? '')}</p>`;
  return `<ul class="legend">${legend.map((item) => `<li>${item}</li>`).join('')}</ul>
  <pre class="mermaid">${escapeHtml(view.mermaid)}</pre>
  <script nonce="${assets.nonce}" src="${assets.mermaidUri}"></script>
  <script nonce="${assets.nonce}">
    const dark = document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast');
    mermaid.initialize({ startOnLoad: true, securityLevel: 'strict', theme: dark ? 'dark' : 'default' });
  </script>`;
}

const versionText = (versionNumber?: number) => (versionNumber === undefined ? '' : ` version ${versionNumber}`);

/** The page that shows a Flow as one test method sees it. */
export function diagramHtml(view: TestFlowView, assets: WebviewAssets): string {
  const { flow } = view;
  const facts = [
    `<strong>${escapeHtml(view.className)}.${escapeHtml(view.methodName)}</strong> ran ${flow.elementsCovered} of ${flow.elementsTotal} elements.`,
  ];
  if (view.elementsCoveredByAnyTest !== undefined) {
    facts.push(`All tests together ran ${view.elementsCoveredByAnyTest} of ${flow.elementsTotal}.`);
  }
  if (!flow.counted) facts.push(NOT_COUNTED);
  const legend = ['✅ Run by this test', '🔷 Run only by other tests', '❌ Run by no test'];
  return webviewPage(
    flow.flowName,
    `  <h2>${escapeHtml(flow.flowName)}${versionText(flow.versionNumber)}</h2>
  <p>${facts.join(' ')}</p>
  ${drawing(view, legend, assets)}`,
    assets,
  );
}

/** A button that asks the extension to scaffold a test, with the page script that sends it. */
function scaffoldAction(flowName: string, nonce: string): string {
  const message = escapeHtml(JSON.stringify({ type: 'scaffold', flowNames: [flowName] }));
  return `<p><button class="action" data-message="${message}">Scaffold an Apex test</button>
  <span class="muted">Writes a test class for this Flow to fill in, as <code>sf flowcov scaffold</code> does.</span></p>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.addEventListener('click', (event) => {
      const target = event.target.closest('[data-message]');
      if (target) vscode.postMessage(JSON.parse(target.dataset.message));
    });
  </script>`;
}

const ACTION_CSS = `
    .action { font: inherit; padding: 6px 12px; border-radius: 3px; border: 0; cursor: pointer; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .action:hover { background: var(--vscode-button-hoverBackground); }`;

/**
 * The page that shows a Flow as all tests together see it, with the tests that run it. With
 * `scaffoldable`, a Flow no test runs gets a button to scaffold one.
 */
export function flowHtml(view: FlowView, counted: boolean, assets: WebviewAssets, scaffoldable = false): string {
  const { flow } = view;
  const facts = [
    flow.covered
      ? `${plural(flow.tests.length, 'test method')} together ran ${flow.elementsCovered} of ${flow.elementsTotal} elements.`
      : 'No Apex test runs this Flow.',
  ];
  if (!counted) facts.push(NOT_COUNTED);
  const tests = flow.tests.length
    ? `<h3>Tests that run it</h3>
  <ul>${flow.tests.map((t) => `<li><code>${escapeHtml(t.className)}.${escapeHtml(t.methodName)}</code></li>`).join('')}</ul>`
    : '';
  return webviewPage(
    flow.flowName,
    `  <h2>${escapeHtml(flow.flowName)}${versionText(flow.versionNumber)}</h2>
  <p>${facts.join(' ')}</p>
  ${flow.covered ? drawing(view, ['✅ Run by a test', '❌ Run by no test'], assets) : ''}
  ${tests}${!flow.covered && scaffoldable ? scaffoldAction(flow.flowName, assets.nonce) : ''}`,
    assets,
    ACTION_CSS,
  );
}
