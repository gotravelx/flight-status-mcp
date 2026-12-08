# GoTravelX Flight Status MCP Server

A Model Context Protocol (MCP) server providing real-time flight status information through the GoTravelX API.

## Features

- **Real-time flight status lookup** - Get current flight information by carrier code and flight number
- **Account management** - Retrieve account profile and balance information
- **Multi-carrier support** - Supports all carriers in the GoTravelX network
- **Stateless HTTP service** - Streamable MCP server over HTTP
- **API key authentication** - Secure header-based authentication
- **Idempotent requests** - Built-in support for safe retries with invocation IDs

## Tools

### `get_flight_status`
Look up real-time flight status information.

**Parameters:**
- `flight_designator` (string, required): Carrier-prefixed flight code (e.g., `UA123`, `EW7765`, `2F35`)
- `local_departure_date` (string, required): Local departure date (ISO 8601 format)

**Returns:** Flight status details including current position, delay information, and arrival/departure times.

### `get_account_profile`
Retrieve the authenticated account's profile information.

**Returns:** Account details including name, email, and account status.

### `get_account_balance`
Get the current account balance and usage information.

**Returns:** Available result sets and usage statistics for the account.

## Installation

```bash
npm install gotravelx-flight-status-mcp
```

Or clone and install locally:

```bash
git clone https://github.com/idimovski/flight-status-mcp.git
cd flight-status-mcp
npm install
npm start
```

## Configuration

The server requires the following environment variables:

| Variable | Description | Required |
|----------|-------------|----------|
| `MCP_PUBLIC_URL` | Public HTTPS MCP endpoint (e.g., `https://flifo-api.gotravelx.com/mcp`) | Yes |
| `MCP_INTERNAL_SECRET` | Secret for internal communication with flight-info-service | Yes |
| `FLIGHT_INFO_BASE_URL` | Base URL of the flight-info-service backend | Yes |
| `MCP_ALLOWED_HOSTS` | Public hostname when binding to `0.0.0.0` | No |
| `PORT` | Server port (default: `3000`) | No |
| `MCP_AUTH_ISSUER` | OAuth issuer URL for ChatGPT linking | No |
| `MCP_JWKS_URL` | OAuth JWKS endpoint | No |
| `MCP_ACCOUNT_CLAIM` | OAuth account claim field (default: `gtx_account_id`) | No |

### Authentication

Clients can authenticate using either method:

1. **API Key** - Set the `x-gtx-api-key` header with your GoTravelX API key
2. **OAuth Bearer Token** - Set `Authorization: Bearer <token>` for OAuth-authenticated requests

## Usage

### In Claude Desktop

Add this to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "flight-status": {
      "url": "https://flifo-api.gotravelx.com/mcp",
      "headers": {
        "x-gtx-api-key": "your-api-key-here"
      }
    }
  }
}
```

### In Your Application

```javascript
// Example using MCP client
const client = new MCPClient({
  url: 'https://flifo-api.gotravelx.com/mcp',
  headers: {
    'x-gtx-api-key': process.env.GTX_API_KEY
  }
});

// Get flight status
const status = await client.call('get_flight_status', {
  flight_designator: 'UA123',
  local_departure_date: '2024-12-20'
});

console.log(status);
```

## Billing

Each successful `get_flight_status` lookup consumes one result set from your account quota, regardless of whether the flight is found. Discovery and profile/balance lookups do not consume result sets.

### Test Accounts

For testing with Glama or other MCP explorers:
1. Create a standard GoTravelX account and verify email
2. Contact GoTravelX to enable test-only mode on the account
3. The account will have a daily limit of 5 test lookups
4. Paid REST API calls are blocked for test accounts

## Error Handling

Requests support idempotent retries using the `x-mcp-invocation-id` header:

```
x-mcp-invocation-id: unique-request-id
```

- If the same invocation ID is reused, the cached result is returned
- Invocation IDs are valid for 1 hour
- After expiration, a new invocation ID is required

Common error responses:
- `IDEMPOTENCY_EXPIRED` - Invocation ID is too old; use a new ID
- `INVALID_FLIGHT_CODE` - Flight designator format is incorrect or carrier is unsupported
- `FLIGHT_NOT_FOUND` - Flight does not exist for the given date
- `AUTHENTICATION_FAILED` - Invalid or missing API key

## Development

### Run locally

```bash
npm install
MCP_PUBLIC_URL=http://localhost:3000/mcp \
MCP_INTERNAL_SECRET=dev-secret \
FLIGHT_INFO_BASE_URL=http://localhost:8080 \
npm start
```

### Testing

```bash
npm test
npm run check  # Syntax check
```

### Docker

```bash
docker build -t gotravelx-flight-status-mcp .
docker run -p 3000:3000 \
  -e MCP_PUBLIC_URL=http://localhost:3000/mcp \
  -e MCP_INTERNAL_SECRET=dev-secret \
  -e FLIGHT_INFO_BASE_URL=http://backend:8080 \
  gotravelx-flight-status-mcp
```

## Limitations

- **Supported carriers only** - The server supports carrier codes listed in the GoTravelX airlines registry. Unsupported codes are rejected before billing.
- **OAuth not yet configured** - ChatGPT account linking via OAuth is not yet available. Currently API keys only.
- **No direct MongoDB access** - The server is stateless and does not connect to MongoDB; it calls the flight-info-service backend.

## Deployment

Production deployment to AWS ECS:

```bash
./aws/1_deploy-aws-mcp-latest.sh
```

See the script for environment variable overrides and registry configuration options.

## License

MIT

## Support

For issues, questions, or feature requests, please open an issue on [GitHub](https://github.com/idimovski/flight-status-mcp/issues).

## Resources

- [Model Context Protocol Documentation](https://modelcontextprotocol.io)
- [GoTravelX Flight API](https://gotravelx.com)
- [MCP Server Specification](https://spec.modelcontextprotocol.io)
