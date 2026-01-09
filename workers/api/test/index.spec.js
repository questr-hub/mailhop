import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import worker from '../src';

describe('API auth', () => {
	it('rejects requests when MAILHOP_API_KEY is missing and no allow flag is set', async () => {
		const request = new Request('http://example.com');
		// Create an empty context to pass to `worker.fetch()`.
		const ctx = createExecutionContext();
		const response = await worker.fetch(
			request,
			{
				MAILHOP_API_KEY: undefined,
				ALLOW_UNAUTHENTICATED: undefined,
				MAILHOP_ALLOW_NO_AUTH: undefined,
			},
			ctx
		);
		// Wait for all `Promise`s passed to `ctx.waitUntil()` to settle before running test assertions
		await waitOnExecutionContext(ctx);
		expect(response.status).toBe(500);
		await expect(response.text()).resolves.toContain(
			'MAILHOP_API_KEY is not configured'
		);
	});
});
