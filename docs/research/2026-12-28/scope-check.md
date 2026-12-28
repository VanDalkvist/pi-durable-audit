# Scope check · 0.2.2 · arc-000001, ISC-4/5

Post-assessment independent field check, not a pre-assigned Run. [Reviewed revision](https://github.com/VanDalkvist/pi-durable-audit/tree/af3680a17a65f09c0f61eb2559c4d4f00cd42a8b), exact packed CLI and public decoder, SHA-256 `0e8e48371a1cd060e0d1685c6c40e59130dfb1dd41e3b32a1fad8214d9825608`, local project dependencies. Two allowlisted threads on one consistent offline SQLite backup, limits 2 threads, 500 entries per thread. Only aggregates; no private fixture. [Prior independent timing and scope reference](https://github.com/VanDalkvist/arc-loop/blob/46ad0ce3cf9d5a122fed048ee2bd42bb21259237/docs/research/2026-12-28/audit-session-telemetry-max.md).

| Task cap | Overall | Tasks retained A/B | Phase 2 wall ms A/B | Matched pairs A/B | Total tokens A/B |
|---|---|---|---|---|---|
| 512 | ok, no issues | 150/80 | 606022/264164 | 85/46 | 6560781/2266059 |
| 64 | partial, TASKS_TRUNCATED | 64/64 | 606022/264164 | 85/46 | 6560781/2266059 |

Both caps: 154/84 entries, three complete phases per thread. The middle phase excludes follow-up; its wall time, pairs, tokens and catalog estimates (USD 0.096859908/0.043535994 rounded to nine decimal places, not payments) were observed in both runs. Two cap-512 exports were byte-identical. In 0.2.0 the task cap incorrectly suppressed phase wall metrics even with intact entries. This check covers that regression, not arbitrary stores, missing entries, ROI or a separate downstream installation.
