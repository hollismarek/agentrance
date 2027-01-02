# Verification for coding and review agents

- Record each test, build, or verification check you run in [docs/VERIFICATION.md](docs/VERIFICATION.md). Include the command, scope, result, and any limitations. Identify the commit and describe any uncommitted changes covered by the result.
- Before running checks for a review, read the log and compare the recorded scope with the code under review. Reuse successful results when the relevant code and dependencies are unchanged. Run a targeted check when a specific concern needs evidence or the recorded result does not cover the change.
- Run resource-intensive builds and test suites sequentially on a shared machine. Record any additional checks in the same log so the next reviewer can reuse them.
