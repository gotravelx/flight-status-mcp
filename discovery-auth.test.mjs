import assert from 'node:assert/strict';
import test from 'node:test';
import { isAnonymousDiscoveryRequest } from './discovery-auth.mjs';

function request(method, headers = {}, overrides = {}) {
  return {
    method: 'POST',
    body: { jsonrpc: '2.0', id: 1, method },
    header: (name) => headers[name],
    ...overrides,
  };
}

test('anonymous MCP initialization and metadata requests are public', () => {
  for (const method of [
    'initialize', 'notifications/initialized', 'ping', 'tools/list',
    'resources/list', 'resources/templates/list', 'prompts/list',
  ]) assert.equal(isAnonymousDiscoveryRequest(request(method)), true, method);
});

test('tool invocation and other methods still require authentication', () => {
  for (const method of ['tools/call', 'resources/read', 'prompts/get', 'unknown']) {
    assert.equal(isAnonymousDiscoveryRequest(request(method)), false, method);
  }
});

test('supplied credentials never fall back to anonymous access', () => {
  assert.equal(isAnonymousDiscoveryRequest(request('tools/list', { authorization: 'Bearer invalid' })), false);
  assert.equal(isAnonymousDiscoveryRequest(request('tools/list', { 'x-gtx-api-key': 'invalid' })), false);
});

test('malformed, batched, and non-POST requests remain protected', () => {
  assert.equal(isAnonymousDiscoveryRequest(request('tools/list', {}, { method: 'GET' })), false);
  assert.equal(isAnonymousDiscoveryRequest(request('tools/list', {}, { body: [{ method: 'tools/list' }] })), false);
  assert.equal(isAnonymousDiscoveryRequest(request('tools/list', {}, { body: { method: 'tools/list' } })), false);
});
