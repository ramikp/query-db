# Code signing policy

> **Status: draft.** QueryDB releases are not code-signed yet. This policy takes effect once the project is accepted by SignPath Foundation.

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## What gets signed

- Only the Windows release of QueryDB, built from the source in [github.com/ramikp/query-db](https://github.com/ramikp/query-db) under the [Apache License 2.0](https://github.com/ramikp/query-db/blob/main/LICENSE).
- Builds are made by GitHub Actions from a version tag ([release workflow](https://github.com/ramikp/query-db/blob/main/.github/workflows/release.yml)). Files built on a personal machine are never signed.
- Third-party open-source components are included as part of QueryDB. They are not signed on their own.

## Roles

| Role | Who | Responsibility |
|---|---|---|
| Committers and reviewers | [@ramikp](https://github.com/ramikp) | Maintain the source; review every change from other contributors before it is merged. |
| Approvers | [@ramikp](https://github.com/ramikp) | Approve each signing request by hand. |

Everyone with these roles uses two-factor authentication on GitHub and SignPath.

## Privacy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

- QueryDB connects only to the database servers you add. It has no telemetry, analytics, accounts or automatic update checks.
- Passwords are stored in your operating system's credential store. Connection details, query history and saved queries stay on your computer.

## Reporting a problem

If you think a signed file is not what this policy describes, report it privately with **Report a vulnerability** on the repository's [Security](https://github.com/ramikp/query-db/security) tab.
