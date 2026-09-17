/**
 * Mailhop API Worker (Cloudflare Workers + D1/SQLite)
 * ---------------------------------------------------
 * Purpose: CRUD for email aliases used by the email-routing worker,
 *          plus a read-only endpoint for email_logs.
 *
 * Security notes:
 * - Auth is required unless MAILHOP_AUTH_DISABLED=1
 * - Separate admin and read-only tokens are supported
 * - CORS is allowlist-based (MAILHOP_CORS_ORIGINS)
 */

/// ─────────────────────────────────────────────────────────────────────────────
/// Config + Auth
/// ─────────────────────────────────────────────────────────────────────────────

const DEFAULTS = {
  maxBodyBytes: 16 * 1024,
  maxNotesChars: 500,
  maxEmailChars: 254,
  maxLogsLimit: 200,
  rateLimitMax: 120,
  rateLimitWindowMs: 60 * 1000,
  authFailLimit: 20,
  authFailWindowMs: 5 * 60 * 1000,
};

function toBool(value, defaultValue = false) {
  if (value === undefined || value === null) return defaultValue;
  return ["1", "true", "yes", "y"].includes(String(value).toLowerCase());
}

function toInt(value, defaultValue) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : defaultValue;
}

function getConfig(env) {
  const authDisabled = toBool(env.MAILHOP_AUTH_DISABLED, false);
  const adminKey = env.MAILHOP_API_KEY_ADMIN || env.MAILHOP_API_KEY || "";
  const readKey = env.MAILHOP_API_KEY_READONLY || env.MAILHOP_API_KEY || "";

  const corsOrigins = String(env.MAILHOP_CORS_ORIGINS || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

  return {
    authDisabled,
    adminKey,
    readKey,
    corsOrigins,
    maxBodyBytes: toInt(env.MAILHOP_MAX_BODY_BYTES, DEFAULTS.maxBodyBytes),
    maxNotesChars: toInt(env.MAILHOP_MAX_NOTES_CHARS, DEFAULTS.maxNotesChars),
    maxEmailChars: toInt(env.MAILHOP_MAX_EMAIL_CHARS, DEFAULTS.maxEmailChars),
    maxLogsLimit: toInt(env.MAILHOP_MAX_LOGS_LIMIT, DEFAULTS.maxLogsLimit),
    logsRedact: toBool(env.MAILHOP_LOGS_REDACT, true),
    logsIncludeRaw: toBool(env.MAILHOP_LOGS_INCLUDE_RAW, false),
    rateLimitMax: toInt(env.MAILHOP_RATE_LIMIT_MAX, DEFAULTS.rateLimitMax),
    rateLimitWindowMs: toInt(
      env.MAILHOP_RATE_LIMIT_WINDOW_MS,
      DEFAULTS.rateLimitWindowMs
    ),
    authFailLimit: toInt(env.MAILHOP_AUTH_FAIL_LIMIT, DEFAULTS.authFailLimit),
    authFailWindowMs: toInt(
      env.MAILHOP_AUTH_FAIL_WINDOW_MS,
      DEFAULTS.authFailWindowMs
    ),
  };
}

function configErrors(env, cfg) {
  const errors = [];
  if (!env.DB) errors.push("Missing D1 binding env.DB");
  if (!cfg.authDisabled && !cfg.adminKey && !cfg.readKey) {
    errors.push("Auth required but no API keys configured");
  }
  return errors;
}

function getAuthToken(request) {
  const header = request.headers.get("authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : "";
}

function authorize(request, cfg, requiredScope) {
  if (cfg.authDisabled) return { ok: true, scope: "admin" };

  const token = getAuthToken(request);
  if (!token) return { ok: false, scope: "none" };

  if (cfg.adminKey && token === cfg.adminKey) {
    return { ok: true, scope: "admin" };
  }
  if (cfg.readKey && token === cfg.readKey) {
    if (requiredScope === "write") return { ok: false, scope: "read" };
    return { ok: true, scope: "read" };
  }

  return { ok: false, scope: "none" };
}

/// ─────────────────────────────────────────────────────────────────────────────
/// Helpers
/// ─────────────────────────────────────────────────────────────────────────────

function corsHeaders(request, cfg) {
  const origin = request.headers.get("origin");
  if (!origin) return {};
  if (!cfg.corsOrigins.includes(origin)) return {};

  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "access-control-allow-headers": "content-type,authorization",
    "access-control-allow-credentials": "false",
    vary: "Origin",
  };
}

function json(request, cfg, data, { status = 200, headers = {} } = {}) {
  const cors = corsHeaders(request, cfg);
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...cors,
      ...headers,
    },
  });
}

