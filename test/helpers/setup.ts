// Runs before every test file. With a proxy set, the Google client goes through it and
// past the msw mocks, to the real Google.
for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) {
  delete process.env[name];
}
