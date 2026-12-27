---
name: nodexora-ui-spec
description: Define or audit NodeXora V3 screen behavior, mockup coverage, navigation, permissions and UI to Fastify data requirements before implementation.
---

# NodeXora UI specification

Use Ukrainian for the report and English for interface labels. Read the selected phase in [the plan](../../../NODEXORA_PLAN.md), [UI spec](../../../apps/UI_SPEC.md), [integration matrix](../../../apps/UI_INTEGRATION.md) and [design system](../../../apps/web/nodeXora/DESIGN_SYSTEM.md).

1. Inspect the requested route in Angular and open the relevant PNGs. Prefer an approved replacement under docs/ui-mockups/v3-approved, otherwise use v3. Preserve the running Dashboard. Count absent images separately. If a mockup is unavailable, state which visual conclusions remain unverified.
2. Trace the entire task from entry to return. For each visible control record screen ID, label, preconditions, resource identity, action, destination, pending/success/error states and focus on return. Include direct entry, reload and a resource disappearing while selected. Distinguish alternate examples from steps of one operation.
3. For each field compare Angular decoder, Fastify schema, [wire contracts](../../../apps/api/MONITORING_CONTRACTS.md) and Linux source. Record units, timestamp, quality, scope and fallback. Separate available, local mock, planned, missing API and owner decisions. A socket does not prove a process owner or remote access.
4. For writes identify permission, preview invalidation, verified outcome and audit link. On unknown outcome offer status lookup without resubmission. Never infer authorization from a PNG.
5. Report blockers by scenario, the smallest correction and an observable acceptance case. For documentation work update the maintained specifications within scope. Keep phase progress in the root plan. Generate only requested mockups, one full screen per image. Preview before saving and preserve V3.