function text(request, cfg, body, { status = 200, headers = {} } = {}) {
  const cors = corsHeaders(request, cfg);
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      ...cors,
      ...headers,
    },
  });
}

function toEmail(s, cfg) {
  return (s || "").trim().toLowerCase().slice(0, cfg.maxEmailChars);
}

function isValidEmail(s, cfg) {
  if (!s) return false;
  if (s.length > cfg.maxEmailChars) return false;
  if (s.includes(" ")) return false;
  const at = s.indexOf("@");
  if (at <= 0 || at === s.length - 1) return false;
  return true;
}

function nowSecs() {
  return Math.floor(Date.now() / 1000);
}

async function readJSON(request, maxBytes) {
  const lengthHeader = request.headers.get("content-length");
  if (lengthHeader) {
    const length = Number.parseInt(lengthHeader, 10);
    if (Number.isFinite(length) && length > maxBytes) {
      const err = new Error("Payload too large");
      err.status = 413;
      throw err;
    }
  }

  const textBody = await request.text();
  if (textBody.length > maxBytes) {
    const err = new Error("Payload too large");
    err.status = 413;
    throw err;
  }

  try {
    return JSON.parse(textBody || "{}");
  } catch {
    const err = new Error("Invalid JSON body");
    err.status = 400;
    throw err;
  }
}

function maskEmail(value) {
  if (!value) return value;
  const trimmed = String(value);
  const at = trimmed.indexOf("@");
  if (at <= 0) return "***";
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  const prefix = local.slice(0, 1);
  return `${prefix}***@${domain}`;
}

function redactLogRow(row, cfg) {
  if (!cfg.logsRedact || cfg.logsIncludeRaw) return row;
  return {
    ...row,
    from_addr: maskEmail(row.from_addr),
    to_addr: maskEmail(row.to_addr),
    dest_addr: maskEmail(row.dest_addr),
    base_addr: maskEmail(row.base_addr),
    error: row.error ? String(row.error).slice(0, 200) : null,
  };
}

/// ─────────────────────────────────────────────────────────────────────────────
/// Rate limiting (best-effort, per-instance)
/// ─────────────────────────────────────────────────────────────────────────────

const rateState = new Map();

function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const entry = rateState.get(key);
  if (!entry || entry.resetAt <= now) {
    rateState.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: limit - 1, resetAt: now + windowMs };
  }
  if (entry.count >= limit) {
    return { allowed: false, remaining: 0, resetAt: entry.resetAt };
  }
  entry.count += 1;
  return {
    allowed: true,
    remaining: limit - entry.count,
    resetAt: entry.resetAt,
  };
}

function getClientIp(request) {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for") ||
    "unknown"
  );
}

/// ─────────────────────────────────────────────────────────────────────────────
/// Route handlers: aliases
/// ─────────────────────────────────────────────────────────────────────────────

async function listAliases(env, request, cfg) {
  const result = await env.DB.prepare(
    "SELECT id, address, forward_to, notes, created_at, allow_plus FROM aliases ORDER BY address"
  ).all();

  return json(request, cfg, result.results ?? []);
}

