---
name: nodexora-ui-review
description: Review implemented NodeXora Angular UI against approved visuals, responsive layouts, keyboard interactions, live Debian data and isolated failure scenarios.
---

# NodeXora UI review

Follow [Web checks](../../../apps/web/nodeXora/AGENTS.md), [design tokens](../../../apps/web/nodeXora/DESIGN_SYSTEM.md) and the agreed scenario in [the plan](../../../NODEXORA_PLAN.md). Report in Ukrainian.

- Identify the baseline, route, build and source. Compare the local Angular page to its approved reference at 1672, 820, 390 and 320 px. Inspect the actual view at each width. Record clipping, page overflow, long hostnames, IPv6, units, selected rows, tap targets and dialogs. Tables may scroll locally.
- Follow the main action and return using keyboard and pointer. Check focus restoration, Escape, reduced motion, refresh, browser Back and deep links. Check that updates do not shift selection or scroll.
- Use isolated mocks for denied access, timeouts, expired cursors, operation retries and recovery. Verify that a stale GET cannot overwrite newer WS data, missing points create gaps, and journal recovery leaves other subscriptions intact. Test only states relevant to this route.
- For LAN acceptance run local Angular against the configured Debian API after any necessary API deployment per [API instructions](../../../apps/api/AGENTS.md). Compare visible units, scope and time to the response. Inspect console, duplicate requests and active subscriptions after navigation. Do not trigger real administrative actions as a UI test.
- Report pass, fail or untested per case with viewport, expected and observed behavior, evidence and severity. Separate mock, local frontend and server results. Static screenshots alone cannot prove interaction. Do not publish Angular or change server configuration.
