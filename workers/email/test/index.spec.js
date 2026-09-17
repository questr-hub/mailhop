import { describe, it, beforeEach, expect } from 'vitest';
import worker from '../src/index.js';
import { createFakeD1 } from '../../test/fake-d1.js';

let env;

function makeEnv() {
  return {
    DB: createFakeD1(),
    DOMAIN: 'example.com',
  };
}

function makeMessage({ from, to }) {
  const headers = new Map();
  headers.set('Message-Id', '<test-id@example.com>');

  return {
    from,
    to,
    rawSize: 1024,
    headers: {
      get(name) {
        return headers.get(name) || null;
      },
    },
    forwardedTo: null,
    rejectedWith: null,
    async forward(dest) {
      this.forwardedTo = dest;
    },
    async setReject(message) {
      this.rejectedWith = message;
    },
  };
}

beforeEach(() => {
  env = makeEnv();
});

describe('Mailhop Email Worker', () => {
  it('rejects mail for wrong domain', async () => {
    const message = makeMessage({
      from: 'sender@example.net',
      to: 'alias@other.com',
    });

    await worker.email(message, env);
    expect(message.rejectedWith).toMatch(/Invalid recipient/);
  });

  it('forwards exact aliases', async () => {
    await env.DB.prepare(
      'INSERT INTO aliases (address, forward_to, created_at, allow_plus) VALUES (?, ?, ?, ?)'
    )
      .bind('alias@example.com', 'dest@example.net', Math.floor(Date.now() / 1000), 1)
      .run();

    const message = makeMessage({
      from: 'sender@example.net',
      to: 'alias@example.com',
    });

    await worker.email(message, env);
    expect(message.forwardedTo).toBe('dest@example.net');
  });

  it('routes plus-addressing when allowed', async () => {
    await env.DB.prepare(
      'INSERT INTO aliases (address, forward_to, created_at, allow_plus) VALUES (?, ?, ?, ?)'
    )
      .bind('alias@example.com', 'dest@example.net', Math.floor(Date.now() / 1000), 1)
      .run();

    const message = makeMessage({
      from: 'sender@example.net',
      to: 'alias+tag@example.com',
    });

    await worker.email(message, env);
    expect(message.forwardedTo).toBe('dest@example.net');
  });

  it('rejects plus-addressing when disabled', async () => {
    await env.DB.prepare(
      'INSERT INTO aliases (address, forward_to, created_at, allow_plus) VALUES (?, ?, ?, ?)'
    )
      .bind('alias@example.com', 'dest@example.net', Math.floor(Date.now() / 1000), 0)
      .run();

    const message = makeMessage({
      from: 'sender@example.net',
      to: 'alias+tag@example.com',
    });

    await worker.email(message, env);
    expect(message.rejectedWith).toMatch(/No such user/);
  });

  it('rejects routing loops', async () => {
    await env.DB.prepare(
      'INSERT INTO aliases (address, forward_to, created_at, allow_plus) VALUES (?, ?, ?, ?)'
    )
      .bind('alias@example.com', 'dest@example.com', Math.floor(Date.now() / 1000), 1)
      .run();

    const message = makeMessage({
      from: 'sender@example.net',
      to: 'alias@example.com',
    });

    await worker.email(message, env);
    expect(message.rejectedWith).toMatch(/Routing loop detected/);
  });
});