async function listByDestination(env, request, url, cfg) {
  const email = toEmail(url.searchParams.get("email"), cfg);
  if (!email) {
    return json(request, cfg, { error: "email parameter required" }, { status: 400 });
  }
  if (!isValidEmail(email, cfg)) {
    return json(request, cfg, { error: "Invalid email address" }, { status: 400 });
  }

  const result = await env.DB.prepare(
    "SELECT id, address, forward_to, notes, created_at, allow_plus FROM aliases WHERE forward_to = ? ORDER BY address"
  )
    .bind(email)
    .all();

  return json(request, cfg, result.results ?? []);
}

async function getAlias(env, request, url, cfg) {
  const raw = url.pathname.split("/").pop() || "";
  const addressParam = toEmail(decodeURIComponent(raw), cfg);
  if (!addressParam) {
    return json(request, cfg, { error: "Email address required" }, { status: 400 });
  }
  if (!isValidEmail(addressParam, cfg)) {
    return json(request, cfg, { error: "Invalid email address" }, { status: 400 });
  }

  const row = await env.DB.prepare(
    "SELECT id, address, forward_to, notes, created_at, allow_plus FROM aliases WHERE address = ? LIMIT 1"
  )
    .bind(addressParam)
    .first();

  if (!row) {
    return json(request, cfg, { error: "Alias not found" }, { status: 404 });
  }

  return json(request, cfg, row);
}

async function createAlias(env, request, cfg) {
  const data = await readJSON(request, cfg.maxBodyBytes);

  const address = toEmail(data.address, cfg);
  const forward_to = toEmail(data.forward_to, cfg);
  const notes = typeof data.notes === "string" ? data.notes : null;

  if (!address || !forward_to) {
    return json(
      request,
      cfg,
      { error: "address and forward_to are required" },
      { status: 400 }
    );
  }

  if (!isValidEmail(address, cfg) || !isValidEmail(forward_to, cfg)) {
    return json(request, cfg, { error: "Invalid email address" }, { status: 400 });
  }

  if (notes && notes.length > cfg.maxNotesChars) {
    return json(
      request,
      cfg,
      { error: `notes too long (max ${cfg.maxNotesChars})` },
      { status: 400 }
    );
  }

  let allow_plus = 1;
  if (typeof data.allow_plus !== "undefined") {
    if (typeof data.allow_plus === "boolean") {
      allow_plus = data.allow_plus ? 1 : 0;
    } else if (data.allow_plus === 0 || data.allow_plus === 1) {
      allow_plus = data.allow_plus;
    } else {
      return json(
        request,
        cfg,
        { error: "allow_plus must be boolean or 0/1" },
        { status: 400 }
      );
    }
  }

  try {
    await env.DB.prepare(
      "INSERT INTO aliases (address, forward_to, notes, created_at, allow_plus) VALUES (?, ?, ?, ?, ?)"
    )
      .bind(address, forward_to, notes, nowSecs(), allow_plus)
      .run();

    return json(request, cfg, {
      success: true,
      alias: { address, forward_to, notes, allow_plus },
    });
  } catch {
    return json(request, cfg, { error: "Alias already exists" }, { status: 409 });
  }
}

