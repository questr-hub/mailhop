# Security Incident Runbook

Status: Draft
Owner: Platform

## 1. Immediate Response

1. Confirm scope: API abuse, email forwarding anomalies, or data exposure.
2. Set the system to safe mode:
   - Rotate or revoke `MAILHOP_API_KEY_ADMIN` and `MAILHOP_API_KEY_READONLY`.
   - If needed, temporarily set `MAILHOP_AUTH_DISABLED=0` and remove legacy keys.
3. Apply Cloudflare rate-limit rules (if not already active).
4. Reduce blast radius:
   - Restrict `/logs` access to admin token only.
   - Tighten CORS to a single trusted origin or disable.

## 2. Triage Checklist

1. Review API logs for abnormal spikes:
   - Auth failures (401/429),
   - High-frequency `/aliases` or `/logs` requests.
2. Review email routing logs for errors:
   - Loop rejections,
   - Excessive rejects,
   - Destination errors.
3. Validate D1 health and latency.

## 3. Key Rotation Procedure

1. Generate new secrets:
   - `MAILHOP_API_KEY_ADMIN` (rotate immediately)
   - `MAILHOP_API_KEY_READONLY`
2. Update Worker secrets:
   - `wrangler secret put MAILHOP_API_KEY_ADMIN --config wrangler.local.jsonc`
   - `wrangler secret put MAILHOP_API_KEY_READONLY --config wrangler.local.jsonc`
3. Update CLI clients with new tokens.
4. Remove any legacy `MAILHOP_API_KEY` if present.

## 4. Recovery and Monitoring

1. Monitor error rates and reject volume for 60 minutes post-rotation.
2. Confirm successful CRUD operations with the admin token.
3. Confirm logs access with readonly token.
4. Document timeline and root cause.

## 5. Post-Incident Actions

1. Add a regression test for the observed failure mode.
2. Update rate-limit thresholds if needed.
3. Review CORS and auth settings for least privilege.
4. Conduct a brief retrospective and record follow-up tasks.
