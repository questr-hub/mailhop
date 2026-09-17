import { describe, it, beforeEach, expect } from 'vitest';
import worker from '../src/index.js';
import { createFakeD1 } from '../../test/fake-d1.js';

let env;

function makeEnv() {
  return {
    DB: createFakeD1(),
    MAILHOP_AUTH_DISABLED: '0',
    MAILHOP_API_KEY_ADMIN: 'admin-token',
    MAILHOP_API_KEY_READONLY: 'read-token',
    MAILHOP_CORS_ORIGINS: '',
    MAILHOP_RATE_LIMIT_MAX: '1000',
    MAILHOP_RATE_LIMIT_WINDOW_MS: '60000',
    MAILHOP_AUTH_FAIL_LIMIT: '1000',
    MAILHOP_AUTH_FAIL_WINDOW_MS: '60000',
  };
}

function makeRequest(path, options = {}) {
  const url = `http://example.com${path}`;
  return new Request(url, options);
}

async function call(request) {
  return worker.fetch(request, env);
}

beforeEach(() => {
  env = makeEnv();
});

describe('Mailhop API security', () => {
  it('requires auth for read endpoints', async () => {
    const res = await call(makeRequest('/aliases'));
    expect(res.status).toBe(401);
  });

  it('allows read-only token for read', async () => {
    const res = await call(
      makeRequest('/aliases', {
        headers: { Authorization: 'Bearer read-token' },
      })
    );
    expect(res.status).toBe(200);
  });

  it('blocks write with read-only token', async () => {
    const res = await call(
      makeRequest('/aliases', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer read-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          address: 'alias@example.com',
          forward_to: 'dest@example.net',
        }),
      })
    );
    expect(res.status).toBe(401);
  });

  it('allows write with admin token', async () => {
    const res = await call(
      makeRequest('/aliases', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer admin-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          address: 'alias@example.com',
          forward_to: 'dest@example.net',
        }),
      })
    );
    expect(res.status).toBe(200);
  });

  it('validates email addresses', async () => {
    const res = await call(
      makeRequest('/aliases', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer admin-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          address: 'invalid',
          forward_to: 'dest@example.net',
        }),
      })
    );
    expect(res.status).toBe(400);
  });

  it('respects CORS allowlist', async () => {
    env.MAILHOP_CORS_ORIGINS = 'https://app.example.com';
    const res = await call(
      makeRequest('/aliases', {
        headers: {
          Authorization: 'Bearer read-token',
          Origin: 'https://app.example.com',
        },
      })
    );
    expect(res.headers.get('access-control-allow-origin')).toBe(
      'https://app.example.com'
    );
  });

  it('redacts logs by default', async () => {
    await env.DB.prepare(
      'INSERT INTO email_logs (ts, from_addr, to_addr, route, dest_addr, result) VALUES (?, ?, ?, ?, ?, ?)'
    )
      .bind(
        Math.floor(Date.now() / 1000),
        'sender@example.com',
        'alias@example.com',
        'exact',
        'dest@example.net',
        'forwarded'
      )
      .run();

    const res = await call(
      makeRequest('/logs', {
        headers: { Authorization: 'Bearer read-token' },
      })
    );
    const body = await res.json();
    expect(body[0].from_addr).toBe('s***@example.com');
    expect(body[0].to_addr).toBe('a***@example.com');
  });

  it('applies rate limiting', async () => {
    env.MAILHOP_RATE_LIMIT_MAX = '2';
    env.MAILHOP_RATE_LIMIT_WINDOW_MS = '60000';

    const make = () =>
      call(
        makeRequest('/aliases', {
          headers: {
            Authorization: 'Bearer read-token',
            'cf-connecting-ip': '203.0.113.10',
          },
        })
      );

    const r1 = await make();
    const r2 = await make();
    const r3 = await make();

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
  });
});
