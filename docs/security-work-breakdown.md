# Security Work Breakdown (Execution Backlog)

Status: Draft
Branch: `codex/security-fixes`

## Milestone 1: API Auth and Scopes

1. Add strict auth mode and fail-closed defaults in `workers/api/src/index.js`.
2. Add route capability mapping (`read`, `write`, `admin`).
3. Require scoped credentials for `/logs` and mutations.
4. Update API root docs to reflect auth scopes.

## Milestone 2: Validation and CORS

1. Build shared validators for emails, notes length, and payload size.
2. Enforce validation on POST/PATCH and route params.
3. Implement origin allowlist CORS helper.
4. Update `wrangler.example.jsonc` docs for allowed origins config.

## Milestone 3: Abuse Controls

1. Document Cloudflare rate-limit rules for `/aliases` and `/logs`.
2. Add fallback throttling logic if policy not configured.
3. Add auth-failure backoff policy.

## Milestone 4: Logging and Privacy

1. Redact/truncate sensitive fields in `/logs` responses.
2. Add optional filters (e.g., `result`, `route`, bounded by strict limits).
3. Add tests validating retention assumptions.

## Milestone 5: CLI Hardening

1. Replace `shell: true` command execution with safer process APIs.
2. Validate worker directory existence before deploy calls.
3. Add regression tests for command runner behavior.

## Milestone 6: Tests and CI

1. Replace placeholder tests in API worker with security behavior tests.
2. Replace placeholder tests in email worker with domain/loop/security tests.
3. Add CI jobs for:
   - worker tests,
   - dependency audit,
   - secret scanning,
   - formatting/lint checks (if adopted).

## Milestone 7: Operations

1. Write incident runbook and key rotation procedure.
2. Define response playbook for abuse spikes.
3. Record ownership and escalation contacts.

## Suggested PR Sequence

1. PR 1: Auth strict mode + scoped tokens.
2. PR 2: Validation + CORS hardening.
3. PR 3: Logging privacy controls.
4. PR 4: CLI hardening.
5. PR 5: Tests replacement and CI gates.
6. PR 6: Runbook/docs completion.

## Success Metrics

1. Unauthorized request success rate is zero in production.
2. Logs endpoint access is auditable and least-privilege.
3. API mutation endpoints pass abuse and validation tests.
4. CI blocks insecure changes before merge.