async function updateAlias(env, request, url, cfg) {
  const raw = url.pathname.split("/").pop() || "";
  const addressParam = toEmail(decodeURIComponent(raw), cfg);
  if (!addressParam) {
    return json(request, cfg, { error: "Email address required" }, { status: 400 });
  }
  if (!isValidEmail(addressParam, cfg)) {
    return json(request, cfg, { error: "Invalid email address" }, { status: 400 });
  }

  const data = await readJSON(request, cfg.maxBodyBytes);

  const updates = [];
  const binds = [];

  if (typeof data.forward_to !== "undefined") {
    const v = toEmail(data.forward_to, cfg);
    if (!isValidEmail(v, cfg)) {
      return json(
        request,
        cfg,
        { error: "forward_to must be a valid email" },
        { status: 400 }
      );
    }
    updates.push("forward_to = ?");
    binds.push(v);
  }

  if (typeof data.notes !== "undefined") {
    const v = data.notes === null ? null : String(data.notes);
    if (v && v.length > cfg.maxNotesChars) {
      return json(
        request,
        cfg,
        { error: `notes too long (max ${cfg.maxNotesChars})` },
        { status: 400 }
      );
    }
    updates.push("notes = ?");
    binds.push(v);
  }

  if (typeof data.allow_plus !== "undefined") {
    if (typeof data.allow_plus === "boolean") {
      updates.push("allow_plus = ?");
      binds.push(data.allow_plus ? 1 : 0);
    } else if (data.allow_plus === 0 || data.allow_plus === 1) {
      updates.push("allow_plus = ?");
      binds.push(data.allow_plus);
    } else {
      return json(
        request,
        cfg,
        { error: "allow_plus must be boolean or 0/1" },
        { status: 400 }
      );
    }
  }

  if (updates.length === 0) {
    return json(
      request,
      cfg,
      { error: "No updatable fields provided (forward_to, notes, allow_plus)" },
      { status: 400 }
    );
  }

  binds.push(addressParam);

  const sql = `UPDATE aliases SET ${updates.join(", ")} WHERE address = ?`;
  const res = await env.DB.prepare(sql).bind(...binds).run();

  if (res.meta.changes === 0) {
    return json(request, cfg, { error: "Alias not found" }, { status: 404 });
  }

  const row = await env.DB.prepare(
    "SELECT id, address, forward_to, notes, created_at, allow_plus FROM aliases WHERE address = ? LIMIT 1"
  )
    .bind(addressParam)
    .first();

  return json(request, cfg, { success: true, alias: row });
}

async function deleteAlias(env, request, url, cfg) {
  const raw = url.pathname.split("/").pop() || "";
  const addressParam = toEmail(decodeURIComponent(raw), cfg);
  if (!addressParam) {
    return json(request, cfg, { error: "Email address required" }, { status: 400 });
  }
  if (!isValidEmail(addressParam, cfg)) {
    return json(request, cfg, { error: "Invalid email address" }, { status: 400 });
  }

  const result = await env.DB.prepare("DELETE FROM aliases WHERE address = ?")
    .bind(addressParam)
    .run();

  if (result.meta.changes === 0) {
    return json(request, cfg, { error: "Alias not found" }, { status: 404 });
  }

  return json(request, cfg, { success: true, deleted: addressParam });
}

/// ─────────────────────────────────────────────────────────────────────────────
/// Route handler: logs
/// ─────────────────────────────────────────────────────────────────────────────

async function listEmailLogs(env, request, url, cfg) {
  const rawLimit = url.searchParams.get("limit");
  let limit = Number.parseInt(rawLimit || "50", 10);

  if (!Number.isFinite(limit) || limit <= 0) limit = 50;
  if (limit > cfg.maxLogsLimit) limit = cfg.maxLogsLimit;

  const allowedResults = new Set(["forwarded", "rejected", "error"]);
  const allowedRoutes = new Set([
    "exact",
    "base+tag",
    "none",
    "invalid-domain",
    "exception",
  ]);

  const filters = [];
  const binds = [];

  const resultFilter = url.searchParams.get("result");
  if (resultFilter && allowedResults.has(resultFilter)) {
    filters.push("result = ?");
    binds.push(resultFilter);
  }

  const routeFilter = url.searchParams.get("route");
  if (routeFilter && allowedRoutes.has(routeFilter)) {
    filters.push("route = ?");
    binds.push(routeFilter);
  }

  let sql =
    "SELECT id, ts, message_id, from_addr, to_addr, route, base_addr, dest_addr, result, size_bytes, error FROM email_logs";
  if (filters.length > 0) {
    sql += ` WHERE ${filters.join(" AND ")}`;
  }
  sql += " ORDER BY ts DESC, id DESC LIMIT ?";
  binds.push(limit);

  const result = await env.DB.prepare(sql).bind(...binds).all();
  const rows = (result.results ?? []).map((row) => redactLogRow(row, cfg));

  return json(request, cfg, rows);
}

