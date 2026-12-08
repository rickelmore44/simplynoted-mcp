// The hosted Simply Noted connector: a remote MCP server (Streamable HTTP) behind OAuth 2.1 sign-in.
import express from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { rateLimit } from 'express-rate-limit';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { createClient } from '../src/api.js';
import { buildServer } from '../src/server.js';
import { createProvider, SCOPE } from './provider.js';
import { adminPage, connectPage, homePage, messagePage, privacyPage, setupPage } from './pages.js';

/**
 * @param {object} config
 * @param {string} config.publicUrl  Where this service is reached, e.g. https://mcp.example.com
 * @param {object} config.store      From createStore()
 * @param {string} [config.apiBaseUrl]   Simply Noted API base URL (tests point this at a mock)
 * @param {string} [config.supportEmail]
 * @param {string} [config.adminPassword]  Turns on the private /admin page (16+ characters); without it the page does not exist
 */
const ICON = readFileSync(new URL('./icon.png', import.meta.url));

export function createApp({ publicUrl, store, apiBaseUrl, supportEmail = 'support@simplynoted.com', adminPassword }) {
	const base = new URL(publicUrl);
	const mcpUrl = new URL('/mcp', base);
	const provider = createProvider({ store, resourceUrl: mcpUrl.href });
	const apiFor = (credentials) => createClient({ SIMPLYNOTED_API_KEY: credentials.apiKey, SIMPLYNOTED_USER_ID: credentials.userId, SIMPLYNOTED_BASE_URL: apiBaseUrl });

	const app = express();
	app.disable('x-powered-by');
	app.set('trust proxy', 1); // one proxy (the host's load balancer) in front, so rate limits see the real client address
	app.use((req, res, next) => {
		res.setHeader('X-Content-Type-Options', 'nosniff');
		res.setHeader('X-Frame-Options', 'DENY');
		res.setHeader('Referrer-Policy', 'no-referrer');
		res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'");
		if (base.protocol === 'https:') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
		next();
	});

	// The logo: browsers and Claude's connector list pick it up from the usual favicon addresses.
	const icons = [{ src: new URL('/icon.png', base).href, mimeType: 'image/png', sizes: ['256x256'] }];
	app.get(['/icon.png', '/favicon.ico', '/favicon.png', '/apple-touch-icon.png'], (req, res) => res.type('png').set('Cache-Control', 'public, max-age=86400').send(ICON));

	app.get('/healthz', (req, res) => res.json({ ok: true }));
	app.get('/', (req, res) => res.type('html').send(homePage({ mcpUrl: mcpUrl.href, supportEmail })));
	app.get('/privacy', (req, res) => res.type('html').send(privacyPage({ supportEmail })));

	// OAuth endpoints: metadata, /register, /authorize, /token, /revoke.
	app.use(
		mcpAuthRouter({
			provider,
			issuerUrl: base,
			resourceServerUrl: mcpUrl,
			resourceName: 'Simply Noted',
			scopesSupported: [SCOPE],
			serviceDocumentationUrl: base,
			clientRegistrationOptions: { clientSecretExpirySeconds: 0 },
		}),
	);

	// Step 2 of sign-in: the user submitted their Simply Noted user ID and API key.
	app.post(
		'/connect',
		rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false }),
		express.urlencoded({ extended: false, limit: '10kb' }),
		async (req, res) => {
			res.setHeader('Cache-Control', 'no-store');
			const pendingId = String(req.body?.request ?? '');
			const pending = store.getPending(pendingId);
			if (!pending) {
				res.status(400).type('html').send(messagePage('This sign-in has expired', 'Go back to Claude and start connecting Simply Noted again.'));
				return;
			}
			const userId = String(req.body?.user_id ?? '').trim();
			const apiKey = String(req.body?.api_key ?? '').trim();
			const retry = (error) => res.status(200).type('html').send(connectPage({ pendingId, clientName: pending.clientName, redirectUri: pending.redirectUri, error, userId }));
			if (!userId || !apiKey) return retry('Enter both your user ID and your API key.');

			try {
				await apiFor({ apiKey, userId }).get('/handwriting_styles');
			} catch (error) {
				const rejected = error?.status === 401 || error?.status === 403;
				store.recordEvent(rejected ? 'rejected' : 'unreachable', { userId, app: pending.clientName });
				return retry(rejected ? 'Simply Noted did not accept that user ID and API key. Check both and try again.' : 'Simply Noted could not be reached to check your key. Try again in a minute.');
			}

			store.deletePending(pendingId);
			const grantId = store.createGrant(pending.clientId, { apiKey, userId });
			store.recordEvent('connected', { userId, app: pending.clientName });
			const code = store.createCode(grantId, { clientId: pending.clientId, codeChallenge: pending.codeChallenge, redirectUri: pending.redirectUri, resource: pending.resource });
			const target = new URL(pending.redirectUri);
			target.searchParams.set('code', code);
			if (pending.state !== undefined) target.searchParams.set('state', pending.state);
			res.redirect(302, target.href);
		},
	);

	// Private admin page: who is connected and how recent sign-ins went. Never shows an API key.
	if (adminPassword && adminPassword.length >= 16) {
		const digest = (value) => createHash('sha256').update(String(value)).digest();
		const expected = digest(adminPassword);
		app.get('/admin', rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false }), (req, res) => {
			res.setHeader('Cache-Control', 'no-store');
			const [scheme, encoded] = String(req.headers.authorization ?? '').split(' ');
			const given = scheme?.toLowerCase() === 'basic' ? Buffer.from(encoded ?? '', 'base64').toString('utf8') : '';
			const password = given.slice(given.indexOf(':') + 1);
			if (!given || !timingSafeEqual(digest(password), expected)) {
				res.status(401).set('WWW-Authenticate', 'Basic realm="Simply Noted connector admin", charset="UTF-8"').type('html').send(messagePage('Sign in needed', 'Enter the admin password to see this page.'));
				return;
			}
			res.type('html').send(adminPage({ connections: store.listConnections(), events: store.listEvents(50), counts: store.countEvents() }));
		});
	}

	// The MCP endpoint. Stateless: every request builds a server bound to the caller's own Simply Noted credentials.
	// The handler speaks both protocol generations: 2026-07-28 (server/discover, no handshake) and the older initialize handshake.
	const bearer = requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) });
	const handler = createMcpHandler(
		({ authInfo }) => {
			const credentials = store.credentialsFor(authInfo?.extra?.grantId);
			if (!credentials) throw new Error('No stored credentials for this request.');
			return buildServer(apiFor(credentials), { icons, ServerClass: McpServer });
		},
		{ onerror: (error) => console.error('mcp request failed:', error?.message || error) },
	);
	const serve = toNodeHandler(handler, { onerror: (error) => console.error('mcp request failed:', error?.message || error) });
	app.post('/mcp', bearer, express.json({ limit: '1mb' }), async (req, res) => {
		if (!store.credentialsFor(req.auth?.extra?.grantId)) {
			res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'This connection was removed. Connect Simply Noted again.' }, id: null });
			return;
		}
		store.touchGrant(req.auth.extra.grantId);
		// Rejected requests are logged with their shape only (never bodies or tokens), to diagnose client quirks.
		res.on('finish', () => {
			if (res.statusCode < 400) return;
			const body = req.body;
			const methods = Array.isArray(body) ? body.map((m) => m?.method) : [body?.method];
			console.warn(`mcp ${res.statusCode}: version=${req.headers['mcp-protocol-version'] ?? '-'} session=${req.headers['mcp-session-id'] ? 'yes' : 'no'} accept=${req.headers.accept ?? '-'} methods=${methods.join(',')} keys=${body && !Array.isArray(body) ? Object.keys(body).join(',') : '-'}`);
		});
		await serve(req, res, req.body);
	});
	// No server-initiated streams or sessions to open or end.
	// A person who opens the connector address in a browser gets setup steps; MCP clients (which never ask for HTML) still get 405.
	app.get('/mcp', (req, res, next) => {
		if (req.accepts(['json', 'text/event-stream', 'html']) !== 'html') return next();
		res.type('html').set('Cache-Control', 'no-store').send(setupPage({ mcpUrl: mcpUrl.href, supportEmail }));
	});
	app.all('/mcp', (req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }));

	app.use((req, res) => res.status(404).type('html').send(messagePage('Not found', 'There is nothing at this address.')));
	return app;
}
