---
name: review-test-source-assertions
description: Review AgentMux tests and verification scripts that inspect production source. Use for source-assertion warnings, tests that break under equivalent refactoring, or a focused audit of over-defensive test gates.
---

# Review test source assertions

Run `pnpm lint:test-source-assertions` from the repository root. Use `--base <review-base>` for a committed change or `--all` for a repository audit. A warning names a test expression and the source it reads. Inspect the expression, its input and the test's purpose before assigning a finding.

1. Name the result or invariant the assertion is meant to protect. Find its owning contract via [the test strategy](../../../docs/testing/strategy.md#任务验收与假绿防护) and the relevant design topic. Dependency direction, a public export and other static contracts can be checked from their authoritative inputs. If what matters is whether a consumer calls an operation successfully, follow the actual consumer and its observable result.
2. Check two distinct counterexamples. Apply an equivalent source change to the original behavior test, such as extracting a helper or changing import formatting. Then make the behavior wrong and check that a replacement test fails on the outcome. Isolate each variant and record its version, input, consumer and failing assertion. A missed transformation or fixture error leaves the case unverified.
3. For readiness, timeouts, budgets or early returns, follow [the interception and resource criteria](../../../RED-LINES.md). Identify the exact operation being blocked, the authority for the limit and any healthy path that should stay available. Use the severity rules in the test strategy to decide what blocks a change.

Report the assertion location, protected contract, consumer and observed counterexamples. State the smallest justified change and any evidence still missing. A lint warning alone carries no severity or release decision.
