import { describe, expect, it } from 'vitest';

describe('shared test setup', () => {
  // The Google client would send requests through a proxy and past the msw mocks.
  it('clears the proxy variables', () => {
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) {
      expect(process.env, name).not.toHaveProperty(name);
    }
  });
});
