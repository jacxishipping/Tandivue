# Code signing policy

Tandivue is an open-source project licensed under the MIT License.

Free code signing is provided by [SignPath.io](https://about.signpath.io), with a certificate by [SignPath Foundation](https://signpath.org), once approved for the project.

## Team roles

- **Authors and committers:** repository maintainers with GitHub write access.
- **Reviewers:** repository maintainers who approve pull requests.
- **Approvers:** repository owners with authority to approve SignPath signing requests and publish releases.

Current repository members and permissions are visible in the [GitHub repository collaborators list](https://github.com/jacxishipping/Tandivue/settings/access).

## Signing controls

- Release binaries are produced from the GitHub Actions workflow in this repository.
- A tagged release is never signed without manual approval by an authorized project approver.
- SignPath verifies that submitted artifacts originate from an automated build of this source repository.
- Signed artifacts retain the Tandivue product name and the release version embedded during the build.
- Private signing keys remain in SignPath Foundation's HSM and are never exposed to the project or CI.

## Privacy

Tandivue does not transfer user information to third-party systems unless the user explicitly uses a configured collaboration endpoint. The viewer and host only connect to the gateway configured by the operator. Tandivue does not include advertising, analytics, or telemetry.

Release files may contain operational metadata such as the source commit, package version, Node.js version, and signing status. They do not contain host keys, session tokens, pairing codes, or private user data.

## Uninstallation

The portable release can be removed by deleting its extracted folder. The MSIX release can be removed through Windows **Installed apps**. Session data and configuration are stored separately under the user's Tandivue application-data folder.

## Required maintainer security

All maintainers with source-write or signing-approval permissions must enable multi-factor authentication on GitHub and SignPath.
