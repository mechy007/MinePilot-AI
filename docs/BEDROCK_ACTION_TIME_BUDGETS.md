# Bedrock action time budgets

MinePilot uses a shared action-time manager for basic gameplay actions. The default target is 3,000 ms; frequently repeated controls have tighter targets.

| Action | Target |
| --- | ---: |
| Look / rotate | 300 ms |
| Move / stop / sprint / jump / attack | 500 ms |
| Select hotbar item | 500 ms |
| Equip item / drop item | 1,000 ms |
| Pick up item / open container | 2,000 ms |
| Place block / break block / craft recipe | 3,000 ms |
| Other basic actions | 3,000 ms default |

## Timing semantics

- **Local execution** measures MinePilot command handling through packet dispatch.
- **Server acknowledgement** measures the time from dispatch to authoritative server evidence, when the executor exposes that evidence.
- **End-to-end elapsed** measures from command receipt to verified completion.
- A target overrun is telemetry and a performance regression signal, not an instruction to cancel a valid Bedrock action.
- An action is not reported as successful until its required server postcondition is verified.
- Network/server wait is reported separately from local processing so a slow connection does not conceal local inefficiency.

The time manager retains bounded recent history and per-action count, within-target rate, average, p95 and acknowledgement averages. It does not shorten protocol safety windows or bypass inventory, reach, terrain, or server-confirmation checks.

## Acceptance target

At least 95% of basic actions should finish within their target in controlled stable-network tests. Report local dispatch and server acknowledgement distributions separately. Multi-step goals are not constrained to three seconds total; each constituent basic action is.
