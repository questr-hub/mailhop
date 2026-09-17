# Mailhop Security Hardening Spec

Status: Draft
Owner: Platform
Scope: `/workers/api`, `/workers/email`, `/cli`, CI/CD

## 1. Goals

1. Eliminate unauthenticated production access to Mailhop control-plane APIs.
2. Reduce abuse risk (enumeration, brute force, noisy scans, high-volume requests).
3. Minimize sensitive data exposure in API responses and logs.
4. Add automated guardrails (tests + CI checks) so regressions are blocked.
5. Improve operational response (rotation, incident handling, observability).

## 2. Current State (Observed)

1. API auth is optional when `MAILHOP_API_KEY` is unset (`workers/api/src/index.js`).
2. API CORS is permissive (`Access-Control-Allow-Origin: *`).
3. No explicit rate limiting in API worker.
4. Input validation is minimal (mostly `@` checks and field presence).
5. `/logs` endpoint uses same token as write endpoints and has no role separation.
6. CLI deploy helper uses shell string execution with `shell: true` (`cli/bin/mailhop.js`).
7. Test files still contain boilerplate “Hello World” tests and do not validate security behavior.

## 3. Threat Model (Top Risks)

1. Unauthorized alias creation/deletion due to weak auth configuration.
2. Alias/destination enumeration from over-broad API access and no throttling.
3. Exposure of message metadata through logs endpoint.
4. Abuse-driven service degradation (request floods, repeated invalid operations).
5. Operational delays during incident response (no documented rotation/runbook).

## 4. Implementation Plan

## Phase 1: Production Auth and Access Control (High Priority)

1. Add an explicit production-mode requirement for API key auth.
2. Add startup-time/config validation for required bindings and secrets.
3. Introduce scoped tokens:
   - `MAILHOP_API_KEY_ADMIN` for CRUD routes.
   - `MAILHOP_API_KEY_READONLY` for listing and logs.
4. Restrict `/logs` to readonly or admin scope only.
5. Return consistent JSON error responses for auth failures.

### Deliverables

1. Updated auth middleware in `workers/api/src/index.js`.
2. Config docs in `README.md`.
3. Worker config examples updated for required vars.

### Acceptance

1. Any mutation route without valid admin token returns `401/403`.
2. In production mode, missing key(s) causes fail-closed behavior.

## Phase 2: CORS + Input Validation + Request Limits (High Priority)

1. Replace wildcard CORS with allowlist-based origin policy (or disable CORS for CLI-only mode).
2. Validate request body size and field constraints:
   - `address`, `forward_to` max length.
   - `notes` max length and normalization.
   - path params must decode safely.
3. Centralize email validation helper and use consistently.
4. Add API-level per-route limits (bounds on `limit`, safe defaults already present; tighten where needed).

### Deliverables

1. Validation utility functions and route integration.
2. Updated error schema and status code consistency.

### Acceptance

1. Invalid payloads are rejected with `400` and clear error messages.
2. Browser access is restricted to configured origins.

## Phase 3: Rate Limiting and Abuse Controls (High Priority)

1. Add Cloudflare-level rate limiting rules for API endpoints.
2. Add application fallback throttling logic if edge policy is unavailable.
3. Add simple anti-enumeration behavior for repeated auth failures (delays or caps).

### Deliverables

1. Rate-limit policy documented in `/docs`.
2. Worker logic changes only if required as fallback.

### Acceptance

1. Repeated requests above thresholds are throttled predictably.
2. Enumeration attempts are significantly slowed.

## Phase 4: Logging, Privacy, and Retention (Medium Priority)

1. Reduce sensitive data in logs responses by default (truncate/redact error details).
2. Keep full details in internal logs only if necessary.
3. Validate and document retention behavior (`email_logs_cap` trigger in `workers/api/schema.sql`).
4. Add optional log endpoint filters for operational debugging while preserving least privilege.

### Deliverables

1. Updated `/logs` response shape and policy docs.
2. Retention configuration guidance.

### Acceptance

1. Logs endpoint exposes only minimally required metadata.
2. Retention cap is test-covered and documented.

## Phase 5: CLI Hardening and Safe Execution (Medium Priority)

1. Replace shell-string deploy execution with argument-based spawn/execFile where feasible.
2. Validate `MAILHOP_ROOT` path assumptions before command execution.
3. Improve failure messaging to avoid leaking sensitive command context.

### Deliverables

1. Refactored command runner in `cli/bin/mailhop.js`.
2. Tests for deploy/preflight helpers where practical.

### Acceptance

1. No use of `shell: true` for routine command execution paths.
2. Unsafe/invalid roots are rejected early.

## Phase 6: Testing and CI Guardrails (High Priority)

1. Replace boilerplate tests with security-focused suites:
   - API auth enforcement.
   - Route-level authorization.
   - CORS behavior.
   - Validation failures.
   - Logs access controls.
   - Email worker loop prevention and domain checks.
2. Add CI security checks:
   - dependency audit.
   - secret scanning.
   - test + lint gates.

### Deliverables

1. Real test coverage in:
   - `workers/api/test/index.spec.js`
   - `workers/email/test/index.spec.js`
2. CI workflow updates.

### Acceptance

1. Security regressions fail CI.
2. Core abuse paths have test coverage.

## Phase 7: Ops Readiness and Incident Response (Medium Priority)

1. Add runbook for:
   - token/key rotation,
   - emergency lock-down,
   - log triage,
   - rollback steps.
2. Define monitoring and alert thresholds for:
   - auth failures,
   - reject/error spikes,
   - forward failures.
3. Perform one tabletop exercise and record follow-up actions.

### Deliverables

1. `/docs/security-incident-runbook.md`.
2. Alert definitions and ownership map.

### Acceptance

1. On-call can rotate keys and constrain access in under 30 minutes.

## 5. Rollout Strategy

1. Deploy auth and CORS changes first to staging.
2. Run CLI compatibility checks against scoped-token model.
3. Deploy production in two steps:
   - Step A: introduce new keys and dual-accept window.
   - Step B: remove legacy behavior and enforce strict mode.
4. Monitor rejects/errors and rollback on sustained elevated failures.

## 6. Definition of Done

1. Production API is fail-closed for auth.
2. CORS and logs access are least privilege.
3. Abuse controls and rate limits are active.
4. Security tests and CI gates are enforced.
5. Runbook and rotation procedures are documented and validated.
