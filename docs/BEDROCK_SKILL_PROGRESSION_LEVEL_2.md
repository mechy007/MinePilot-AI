# MinePilot Bedrock skill progression — Level 2

MinePilot currently tracks 23 Level 2 capability profiles and 5 additional Level 1 foundational observation skills, including four multi-skill autonomous missions. The five Level 1 entries are deliberately not promoted to Level 2: they are narrow, read-only Bedrock primitives that form a reusable base for later upgrades. Neither level is a claim of expert mastery, a measured 10x performance gain, or successful execution on every Bedrock host. All skills still require current Bedrock evidence and Android live-world validation.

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
| Guardian companion mission | Chains survival patrol, selected-player escort and marked-home return with verified hand-offs |
| Safe scout and return | Chains bounded safe exploration with same-dimension return-home |
| Retrieve resource and return | Chains observed-drop retrieval and authoritative inventory delta with return-home |
| Player escort and return | Chains selected-player following with verified return-home |

Combat, eating, farming, multi-block construction and other roadmap-only actions remain unavailable until their Bedrock executors and authoritative postconditions exist. CI validates deterministic behaviour; it does not prove that the user's Xbox-hosted world accepts gameplay actions.


## Connected workflow model

The four mission profiles are compositions of the existing Bedrock task executor, not new packet-level actions. They share the world, entity, terrain, inventory, freshness, navigation, survival and movement-priority capabilities through the dependency graph in `BEDROCK_SKILL_ECOSYSTEM.md`. Only one task owns gameplay movement at a time. A mission advances only when the preceding task has a recorded server-verified outcome; failed, interrupted, stale or newly blocked stages stop the workflow.

Each mission requires one explicit user confirmation to begin. Selected-player and selected-drop workflows require those targets to already be selected, and every return workflow requires a marked home in the same dimension. Live-world validation remains separate from CI.
