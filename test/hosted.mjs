// End-to-end test of the hosted connector: OAuth sign-in, token handling and MCP calls against a mock Simply Noted API.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Client as ModernClient, StreamableHTTPClientTransport as ModernTransport } from '@modelcontextprotocol/client';
import { createApp } from '../hosted/app.js';
import { createStore } from '../hosted/store.js';

const GOOD_KEY = 'good-key-1234567890';
const seen = [];
const mock = createServer((req, res) => {
	seen.push({ path: req.url, key: req.headers['x-api-key'], user: req.headers['x-user-id'] });
	const send = (status, payload) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
	if (req.headers['x-api-key'] !== GOOD_KEY) return send(401, { error: 'Unauthorized' });
	if (req.url === '/handwriting_styles') return send(200, { handwriting_styles: [{ id: 1, name: 'Atticus' }] });
	return send(500, { error: 'unexpected' });
});
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const apiBaseUrl = `http://127.0.0.1:${await listen(mock)}`;

// Reserve a port first: the app needs to know its own public URL before it starts.
const probe = createServer();
const port = await listen(probe);
await new Promise((resolve) => probe.close(resolve));
const base = `http://localhost:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'sn-hosted-'));
const store = createStore({ path: join(dir, 'test.db'), encryptionKey: randomBytes(32).toString('hex') });
const ADMIN_PASSWORD = randomBytes(16).toString('hex');
const web = createApp({ publicUrl: base, store, apiBaseUrl, adminPassword: ADMIN_PASSWORD }).listen(port, '127.0.0.1');

let passed = 0;
const check = async (label, fn) => { await fn(); passed += 1; console.log(`  ok  ${label}`); };
const form = (path, fields) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const REDIRECT = 'https://client.example/callback';
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const mcp = (token) => fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });

let client, pendingId, code, tokens;

await check('unauthenticated MCP call gets 401 pointing at the resource metadata', async () => {
	const res = await mcp();
	assert.equal(res.status, 401);
	assert.match(res.headers.get('www-authenticate'), /resource_metadata="http:\/\/localhost:\d+\/\.well-known\/oauth-protected-resource\/mcp"/);
});
await check('publishes resource and authorization server metadata', async () => {
	const resource = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
	assert.equal(resource.resource, `${base}/mcp`);
	const meta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
	assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
	for (const key of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint']) assert.ok(meta[key], key);
});
await check('registers a client dynamically', async () => {
	const res = await fetch(`${base}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Test <b>App</b>', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }) });
	assert.equal(res.status, 201);
	client = await res.json();
	assert.ok(client.client_id);
});
await check('authorize shows the sign-in page, escaped, and refuses an unregistered redirect', async () => {
	const query = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', resource: `${base}/mcp` });
	const res = await fetch(`${base}/authorize?${query}`);
	const html = await res.text();
	assert.equal(res.status, 200);
	assert.ok(html.includes('Test &lt;b&gt;App&lt;/b&gt;') && !html.includes('<b>App</b>'));
	assert.ok(html.includes('client.example'));
	pendingId = html.match(/name="request" value="([^"]+)"/)[1];
	query.set('redirect_uri', 'https://evil.example/cb');
	assert.equal((await fetch(`${base}/authorize?${query}`, { redirect: 'manual' })).status, 400);
});
await check('a wrong key is refused without leaking it, and nothing is stored', async () => {
	const res = await form('/connect', { request: pendingId, user_id: 'u1', api_key: 'wrong-key-zzz' });
	const html = await res.text();
	assert.equal(res.status, 200);
	assert.match(html, /did not accept/);
	assert.ok(!html.includes('wrong-key-zzz'));
});
await check('an unknown or missing sign-in request is refused', async () => {
	assert.equal((await form('/connect', { request: 'nope', user_id: 'u1', api_key: GOOD_KEY })).status, 400);
});
await check('a good key redirects back with a code and the state', async () => {
	const res = await form('/connect', { request: pendingId, user_id: 'u1', api_key: GOOD_KEY });
	assert.equal(res.status, 302);
	const target = new URL(res.headers.get('location'));
	assert.equal(target.origin + target.pathname, REDIRECT);
	assert.equal(target.searchParams.get('state'), 'xyz');
	code = target.searchParams.get('code');
	assert.ok(code);
	assert.equal((await form('/connect', { request: pendingId, user_id: 'u1', api_key: GOOD_KEY })).status, 400, 'request is single use');
});
await check('token exchange needs the right PKCE verifier and works once', async () => {
	const exchange = (v) => form('/token', { grant_type: 'authorization_code', client_id: client.client_id, code, code_verifier: v, redirect_uri: REDIRECT });
	assert.equal((await exchange('wrong-verifier-wrong-verifier-wrong-verifier-123')).status, 400);
	const res = await exchange(verifier);
	assert.equal(res.status, 200);
	tokens = await res.json();
	assert.ok(tokens.access_token && tokens.refresh_token);
	assert.equal(tokens.expires_in, 3600);
	assert.equal((await exchange(verifier)).status, 400, 'code is single use');
});
await check('MCP client lists 22 tools and calls Simply Noted with the stored credentials', async () => {
	const mcpClient = new Client({ name: 'test', version: '0' });
	await mcpClient.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } } }));
	const { tools } = await mcpClient.listTools();
	assert.equal(tools.length, 22);
	const result = await mcpClient.callTool({ name: 'list_handwriting_styles', arguments: {} });
	assert.equal(JSON.parse(result.content[0].text).items[0].name, 'Atticus');
	assert.deepEqual([seen.at(-1).key, seen.at(-1).user], [GOOD_KEY, 'u1']);
	await mcpClient.close();
});
await check('the 2026-07-28 protocol works too: server/discover answers and a modern client lists and calls tools', async () => {
	const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '0' }, 'io.modelcontextprotocol/clientCapabilities': {} };
	const res = await fetch(`${base}/mcp`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tokens.access_token}`, 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' },
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta } }),
	});
	assert.equal(res.status, 200);
	const { result } = await res.json();
	assert.ok(result.supportedVersions.includes('2026-07-28'));
	assert.equal(result._meta['io.modelcontextprotocol/serverInfo'].name, 'simplynoted');

	const modern = new ModernClient({ name: 'test', version: '0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
	await modern.connect(new ModernTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } } }));
	assert.equal(modern.getNegotiatedProtocolVersion(), '2026-07-28');
	const { tools } = await modern.listTools();
	assert.equal(tools.length, 22);
	const before = seen.length;
	const called = await modern.callTool({ name: 'list_handwriting_styles', arguments: {} });
	assert.equal(JSON.parse(called.content[0].text).items[0].name, 'Atticus');
	assert.equal(seen.length, before + 1);
	assert.deepEqual([seen.at(-1).key, seen.at(-1).user], [GOOD_KEY, 'u1']);
	await modern.close();
});
await check('GET on the MCP endpoint is not allowed', async () => {
	assert.equal((await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${tokens.access_token}` } })).status, 405);
	assert.equal((await fetch(`${base}/mcp`, { headers: { accept: 'text/event-stream' } })).status, 405);
	const browser = await fetch(`${base}/mcp`, { headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' } });
	assert.equal(browser.status, 200);
	assert.match(await browser.text(), /Add custom connector/);
});
await check('refresh rotates the tokens; a refresh token is not an access token', async () => {
	const refresh = (token) => form('/token', { grant_type: 'refresh_token', client_id: client.client_id, refresh_token: token });
	assert.equal((await mcp(tokens.refresh_token)).status, 401);
	const res = await refresh(tokens.refresh_token);
	assert.equal(res.status, 200);
	const next = await res.json();
	assert.notEqual(next.access_token, tokens.access_token);
	assert.equal((await refresh(tokens.refresh_token)).status, 400, 'old refresh token is spent');
	tokens = next;
	assert.equal((await mcp(tokens.access_token)).status, 200);
});
await check('the admin page needs the password, lists the connection and sign-in record, and never shows a key', async () => {
	const admin = (password) => fetch(`${base}/admin`, { headers: password === undefined ? {} : { authorization: `Basic ${Buffer.from(`admin:${password}`).toString('base64')}` } });
	const anonymous = await admin();
	assert.equal(anonymous.status, 401);
	assert.ok(anonymous.headers.get('www-authenticate')?.startsWith('Basic'));
	assert.equal((await admin('wrong-password-000000')).status, 401);
	const res = await admin(ADMIN_PASSWORD);
	assert.equal(res.status, 200);
	assert.equal(res.headers.get('cache-control'), 'no-store');
	const html = await res.text();
	assert.ok(html.includes('1 connected now'));
	for (const text of ['Connected', 'Key or user ID refused by Simply Noted', 'Opened the sign-in page']) assert.ok(html.includes(text), text);
	const [connection] = store.listConnections();
	assert.ok(connection.calls >= 1 && connection.lastUsedAt > 0 && html.includes(`<td>${connection.userId}</td>`));
	for (const secret of [GOOD_KEY, 'wrong-key', tokens.access_token]) assert.ok(!html.includes(secret));
	// Without a password (or with a short one) the page does not exist.
	for (const adminPassword of [undefined, 'short']) {
		const server = createApp({ publicUrl: base, store, apiBaseUrl, adminPassword }).listen(0, '127.0.0.1');
		await new Promise((resolve) => server.once('listening', resolve));
		assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/admin`)).status, 404);
		server.close();
	}
});
await check('the key is encrypted at rest and tokens are stored hashed', async () => {
	const bytes = Buffer.concat(readdirSync(dir).map((name) => readFileSync(join(dir, name)))).toString('latin1');
	for (const secret of [GOOD_KEY, tokens.access_token, tokens.refresh_token]) assert.ok(!bytes.includes(secret));
});
await check('revoking disconnects and deletes the stored credentials', async () => {
	assert.equal((await form('/revoke', { client_id: client.client_id, token: tokens.refresh_token })).status, 200);
	assert.equal((await mcp(tokens.access_token)).status, 401);
	assert.equal((await form('/token', { grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token })).status, 400);
});
await check('home, privacy and health pages answer; security headers are set', async () => {
	const home = await fetch(base);
	assert.ok((await home.text()).includes(`${base}/mcp`));
	assert.equal(home.headers.get('x-frame-options'), 'DENY');
	assert.equal((await fetch(`${base}/privacy`)).status, 200);
	assert.deepEqual(await (await fetch(`${base}/healthz`)).json(), { ok: true });
	assert.equal((await fetch(`${base}/nope`)).status, 404);
});

web.close();
mock.close();
store.close();
console.log(`\n${passed} hosted checks passed.`);
