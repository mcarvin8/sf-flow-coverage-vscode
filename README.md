# SF Flow Coverage for VS Code

[![License](https://img.shields.io/badge/License-MIT-yellow.svg)](https://raw.githubusercontent.com/mcarvin8/sf-flow-coverage-vscode/refs/heads/main/LICENSE.md)
[![codecov](https://codecov.io/gh/mcarvin8/sf-flow-coverage-vscode/graph/badge.svg)](https://codecov.io/gh/mcarvin8/sf-flow-coverage-vscode)

See which Salesforce Flows each Apex test method runs, right above the test you're writing.

Salesforce records which Flow elements each test method reached. This extension shows that above each `@IsTest` method, and opens the Flow's diagram beside the test with each element marked as run by this test, by other tests, or by none. You can see which decision outcome or fault path still needs a test without leaving the editor.

It reads coverage with [sf-flow-coverage](https://github.com/mcarvin8/sf-flow-coverage), the CLI plugin that measures Flow coverage the way Salesforce does for deploying Flows as active.

![A test class with labels above each test method, a Flow's diagram beside it, and the Flow Coverage sidebar](images/overview.png)

<!-- TABLE OF CONTENTS -->
<details>
  <summary>Table of Contents</summary>

  - [Requirements](#requirements)
  - [Install](#install)
  - [Usage](#usage)
  - [Settings](#settings)
  - [Issues](#issues)
  - [License](#license)
</details>

---

## Requirements

- A Salesforce DX project open in VS Code, signed in to an org with the [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli), and a default org (`sf config set target-org <alias>`) or the `sfFlowCoverage.targetOrg` setting. The sf-flow-coverage plugin itself doesn't need to be installed.
- Flow coverage in that org: run the tests with code coverage, for example `sf apex run test --code-coverage --test-level RunLocalTests`. Deployments don't record it.

## Install

Search for **SF Flow Coverage** in the Extensions view, or install the `.vsix` from a [GitHub release](https://github.com/mcarvin8/sf-flow-coverage-vscode/releases) with **Extensions: Install from VSIX…**.

## Usage

### Sidebar

Click **Flow Coverage** in the activity bar. The sidebar shows:

<img src="images/sidebar.png" alt="The Flow Coverage sidebar with readiness, the open test's methods, the org's Flows, and drift from source" width="300">

- **Readiness**: the org's Flow coverage as Salesforce calculates it for deploying Flows as active, against the threshold, and how many more Flows need a test. It's the same number as `sf flowcov readiness`.
- **Open test**: when an Apex test class is open in the editor, each of its test methods with the Flows it runs and how many of their elements. Click a Flow to open its diagram as that test sees it.
- **The org's Flows**, grouped as no test, partly covered, fully covered, and screen Flows, which no Apex test can run. Click a Flow to open its diagram with every test's coverage and the tests that run it. Each Flow with no test has a **+ Test** button to [scaffold a test](#scaffold-a-test) for it.
- **Drift from source**: the Flows whose active version in the org differs from the project's file (±), that are active in the org with no file (−), or that have an active file the org doesn't run (+), as `sf flowcov drift` reports them. It compares the org's latest snapshot in the [Flow ledger](https://github.com/mcarvin8/sf-flow-coverage/blob/main/docs/ledger.md), and the card says how old that snapshot is. Click a Flow to open its file.

**Take snapshot** saves a snapshot of the org to the ledger, as `sf flowcov snapshot` does, and compares again. Commit it like any other file. **Check readiness**, or the refresh button in the sidebar's title bar, reads the coverage again.

### Above each test

Open an Apex test class. Above the class, a label names the org and how many of its test methods run Flows. Above each test method, a label names each Flow it runs and how many of its elements, for example `Account_Flow: 4 of 9 elements`, or says it runs none.

![Labels above an Apex test class and each of its test methods](images/test-labels.png)

Click a Flow's label to open its diagram beside the test:

| Mark | Meaning |
| --- | --- |
| ✅ | This test runs the element. |
| 🔷 | Only other tests run it. |
| ❌ | No test runs it. |

The labels and the sidebar show the coverage the org recorded at the last test run with code coverage. The readiness card says when the org's tests last ran. To update the coverage, [run the tests from VS Code](#run-tests), or run them another way and then click the label above the class, or run **SF Flow Coverage: Refresh**.

Each method's Flows are each Flow's active version, or its latest version when none is active.

### Run tests

Run tests in the org with code coverage without leaving VS Code, so the coverage isn't stale:

- **Run with coverage**, beside the label above a test class or under the sidebar's Open test, runs that class.
- **Run local tests** in the sidebar, or **SF Flow Coverage: Run Local Tests with Coverage**, runs every test in the org except managed packages', as `sf apex run test --test-level RunLocalTests --code-coverage` does.

![A test class running from VS Code, with its progress and a Cancel button](images/run-tests.png)

A notification shows how many test methods have run, with **Cancel** to abort the tests that haven't. When the run ends, the labels, the sidebar, the Flow file marks, and the status bar update with the new coverage. Tests that failed are listed in the output panel.

Running every local test asks first, since it can take a long time and replaces the org's coverage with this run's. In production, any run asks first.

### Deploy & run

**Deploy & run**, beside **Run with coverage** above a test class or under the sidebar's Open test, saves the class, deploys it to the org with the Salesforce CLI (`sf project deploy start --source-dir`), and then runs it with code coverage. Use it after writing or [scaffolding](#scaffold-a-test) a test locally. It needs the [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli) on the PATH.

If the org refuses the class, the problems are shown in the Problems panel at their lines and listed in the output panel, and the tests don't run.

It deploys to sandboxes, scratch orgs and trial orgs. A production org is refused: deploy to production through your release process. To deploy to production from here anyway, turn on `sfFlowCoverage.allowProductionDeploy`, which then asks you to type the org's name first.

### Scaffold a test

For a Flow no test runs, click **+ Test** beside it in the sidebar, **Scaffold an Apex test** on its page, or **Scaffold tests for all** under the sidebar's No test group. The command **SF Flow Coverage: Scaffold Tests for Flows with No Test** lets you pick the Flows from a list.

Each writes an Apex test class to the project, as `sf flowcov scaffold --target-org` does: it reads the Flow's file, and reads the org's required fields, validation rules, lookup filters, email alert recipients, and the picklist values each record type allows, so the records the test inserts meet them where they can. A single new class opens in the editor. Fill in its TODOs, then click [**Deploy & run**](#deploy--run) above it to see its Flow coverage. A class that already exists isn't overwritten. Managed package Flows are left out, since the project has no file for them.

### Flow files

Open a Flow's `.flow-meta.xml` file to see the org's coverage of it, for example to review a Flow change or to read it beside an extension that draws Flow files. Each element's `<name>` line has a mark in the gutter: green when a test runs it, red when no test does. Hover a mark for the element and its coverage.

Above the file, a summary says how many of the Flow's elements tests run, for example `Flow coverage: tests run 4 of 9 elements in dev`. Click it to open the Flow's diagram. It starts with ⚠ when the file and the org's active version don't have the same elements, since the marks may then be off. Retrieve or deploy the Flow so they match.

The marks are the org's active version's coverage mapped onto the file, as `sf flowcov transform` maps it. Inactive Flows and screen Flows aren't marked. Saving the file reads them again. Turn them off with `sfFlowCoverage.flowFileMarks`.

### Status bar

The status bar shows the org's Flow coverage as Salesforce calculates it for deploying Flows as active: `Flows 82%` when it meets the threshold, or `Flows 60% / 75%` with a warning color when it doesn't. Hover for how many more Flows need a test, and click to open the sidebar. Turn it off with `sfFlowCoverage.statusBar`.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `sfFlowCoverage.targetOrg` | (empty) | Org alias or username to read Flow test coverage from. Empty uses the project's default org. |
| `sfFlowCoverage.flowFileMarks` | `true` | Mark each element of an open `.flow-meta.xml` file as run by a test or by none. |
| `sfFlowCoverage.statusBar` | `true` | Show the org's Flow coverage in the status bar. |
| `sfFlowCoverage.allowProductionDeploy` | `false` | Let **Deploy & run** deploy to a production org, after you type its name. |
| `sfFlowCoverage.ledgerDir` | `flow-ledger` | Folder of the Flow ledger, relative to the project. Drift compares the org's latest snapshot there with source, and **Take snapshot** saves new ones there. |

## Issues

Bugs or feature requests? Submit an [issue](https://github.com/mcarvin8/sf-flow-coverage-vscode/issues). For problems with the coverage numbers, use the [plugin's issues](https://github.com/mcarvin8/sf-flow-coverage/issues).

---

## License

[MIT](LICENSE.md)
