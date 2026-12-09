import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { createMcpExpressApp } from '@modelcontextprotocol/express';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import * as z from 'zod/v4';
import { isAnonymousDiscoveryRequest } from './discovery-auth.mjs';

const required = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const publicUrl = new URL(required('MCP_PUBLIC_URL'));
const resource = publicUrl.origin;
const issuer = process.env.MCP_AUTH_ISSUER;
const jwksUrl = process.env.MCP_JWKS_URL;
if (Boolean(issuer) !== Boolean(jwksUrl)) throw new Error('MCP_AUTH_ISSUER and MCP_JWKS_URL must be set together');
const oauthEnabled = Boolean(issuer && jwksUrl);
const jwks = oauthEnabled ? createRemoteJWKSet(new URL(jwksUrl)) : null;
const backend = required('FLIGHT_INFO_BASE_URL').replace(/\/$/, '');
const internalSecret = required('MCP_INTERNAL_SECRET');
const accountClaim = process.env.MCP_ACCOUNT_CLAIM || 'gtx_account_id';
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
const allowedHosts = (process.env.MCP_ALLOWED_HOSTS || publicUrl.hostname).split(',').map(s => s.trim()).filter(Boolean);
const metadataUrl = `${resource}/.well-known/oauth-protected-resource`;

