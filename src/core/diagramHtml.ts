import type { TestFlowView } from './coverage.js';

/** Where the webview loads Mermaid from, and what its content security policy allows. */
export type WebviewAssets = { mermaidUri: string; cspSource: string; nonce: string };

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The page that shows a Flow as one test method sees it. */
export function diagramHtml(view: TestFlowView, assets: WebviewAssets): string {
  const { flow } = view;
  const version = flow.versionNumber === undefined ? '' : ` version ${flow.versionNumber}`;
  const facts = [
    `<strong>${escapeHtml(view.className)}.${escapeHtml(view.methodName)}</strong> ran ${flow.elementsCovered} of ${flow.elementsTotal} elements.`,
  ];
  if (view.elementsCoveredByAnyTest !== undefined) {
    facts.push(`All tests together ran ${view.elementsCoveredByAnyTest} of ${flow.elementsTotal}.`);
  }
  if (!flow.counted) facts.push("This Flow type doesn't count toward Salesforce's Flow coverage requirement.");
  const body = view.mermaid
    ? `<ul class="legend">
    <li>✅ Run by this test</li>
    <li>🔷 Run only by other tests</li>
    <li>❌ Run by no test</li>
  </ul>
  <pre class="mermaid">${escapeHtml(view.mermaid)}</pre>
  <script nonce="${assets.nonce}" src="${assets.mermaidUri}"></script>
  <script nonce="${assets.nonce}">
    const dark = document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast');
    mermaid.initialize({ startOnLoad: true, securityLevel: 'strict', theme: dark ? 'dark' : 'default' });
  </script>`
    : `<p class="note">${escapeHtml(view.note ?? '')}</p>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${assets.cspSource} data:; style-src ${assets.cspSource} 'unsafe-inline'; script-src 'nonce-${assets.nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(flow.flowName)}</title>
  <style>
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 0 16px; }
    .legend { display: flex; gap: 16px; list-style: none; padding: 0; }
    .note { color: var(--vscode-descriptionForeground); }
  </style>
</head>
<body>
  <h2>${escapeHtml(flow.flowName)}${version}</h2>
  <p>${facts.join(' ')}</p>
  ${body}
</body>
</html>
`;
}
