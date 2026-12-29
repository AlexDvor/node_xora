# Monitoring contracts and Angular handoff

Updated: 2026-11-26. Scope: single Debian LAN server, read-only API. This is a
development contract, not a claim of production readiness. Architecture remains
Route → Controller → Service → Linux Provider. The legacy LAN profile provides
read-only monitoring without application credentials. NX12 adds a separate
[protected profile](#protected-access-profile).

## Sources and shared collection

One `MetricsCollector` per API process starts in Fastify `onReady` and stops in
`onClose`. All frequent REST and WebSocket metrics use this cache; clients never
create their own Linux collectors. Independent jobs do not overlap themselves.
An overdue job is aborted at 5 seconds; a late result is discarded. A job which
ignores abort cannot be retried until it settles. Other jobs continue.

| Resource | Source | Default interval | Units/semantics |
|---|---|---|---|
| RAM | `/proc/meminfo` | 2 s | `MemTotal`, `MemAvailable` × 1024; used=total-available |
| Swap | `/proc/meminfo` | 2 s | `SwapTotal`, `SwapFree` × 1024; disabled ⇒ false/0/null |
| CPU | `/proc/stat`, boot ID | 2 s | Delta of first eight CPU fields; idle+iowait are idle; guest not added twice |
| Load | Linux `os.loadavg()` | 2 s | Task averages over 1/5/15 minutes, not percentages |
| Uptime | `/proc/uptime`, `/proc/stat` btime, kernel boot ID | 2 s | Seconds; boot wall-clock time and identity |
| Host identity | `os`, `/etc/os-release`, `/proc/cpuinfo` | 10 s | Physical topology may be null; logical CPUs are separate |
| Disk | `statfs('/')`, `/proc/self/mountinfo` | 10 s | Bytes; used=total-free; percent=used/total; available excludes reserved blocks |
| Temperature | read-only hwmon | 10 s | Celsius; stable device path+sensor ID; labels from driver, faults=null |
| Network | `ip -j -d address`, `/proc/net/dev` | 2 s | Counter strings; delta bytes / actual monotonic elapsed seconds |
| Connections | `/proc/net/{tcp,tcp6,udp,udp6}` | 10 s | Current namespace, at most 2048 sockets, no PID mapping |
| Processes | bounded `/proc` scan | 3 s | RSS bytes; CPU 100%=one logical CPU; safe comm only |
| Sessions | logind D-Bus via busctl/loginctl | 3 s | Online/active interactive user sessions; idle is still connected |
| Services | D-Bus via `systemctl` JSON | 10 s | Loaded system and current-user services, not all installed unit files |
| Routes | rtnetlink via `ip -j` IPv4/IPv6 | 10 s | All visible tables, next hops preserved |
| Journal | own user journal, NodeXora unit | On request/follow | Bounded JSON pages; one shared follow process for live subscribers |

Engineering choices are recorded explicitly: installed `iproute2` provides rtnetlink
access instead of adding a native netlink library; `systemctl`, `busctl` and
`loginctl` are fixed D-Bus clients. Providers use `execFile`/`spawn` with validated
argv, never shell interpolation. Ordinary commands have a 3 s timeout and 2 MiB
output bound. A missing tool or denied read is reported, not replaced with zero.
No tools, drivers, permissions or OS packages are installed automatically.

The selected network total is only the observed physical LAN interface `enp5s0`
while UP. Loopback, Wi-Fi when down and virtual links are not added to that total.
Per-interface counters remain visible. Current address means the global IPv4
address on that interface; if it disappears, currentAddress=null with a reason.
No external public-IP service is enabled. These choices live in
`src/config/monitoring.ts`; a server with another interface needs explicit config
adjustment and deployment. Preferred-interface configuration is not a claim that
the IP address is permanently fixed.

### Root block device activity

The shared disks task also reads the root mount's major:minor from mountinfo
and resolves /sys/dev/block/<major>:<minor>. Its stat fields 3 and 7 count
[512-byte sectors](https://docs.kernel.org/block/stat.html). The API subtracts
integer counters before converting to bytes per actual monotonic second.
No extra privileges or client-specific device scans are required.

GET /api/v1/system/disks, metrics.current and system.disks share the additional
blockDevice and model (nullable) and io fields. io.status is ok, warming_up
(first sample, device change or reset) or unavailable (missing counters).
Only ok has numeric readBytesPerSecond, writeBytesPerSecond and windowSeconds.
Missing sysfs data does not invalidate capacity. The device may be a partition
or logical volume. This is not a full drive inventory. The browser keeps up to
90 samples within 15 minutes on the active page and leaves gaps for skipped
measurements. The metrics/history series list is unchanged.

## REST and sample contract

Generated OpenAPI at `/api/json` and Swagger at `/api/` describe implemented HTTP
schemas. They are generated from code, never maintained as a second manual file.
Existing RAM/swap `{ data: DTO }`, URLs, formulas, error codes and no-store policy
are preserved. Their collectedAt now identifies the cached collection, not each
HTTP request. Their collector failure/stale state returns the existing 503 error.
Health remains liveness only. Host info/load/uptime also return `{ data: DTO }`.

New sampled resource endpoints return `{ data: Sample }`:

```json
{
  "data": {
    "streamId": "example-api-stream",
    "sequence": 1,
    "collectedAt": "2026-11-26T00:00:00.000Z",
    "lastSuccessAt": null,
    "source": "mock",
    "quality": "warming_up",
    "reason": "COLLECTOR_STARTING",
    "data": null
  }
}
```

This is an illustrative mock example, not server evidence. States:

- `ok`: measurement available.
- `warming_up`: no baseline or collection not yet available; rates are null.
- `partial`: some readings or rows are unavailable; use per-field reasons.
- `unavailable` / `permission_denied`: failed attempt, data=null; lastSuccessAt
  preserves the previous success time. Do not display unknown values as zero.
- `stale`: cached data is older than three normal intervals, measured with the
  monotonic clock. Retained values are visibly old, never relabelled as fresh.

No resource sources are read atomically with each other. `metrics/current`
returns schemaVersion=1, streamId, global sequence, sections with their own
sequences/timestamps/quality, capabilities and API runtime diagnostics. A global
sequence is a cache revision, not a timestamp or durable counter. Counters reset
after API restart; bootId separately identifies an OS restart. Optional absent
metadata is null with a documented field/resource reason.

Versioning: preserve existing `/api/v1` RAM/swap contracts; new resources are
additive. Future incompatible response changes require an explicit contract
decision and corresponding schemas/tests; this implementation does not promise
compatibility for undocumented fields. REST errors keep `{error:{code,message}}`.
Invalid queries=400, unknown resources=404, stale process cursors=409,
unavailable direct providers=503. Sampled endpoints may return HTTP 200 with an
explicit unavailable resource state; clients must inspect quality.

## Bounded queries

- Processes: sort cpuPercent/rssBytes/pid/name, asc/desc, UID and name search
  (128 characters), limit default 100/max 200. Scan max 4096 PIDs in batches of
  eight. UID names come from `/etc/passwd`, cached 60 s; unresolved UID name=null.
  No command line, environment, terminal contents or secrets are read.
  PID identity=bootId+PID+startTicks. First process CPU sample=null, not zero.
  RSS/MemTotal uses the shared RAM denominator; missing denominator=null/reason.
- Process cursors bind stream, snapshot sequence, sort, filters, page size and
  offset. Changed snapshot=409 RESYNC_REQUIRED; restart at first page. Ties use PID.
- Services: detail only for a unit present in the shared snapshot, validated
  `.service` name and scope system/user. runningCount counts active+running in the
  reported scope. Active does not establish health or listening ports. No ports
  are guessed from unit names. Main PID is read on detail, otherwise null.
- Journal: only `nodexora-api.service` in current user's journal. Limit 100/max
  200, priority 0–7, ISO since/until, opaque cursor max 2048 characters. Structured
  output is bounded at 2 MiB; extremely large pages fail rather than exhaust RAM.
  Initial page is recent, ordered oldest→newest. Cursor reads forward after the
  previous entry. Rotation/failed cursor=409; query afresh and show a gap. Empty
  successful journal is distinct from denied/unavailable source. Best-effort
  redaction strips common credential patterns/control characters and truncates
  each message to 16384 characters; it is not a guarantee that arbitrary secrets
  can be detected. Application code must never log credentials.
- History: 15 minutes in memory, reset after API restart. Fixed series cpu,
  memory, swap, rx, tx; temperature:<sensorId> discovered from current snapshot.
  At most 64 temperature series and 451 raw points per series (at most 31119
  points across all 69 series); memory depends on actual string/object sizes.
  Query at most eight unique series, 15-minute range and 1000 bucket points total.
  Resolution is 2–900 s; mean/min/max over actual samples, never sums of rates.
  windowStart denotes bucket, collectedAt the last real observation. A missing
  value keeps aggregates null. Empty intervals have no invented points; clients
  show gaps. availableFrom/To and insufficientHistory describe startup coverage.

These bounds are selected development settings authorized by the owner. They are
not measured production capacities, SLOs or guarantees. Actual observations belong
in the plan. After the three-client measurements the owner
approved initial development comparison budgets: RSS ≤ 200 MiB and mean Event Loop
delay ≤ 50 ms for that scenario. These are not production SLOs or guarantees for
other loads; future production budgets require a separate decision.

## WebSocket protocol v1

One connection per browser: `/api/v1/ws` through the existing Nginx, port 80.
No application credentials. Nginx repeats LAN allow/deny for exact WS location,
uses upstream HTTP/1.1, Upgrade/Connection headers and a 60 s read timeout.
`@fastify/websocket` 11.x targets Fastify 5; schemas are shared with REST using
Ajv validation and fast-json-stringify serialization.

Client messages:

```json
{"type":"subscribe","requestId":"cpu-1","topic":"system.cpu","intervalSeconds":5}
{"type":"unsubscribe","requestId":"pause-1","topic":"system.cpu"}
```

Allowed intervals=2/5/10/30 s, default 5. Re-subscribing updates delivery interval
and returns an immediate snapshot; it does not start another collector.
Supported topics: system.cpu/memory/swap/load/uptime/disks/temperature/sessions,
network.interfaces/traffic/connections, processes, services, routing.routes,
metrics.current and logs. Filters are not accepted in this version.

`subscribed` acknowledges requestId, subscriptionId, topic, interval and streamId.
`snapshot`/`update` include protocolVersion=1, type, topic, subscriptionId,
requestId (null for unsolicited updates), streamId, sequence, collectedAt and data.
For resource topics data is the same Sample as REST. metrics.current contains
the composed snapshot; its envelope collectedAt=null, since sections own times.
Sequences are per resource/topic (metrics.current uses the global cache revision),
never comparable across unrelated streams. `error` reports invalid messages;
`resync_required` explicitly reports slow clients or log gaps. Invalid messages
do not become HTTP errors after upgrade. `unsubscribed` acknowledges pause.

Limits: 16 sockets, 16 subscriptions/socket, incoming payload 4096 bytes,
outgoing queued+current message at most 1 MiB. Gauges deliver the newest shared
sample at client interval; intermediate measurements may be skipped deliberately.
Logs use one shared event-driven `journalctl --follow` process, only while there
are subscribers. Each raw line is bounded at 64 KiB. Reader errors, oversized
lines and reconnect report resync_required; no claim of lossless delivery is made.
Slow clients receive resync_required then close 1013. Dead clients without pong
are terminated on the next 15 s heartbeat cycle. Subscriptions, timers, reader
and handlers are removed on disconnect/shutdown.

Angular handoff (contract only; `apps/web` remains untouched):

1. GET initial data/history, then open one WS and subscribe to visible resources.
2. Apply acknowledged WS snapshot as baseline; an older REST response must not
   overwrite newer samples. Deduplicate using streamId+topic+sequence; for logs
   deduplicate entry cursors. Quality may change even without a new measurement.
3. For live logs subscribe first, buffer updates, GET recent entries after the
   resync notice, then merge by cursor. Reconnect has an explicit gap/resync path.
4. Pause unsubscribes metrics but keeps heartbeat; resume resubscribes and applies
   immediate snapshots. Do not run REST polling and WS updates for the same data.
5. Reconnect with exponential backoff plus jitter; allow only one pending socket
   and one reconnect timer. Subscribe again after reconnect; streamId change
   invalidates previous cache/history assumptions. No missed-message replay promise.
6. Disconnect/error/heartbeat failure removes green connection status. Preserve
   old values with stale/lost-connection labels. A failed sensor is not a dead API.
7. History selection affects graphs only, not current cards. RAM/uptime displayed
   twice use the same shared sample; Users means Debian login sessions, not PIDs
   or browser connections. Frontend formats bytes and rounding consistently.

### Firewall status · NX15

`GET /api/v1/firewall/status` requires the Linux HTTPS operator session. The source
is a root-owned, read-only snapshot of `LC_ALL=C ufw status verbose` from
`/run/nodexora-ufw/status`. The API does not invoke UFW or accept changes.
`collectedAt` is the snapshot file timestamp in UTC. Reports older than three
minutes are stale. A disabled firewall, absent or invalid report, and denied
file access are distinct states. Only an active report supplies default
policies and ordered rules within each direction. The To and From fields keep
UFW's address, port and interface notation. Rule comments are excluded.
The report covers the rules managed and listed by UFW. Reachability needs a
separate observation from a named source.

## Verification and operations

Run local format/check/build/tests from `apps/api`. Real WS tests need permission
for loopback sockets. `deployment/update/deploy.sh` builds a fresh artifact, ships only
dist/package manifests, performs Linux preflight and systemd activation with
rollback. Nginx updates are separate reviewed owner-run sudo operations with backup/validation;
the completed one-time WebSocket migration script has been removed.
Do not rerun first-install setup over an existing snippet.

`deployment/checks/verify-server.mjs` runs via SSH stdin from the runtime directory. It
compares raw `/proc`/statfs/ip data, checks endpoints and three WS clients through
Nginx for 35 s/two heartbeat cycles. Comparison bounds are defined in that script
before execution; they are verification tolerances, not production targets.
The temporary server JSON report was removed at the owner's request;
the plan retains the measurement summary and LAN/startup/fingerprint results.
`deployment/checks/verify-lan.mjs` repeats the LAN REST/WS check from Windows.
A reboot test must compare bootId and
check service/Nginx availability after return; enabled+linger alone is not proof.
F10 persists only the aggregates below. System journal retention is unchanged.

## Minute archive (F10)

`GET /api/v1/metrics/archive?series=cpu&from=2026-12-01T00:00:00Z&to=2026-12-01T06:00:00Z`

- One series per request. CPU, RAM and swap use `cpu`, `memory`, `swap` in percent. Network `rx` and `tx` are bytes per second. Use `temperature:<id>` in °C with the URL-encoded sensor id from the current snapshot. The key is a bound SQLite parameter, never a path to read. A missing series returns an empty page.
- ISO date-times with offsets on minute boundaries, from inclusive and to exclusive. Range is positive, up to 7 days, ending no later than the current minute boundary. The first page covers at most 360 minutes, even for sparse series. Response data has series, from, to (page end), nextFrom (UTC ISO string or null) and ascending points. Continue with nextFrom as from and the original to. Expired windows may be empty. Invalid queries return 400, an unavailable or busy archive returns 503.
- Point time is UTC epoch milliseconds at minute start. count, min, max and arithmetic mean cover valid observations only. A partial input, invalid sample, first minute or graceful shutdown within the minute marks partial. Never fabricate zeros or fill empty minutes. A restart within a minute merges counts and sums, marks the minute partial and records the last streamId. Break the line on stream changes or skipped minutes. Sensor IDs reflect the Linux device path and may change after a reboot.
- The collector supplies the same values as RAM history to a bounded accumulator. A worker handles SQLite, expiry and reads. It writes up to 69 aggregates per transaction, checks for closed minutes every 5 s and flushes on graceful shutdown. An abrupt exit or failed write can leave a gap. There is no replay. Expiry runs on flush, oldest first, up to 512 rows per deletion. The primary key is (series, minute), with an extra expiry index on minute. SQLite page count caps the main file at 256 MiB. Temporary rollback journals, migration copies and manual backups require separate space.
- The archive is independent of the 15-minute RAM endpoint and has no WebSocket topic. Mock instances use an in-memory database. Existing LAN access policy applies.
## Protected access profile

The optional NX12 profile requires HTTPS for REST and WSS on Debian loopback.
Use the [deployment instructions](deployment/README.md#окремий-захищений-профіль-nx12).
Unchanged LAN endpoints continue to use their existing authorization policy.

| Method and path | Protected-profile behavior |
|---|---|
| GET /api/v1/health | Public availability check |
| POST /api/v1/auth/login | Exact origin, JSON `account` and `password`. Sets the session cookie and returns `data.account`, `data.role`, `data.permissions` and `data.expiresAt` |
| GET /api/v1/auth/session | Returns the same session shape. Does not extend idle time |
| POST /api/v1/auth/logout | Exact origin. Revokes the session and expires the cookie. Returns 204 |
| GET /api/v1/auth/members | Owner only. Lists account names, versions, grants and suspension state |
| POST /api/v1/auth/members | Owner only and exact origin. Creates a member with a passphrase or changes the grants, passphrase or suspension state of an existing account with its observed version. Revokes that member's active sessions |
| POST /api/v1/auth/members/remove | Owner only and exact origin. Removes one member by account and version, and revokes its sessions |
| POST /api/v1/auth/members/sign-out | Owner only and exact origin. Revokes all sessions for the named member |
| POST /api/v1/auth/owner | Owner and exact origin. Verifies the current passphrase with the root service, updates the canonical Owner login and optional new passphrase, and revokes authenticated sessions and privileged unlocks |
| Monitoring, journal and Swagger | Require the operator cookie. Protected responses use `Cache-Control: no-store` |
| WSS /api/v1/ws | Requires the configured origin and session at upgrade. Ends delivery and closes with 4001 when the session is revoked or expires |

Members can read protected monitoring. Additional grants are `files`,
`file-writes`, `file-permissions`, `nginx`, `audit` and `service-control`.
The two file mutation grants require `files`. The unprivileged service profile
determines which Linux actions can be performed.

### NX13 test service and audit

Routes are under `/api/v1` in the protected Linux profile. Writes require the operator session and the configured HTTPS origin. The catalog contains Start, Stop and Restart for `local/user/nodexora-f13-test.service`. The user systemd test unit runs as the same unprivileged user as the API.

| Route | Behavior |
|---|---|
| GET /admin/service | Stable active/inactive state, dispatch block and latest operation for the operator |
| POST /admin/service/preview | Exact `server`, `unit`, `scope` and `action`; returns a 60-second preview bound to this session |
| POST /admin/service/{id}/confirm | Records intent before dispatch and returns the verified, pending or unknown outcome. Repeats use the existing ID |
| GET /admin/service/{id} and POST /admin/service/{id}/reconcile | Read the attempt or compare its expected outcome with current systemd state. Neither dispatches a service action |
| GET /audit and GET /audit/{id} | Operator-scoped log and timeline. List supports `q`, `status`, and the numeric `before` cursor returned as `next` |

Audit records are retained for 30 days. If an unresolved intent ages out, a boolean safety hold remains and further commands fail closed. Result verification compares state within the same Debian boot. Raw process metadata, session tokens and command output are excluded from audit responses.

### NX14 read-only workspace and Nginx

These GET routes require a protected Linux operator session.

| Route | Behavior |
|---|---|
| GET /api/v1/files/locations | Lists block devices from `lsblk` joined to mount points from `/proc/self/mountinfo`. Each device reports its path, type, byte size, filesystem, mount path and nullable browse target. `devices: null` signals unavailable inventory |
| GET /api/v1/files?location=&path=&cursor= | Lists up to 200 entries per page from a bounded scan of up to 5,000 entries. The location defaults to `workspace`. Use `home` for the API service account's home directory, `system` for `/`, or an opaque disk target from the inventory. The relative path is omitted at the location root. Entries include opaque version, UTC timestamp, byte size or null for folders, owner label, numeric group ID, Linux permission bits and optional `blocked: true` for an inaccessible folder. An invalidated cursor returns 409. The response exposes `next` and `truncated` |
| GET /api/v1/files/preview?location=&path= | Returns versioned UTF-8 source for eligible TXT, Markdown, CSV, JSON, HTML and HTM files up to 64 KiB. System preview for members covers publicly readable documentation under `/usr/share/doc` and `/var/www/html` when granted `website-read`. The Owner can also preview eligible files in visible Debian paths. An editable system file includes `editable: true`. Eligible Home and disk files have the Linux read bit for other users. Denied, missing, changing, oversized and unsupported entries have separate outcomes |
| POST /api/v1/files/system-access | Owner and exact origin. Receives the Owner passphrase for independent verification by the root service and returns `expiresAt`. The process holds the grant in the authenticated session for up to five minutes. It routes system listing, preview and save through the root service while active |
| POST /api/v1/files/system-text | Exact origin and Owner or member with existing write authority and matching directory rules when configured. Requires `id`, relative `path`, observed `version`, UTF-8 `content` and `confirmed: true`. System-wide privileged editing requires an active Owner unlock. The service uses the Debian root filesystem and supported local mounts with protected paths excluded. Saves a backup and records the result in File activity |
| POST /api/v1/files/system-delete-preview | Unlocked Owner. Returns the relative path, recursive entry count, size and observed manifest. The same manifest is required when the delete is confirmed |
| POST /api/v1/files/system-operations | Unlocked Owner and exact origin. Audits confirmed creation, move, rename, permissions, ownership, trash, restore and permanent deletion. Purge requires the text `DELETE`. Moves and restoration preserve the source filesystem |
| GET /api/v1/files/system-trash and /api/v1/files/system-download | Unlocked Owner. Returns the Debian Recycle Bin index or a versioned stream for an existing regular file |

Member records may contain directory rules. A null rule set retains the
existing feature grants. An empty set blocks file paths. Each rule limits
paths and actions for Workspace, Home or Debian. Existing Linux permissions
and feature grants also apply. Mutations with a source and destination check
both paths. Directory listings only expose permitted entries or their parents.
Recursive Workspace operations require recursive rules at every affected scope.
| GET /api/v1/files/media?location=&path= | Returns JPEG, PNG, GIF or WebP for Preview, or PDF for Edit PDF, up to 16 MiB under the same location and file access rules. The file header must match its extension. The response is binary with its declared media type, attachment disposition and `nosniff` |
| GET/HEAD /api/v1/files/pdf?location=&path= | Streams a verified PDF inline without a preview size cap, with single byte ranges, content length and file version as an ETag. Protected session and location rules apply. Home also accepts PDFs owned by and readable by the service account |
| GET /api/v1/nginx/site | Returns the one approved enabled site's declared names, listeners, TLS flags, include presence and file modification time. Returns `site: null` when the source is unsupported or unavailable. The systemd unit is read separately through /services/nginx.service |

Workspace operations deny relative traversal, hidden names, symbolic links,
cross-mount descent and files with multiple hard links. Read-only disk targets
are limited to separately mounted filesystem roots under `/media` or `/mnt`.
The opened mount identity is checked again on every read. System browsing
excludes private and virtual locations including `/home`, `/root`, `/run`,
`/tmp`, `/sys`, `/proc`, `/dev` and private subdirectories of `/var`.
The separate `home` location exposes ordinary directories and file
metadata within the service account's home directory. Hidden paths and
`nodexora/protected` and `nodexora/data` are excluded from navigation.
File mutations and downloads use the private workspace, with Home exceptions
for versioned replacement of eligible PDFs and permission changes on owned
entries. Nginx metadata is a
projection of the approved file on disk. It excludes raw source, certificate
paths and keys, included contents, upstreams and logs.

### NX14 file operations

The same protected profile exposes `POST /api/v1/files/operations` for
create folder, create text file, save, rename, copy, move, recycle and
restore. Mutations require the exact configured origin and operator session.
Source mutations require the version seen by the client. Copy and restore
never overwrite an existing destination. Save writes a backup of the prior
bytes before replacing the file. Recycled entries and editor backups live
in the private workspace recovery area, beyond normal listing and downloads.

- `GET /api/v1/files/trash` lists recoverable entries. Restore takes the entry
  ID and, optionally, a new workspace-relative destination.
- `POST /api/v1/files/upload?id=&path=` accepts a raw octet stream and stages it
  before publication. `GET /api/v1/files/download?path=` serves a safe attachment.
- `POST /api/v1/files/save-pdf?id=&path=&version=&location=` accepts
  `application/pdf` and replaces one existing PDF in `workspace` or `home`.
  It requires the exact operator origin and the observed file version. A Home
  PDF must satisfy the read policy, be owned, readable and writable by the service
  account, and lie outside the `nodexora` tree. It preserves permission bits
  and group, backs up the original in the private Workspace recovery area,
  and publishes the staged file on the same filesystem. The body is limited
  by the configured transfer cap and 16 MiB. The result uses the existing
  audited operation contract, including conflict and unknown outcomes.
- `POST /api/v1/files/permissions` accepts `id`, `location`, `path`, `version`
  and integer `mode` from 0 to 511. The Owner or a member with
  `files` and `file-permissions` can set the nine Unix permission bits on
  one owned file or directory in Workspace or Home. No recursive changes,
  ownership changes or arbitrary root actions are exposed. The operation
  rechecks the pinned entry and verifies the applied mode.
- `GET/POST /api/v1/files/settings` reads or changes server-side transfer and
  recovery limits in MiB. Defaults are 1 and 8 MiB. Allowed ranges are
  1–64 and 8–512 MiB respectively. Existing recovery data is preserved.
- `GET /api/v1/files/operations` returns the latest 100 operation records for
  the operator. `GET /api/v1/files/operations/{id}` checks an individual
  outcome. After manual verification, `POST /api/v1/files/operations/{id}/acknowledge`
  clears the hold for that unknown result. The record remains unknown.
  Reusing an operation ID returns the existing result.