/// ─────────────────────────────────────────────────────────────────────────────
/// Router
/// ─────────────────────────────────────────────────────────────────────────────

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cfg = getConfig(env);

    // CORS preflight handled before any auth logic.
    if (request.method === "OPTIONS") {
      return json(request, cfg, { ok: true });
    }

    const errors = configErrors(env, cfg);
    if (errors.length > 0) {
      return json(request, cfg, { error: errors.join("; ") }, { status: 503 });
    }

    const ip = getClientIp(request);
    const rl = rateLimit(
      `${ip}:${url.pathname}`,
      cfg.rateLimitMax,
      cfg.rateLimitWindowMs
    );
    if (!rl.allowed) {
      const retryAfter = Math.ceil((rl.resetAt - Date.now()) / 1000);
      return json(
        request,
        cfg,
        { error: "Rate limit exceeded" },
        {
          status: 429,
          headers: { "retry-after": String(retryAfter) },
        }
      );
    }

    const isWrite = ["POST", "PATCH", "DELETE"].includes(request.method);
    const auth = authorize(request, cfg, isWrite ? "write" : "read");

    if (!auth.ok) {
      const fail = rateLimit(
        `${ip}:auth`,
        cfg.authFailLimit,
        cfg.authFailWindowMs
      );
      if (!fail.allowed) {
        const retryAfter = Math.ceil((fail.resetAt - Date.now()) / 1000);
        return json(
          request,
          cfg,
          { error: "Too many failed auth attempts" },
          {
            status: 429,
            headers: { "retry-after": String(retryAfter) },
          }
        );
      }

      return text(request, cfg, "Unauthorized", { status: 401 });
    }

    try {
      if (request.method === "GET" && url.pathname === "/aliases") {
        return await listAliases(env, request, cfg);
      }

      if (request.method === "GET" && url.pathname === "/aliases/by-destination") {
        return await listByDestination(env, request, url, cfg);
      }

      if (
        request.method === "GET" &&
        url.pathname.startsWith("/aliases/") &&
        url.pathname !== "/aliases/by-destination"
      ) {
        return await getAlias(env, request, url, cfg);
      }

      if (request.method === "POST" && url.pathname === "/aliases") {
        return await createAlias(env, request, cfg);
      }

      if (request.method === "PATCH" && url.pathname.startsWith("/aliases/")) {
        return await updateAlias(env, request, url, cfg);
      }

      if (request.method === "DELETE" && url.pathname.startsWith("/aliases/")) {
        return await deleteAlias(env, request, url, cfg);
      }

      if (request.method === "GET" && url.pathname === "/logs") {
        return await listEmailLogs(env, request, url, cfg);
      }

      if (url.pathname === "/") {
        return json(request, cfg, {
          name: "mailhop API",
          description: "Manage Mailhop email aliases and inspect email routing logs.",
          auth: {
            type: "Bearer token",
            admin_env_var: "MAILHOP_API_KEY_ADMIN",
            read_env_var: "MAILHOP_API_KEY_READONLY",
            legacy_env_var: "MAILHOP_API_KEY",
            header_example: "Authorization: Bearer <MAILHOP_API_KEY_ADMIN>",
          },
          endpoints: {
            "GET /aliases": "List all aliases",
            "GET /aliases/:address": "Fetch a single alias by its full address",
            "GET /aliases/by-destination?email=…":
              "Find aliases pointing at a specific forward_to address",
            "POST /aliases": "Create alias {address, forward_to, notes?, allow_plus?}",
            "PATCH /aliases/:address": "Update fields (forward_to, notes, allow_plus)",
            "DELETE /aliases/:address": "Delete alias by address",
            "GET /logs?limit=50": "Fetch the most recent email_logs entries",
          },
          cors: {
            allowlist: cfg.corsOrigins,
            env_var: "MAILHOP_CORS_ORIGINS",
          },
        });
      }

      return text(request, cfg, "Not found", { status: 404 });
    } catch (e) {
      const status = e && e.status ? e.status : 500;
      const message = e && e.message ? e.message : "Internal error while processing request";
      return json(request, cfg, { error: message }, { status });
    }
  },
};