async function internal(path, body) {
  const response = await fetch(`${backend}/api/internal/mcp/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mcp-service-secret': internalSecret },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'UPSTREAM_UNAVAILABLE');
    error.code = data.error || 'UPSTREAM_UNAVAILABLE';
    throw error;
  }
  return data;
}

function challenge(res, code = 'invalid_token') {
  const description = code === 'insufficient_scope' ? 'The flight_status.read scope is required' : 'A valid access token is required';
  if (oauthEnabled) res.set('WWW-Authenticate', `Bearer resource_metadata="${metadataUrl}", scope="flight_status.read", error="${code}", error_description="${description}"`);
  return res.status(code === 'insufficient_scope' ? 403 : 401).json({ error: code });
}

async function authenticate(req, res, next) {
  try {
    let accountId;
    let expiresAt = Math.floor(Date.now() / 1000) + 60;
    const bearer = req.header('authorization');
    const apiKey = req.header('x-gtx-api-key');
    if (bearer && apiKey) return res.status(400).json({ error: 'AMBIGUOUS_CREDENTIALS' });
    if (bearer?.startsWith('Bearer ')) {
      if (!oauthEnabled) return challenge(res);
      const token = bearer.slice(7);
      const { payload } = await jwtVerify(token, jwks, { issuer, audience: resource });
      const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
      if (!scopes.includes('flight_status.read')) return challenge(res, 'insufficient_scope');
      accountId = payload[accountClaim];
      expiresAt = payload.exp;
      if (typeof accountId !== 'string' || !accountId) return challenge(res);
      await internal('profile', { accountId });
    } else if (apiKey) {
      const profile = await internal('resolve-key', { apiKey });
      accountId = profile.accountId;
    } else return challenge(res);

    // A client may supply a stable invocation ID. Otherwise keep the ID stable
    // for retries made by this adapter during the current HTTP request.
    const supplied = req.header('x-mcp-invocation-id');
    const invocationId = supplied && /^[A-Za-z0-9._-]{1,128}$/.test(supplied) ? supplied : randomUUID();
    req.auth = {
      token: 'validated', clientId: accountId, scopes: ['flight_status.read'],
      expiresAt, resource, invocationId,
    };
    next();
  } catch (error) {
    if (error.code === 'ACCOUNT_INACTIVE') return res.status(403).json({ error: 'ACCOUNT_INACTIVE' });
    if (error.code === 'AUTHENTICATION_REQUIRED' || error.code?.startsWith('ERR_JWT')
        || error.code?.startsWith('ERR_JWS')) return challenge(res);
    return res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE' });
  }
}

function authenticateOrDiscover(req, res, next) {
  if (isAnonymousDiscoveryRequest(req)) return next();
  return authenticate(req, res, next);
}

function toolError(error) {
  const code = typeof error.code === 'string' ? error.code : 'UPSTREAM_UNAVAILABLE';
  return { isError: true, content: [{ type: 'text', text: code }] };
}

const handler = createMcpHandler(() => {
  const server = new McpServer({ name: 'gotravelx-flights', version: '0.2.0' });

  server.registerTool('get_flight_status', {
    title: 'Get flight status',
    description: 'Look up a flight for a GoTravelX-supported carrier using its carrier-prefixed number and local departure date. Supports the carriers listed on flightstatus.online/mcp; Delta (DL) is not supported. A valid supported-carrier lookup spends one result set, even if the flight is not found. Unsupported carriers are rejected without a charge.',
    inputSchema: z.strictObject({
      flight: z.string().max(16).regex(/^(?:[A-Z][A-Z0-9]|[0-9][A-Z])\s*0*[1-9][0-9]{0,3}$/i).describe('Carrier-prefixed flight designator, for example UA123, LH7240, or 4Y35. A carrier prefix is required.'),
      date: z.iso.date().describe('Local scheduled departure date, YYYY-MM-DD.'),
    }),
    outputSchema: z.object({
      found: z.boolean(),
      flight: z.object({
        carrierCode: z.string().regex(/^[A-Z0-9]{2}$/), flightNumber: z.string(),
        flightDesignator: z.string(), departureDate: z.string(),
      }),
      resultSetsRemaining: z.object({ free: z.number().int(), paid: z.number().int() }),
    }).passthrough(),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, async ({ flight, date }, ctx) => {
    try {
      const accountId = ctx.http?.authInfo?.clientId;
      const invocationId = ctx.http?.authInfo?.invocationId;
      if (!accountId || !invocationId) throw Object.assign(new Error(), { code: 'AUTHENTICATION_REQUIRED' });
      const data = await internal('flight-status', { accountId, flight, date, invocationId });
      const summary = data.found
        ? `${data.flight.flightDesignator} on ${date}: ${data.status.description}.`
        : `No flight found for ${flight} on ${date}.`;
      return { structuredContent: data, content: [{ type: 'text', text: summary }] };
    } catch (error) { return toolError(error); }
  });

  server.registerTool('get_account_profile', {
    title: 'Get connected account',
    description: 'Identify the connected GoTravelX account. Does not spend a result set.',
    inputSchema: z.strictObject({}),
    outputSchema: z.strictObject({ id: z.string().min(1), name: z.string().optional() }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { 'openai/profile': true },
  }, async (_args, ctx) => {
    try {
      const accountId = ctx.http?.authInfo?.clientId;
      if (!accountId) throw Object.assign(new Error(), { code: 'AUTHENTICATION_REQUIRED' });
      const account = await internal('profile', { accountId });
      const profile = { id: account.accountId, ...(account.displayName ? { name: account.displayName } : {}) };
      return { structuredContent: profile, content: [{ type: 'text', text: JSON.stringify(profile) }] };
    } catch (error) { return toolError(error); }
  });

  server.registerTool('get_account_balance', {
    title: 'Get remaining result sets',
    description: 'Check the connected GoTravelX account’s remaining free and paid result sets. Does not spend a result set.',
    inputSchema: z.strictObject({}),
    outputSchema: z.strictObject({ free: z.number().int(), paid: z.number().int() }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async (_args, ctx) => {
    try {
      const accountId = ctx.http?.authInfo?.clientId;
      if (!accountId) throw Object.assign(new Error(), { code: 'AUTHENTICATION_REQUIRED' });
      const account = await internal('profile', { accountId });
      const data = account.resultSetsRemaining;
      return { structuredContent: data, content: [{ type: 'text', text: `Remaining result sets: ${data.free} free, ${data.paid} paid.` }] };
    } catch (error) { return toolError(error); }
  });
  return server;
}, { responseMode: 'json' });

const app = createMcpExpressApp({ host, allowedHosts });
app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (_req, res) => {
  if (!oauthEnabled) return res.sendStatus(404);
  res.json({ resource, authorization_servers: [issuer], scopes_supported: ['flight_status.read'] });
});
app.all('/mcp', authenticateOrDiscover, async (req, res) => {
  try {
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (key.toLowerCase() === 'content-length' || value == null) continue;
      headers.set(key, Array.isArray(value) ? value.join(', ') : value);
    }
    const request = new Request(new URL(req.originalUrl, resource), {
      method: req.method, headers,
      ...(req.method === 'POST' ? { body: JSON.stringify(req.body ?? {}) } : {}),
    });
    const response = await handler.fetch(request, { authInfo: req.auth });
    res.status(response.status);
    response.headers.forEach((value, key) => {
      if (key.toLowerCase() !== 'content-length') res.set(key, value);
    });
    if (req.body?.method === 'tools/list' && response.headers.get('content-type')?.includes('application/json')) {
      const rpc = await response.json();
      if (oauthEnabled) for (const tool of rpc.result?.tools ?? []) {
        tool.securitySchemes = [{ type: 'oauth2', scopes: ['flight_status.read'] }];
      }
      return res.json(rpc);
    }
    if (!response.body) return res.end();
    Readable.fromWeb(response.body).pipe(res);
  } catch {
    if (!res.headersSent) res.status(500).json({ error: 'INTERNAL_ERROR' });
    else res.end();
  }
});
createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"status":"ok"}');
    return;
  }
  app(req, res);
}).listen(port, host, () => process.stderr.write(`Flight MCP adapter listening on ${host}:${port}\n`));
