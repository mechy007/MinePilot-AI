# MinePilot Bedrock skill progression — Level 2

MinePilot currently tracks 19 Level 2 capability profiles and 5 additional Level 1 foundational observation skills. The five Level 1 entries are deliberately not promoted to Level 2: they are narrow, read-only Bedrock primitives that form a reusable base for later upgrades. Neither level is a claim of expert mastery, a measured 10x performance gain, or successful execution on every Bedrock host. All skills still require current Bedrock evidence and Android live-world validation.

| Skill | Level 2 implementation improvement |
|---|---|
| World inspection | Explicit world/dimension readiness and observation-generation provenance |
| Inventory observation | Fresh full inventory and resolved item registry checks |
| Terrain awareness | Separate coverage, risk and unknown-cell accounting |
| Three-layer analysis | All three layers derive from one entity observation read |
| Entity awareness | Stale and future-dated observations are excluded |
| Player following | Continuous target reevaluation, safe wait/hold and bounded movement |
| Return home | Same-dimension target checks and repeated route planning |
| 3D pathfinding | Bounded A* plus route-cell and continuity revalidation |
| Obstacle avoidance | Eight-neighbour hazard buffer; unknown cells remain blocked |
| Automated jumping | Verified one-block step-up and short jump pulse |
| Automated sprint | Three straight, flat verified segments; short pulse; no jump combination |
| Manual movement | Separate manual-input ownership and clear release state |
| Movement priority | Autonomy relinquishes control without cancelling manual movement |
| Survival safety | Safety and position-freshness gates on every autonomy pulse |
| Observation freshness | Bounded entity TTL and stale-exclusion diagnostics |
| Drop retrieval | Observed drop target and authoritative inventory delta |
| Single-block mining | Confirmation, bounded duration and server block-change evidence |
| Single-recipe crafting | Server recipe ID, stack response and inventory delta |
| Single-block placement | Operator permission, observed air target, command acknowledgement and block update |

Combat, eating, farming, multi-block construction and other roadmap-only actions remain unavailable until their Bedrock executors and authoritative postconditions exist. CI validates deterministic behaviour; it does not prove that the user's Xbox-hosted world accepts gameplay actions.
