// Keep public MCP access limited to protocol metadata. In particular, never
// allow tools/call or a request with supplied (possibly invalid) credentials
// to bypass normal authentication.
const publicDiscoveryMethods = new Set([
  'initialize', 'notifications/initialized', 'ping', 'tools/list',
  'resources/list', 'resources/templates/list', 'prompts/list',
]);

export function isAnonymousDiscoveryRequest(req) {
  const rpc = req.body;
  return req.method === 'POST'
    && !req.header('authorization')
    && !req.header('x-gtx-api-key')
    && rpc && typeof rpc === 'object' && !Array.isArray(rpc)
    && rpc.jsonrpc === '2.0'
    && publicDiscoveryMethods.has(rpc.method);
}
