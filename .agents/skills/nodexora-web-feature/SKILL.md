---
name: nodexora-web-feature
description: Implement, refactor or review NodeXora Angular pages, shared UI, monitoring state and REST/WebSocket integration under apps/web/nodeXora. Use for the web side of cross-stack tasks. Exclude backend-only changes and unrelated Angular projects.
---

# NodeXora Web

Work in the existing standalone Angular npm project. Communicate in Ukrainian and keep interface text and identifiers in English unless requested otherwise.

## Choose the scope

- Read [frontend rules](../../../apps/web/nodeXora/AGENTS.md) and the relevant sections of [PROJECT_SPEC](../../../apps/PROJECT_SPEC.md). For UI changes use the [Design System](../../../apps/web/nodeXora/DESIGN_SYSTEM.md).
- For a named task follow its scope. Follow the authorized phase in [NODEXORA_PLAN](../../../NODEXORA_PLAN.md). Run Angular locally against the Debian API. Use mocks for isolated tests. For API changes follow [API deployment rules](../../../apps/api/AGENTS.md), then verify the local client against Debian.
- Inspect the working tree, existing route, callers, state and closest behavior tests. Preserve unrelated work. For a review request report evidence and risks without implementing unsolicited changes.

## Trace the relevant data

1. Locate the lazy page in app.routes.ts, its feature components and the shared control it uses. Identify the owner of the state before adding any service. For settings inspect Preferences and the app host bindings. For a new route check sidebar navigation and direct entry.
2. For monitoring read the relevant [wire contract](../../../apps/api/MONITORING_CONTRACTS.md) and compare the actual Fastify schema with the frontend type. HttpApi already unwraps the outer data. Choose between a direct DTO, a resource Sample, metrics.current sections and journal pages. Check nulls, units, source and timestamps. Do not copy backend filesystem types into the browser.
3. For live changes inspect resourceState and MonitorStream together. Prove that a late GET cannot replace a newer acknowledged WS baseline. Check same-sequence quality changes, new streamId, final unsubscribe and teardown. A log resync is a topic-specific recovery path. Do not assume it should close the entire connection.
4. If the feature needs new Linux data, state the gap. When backend work is in scope follow [API rules](../../../apps/api/AGENTS.md) and the repository API skill for that part. Preserve the existing read-only boundary.

## Deliver

Implement the smallest complete user flow, including recovery and keyboard interaction. Run the relevant checks in the frontend rules. For visible changes inspect the built page at desktop and narrow widths with identified data sources. Compare costs only under comparable conditions. Report actual checks, limitations and whether deployment occurred. During a plan run record evidence, then stop at the phase boundary.
