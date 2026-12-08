// OAuth 2.1 authorization server for the hosted connector.
// Simply Noted has no OAuth of its own, so "signing in" means the user types their API key and user ID
// into our page once; after that Claude only ever holds an opaque token that maps to those credentials here.
import { InvalidGrantError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { connectPage } from './pages.js';

const ACCESS_TTL = 60 * 60; // 1 hour
const REFRESH_TTL = 90 * 24 * 60 * 60; // 90 days, renewed on every refresh
export const SCOPE = 'simplynoted';

export function createProvider({ store, resourceUrl }) {
	const issueTokens = (grantId, clientId, resource) => {
		const data = { resource: resource ?? resourceUrl };
		const access = store.createToken('access', grantId, clientId, data, ACCESS_TTL);
		const refresh = store.createToken('refresh', grantId, clientId, data, REFRESH_TTL);
		return { access_token: access.token, token_type: 'bearer', expires_in: ACCESS_TTL, refresh_token: refresh.token, scope: SCOPE };
	};

	return {
		clientsStore: {
			getClient: (id) => store.getClient(id),
			registerClient: (info) => store.saveClient(info),
		},

		/** Step 1: show the sign-in page. The request is parked until the user submits it (see app.js /connect). */
		async authorize(client, params, res) {
			const pendingId = store.createPending({
				clientId: client.client_id,
				clientName: client.client_name,
				redirectUri: params.redirectUri,
				state: params.state,
				codeChallenge: params.codeChallenge,
				resource: params.resource?.href,
			});
			store.recordEvent('started', { app: client.client_name });
			res.status(200).type('html').send(connectPage({ pendingId, clientName: client.client_name, redirectUri: params.redirectUri }));
		},

		async challengeForAuthorizationCode(client, code) {
			const found = store.peekCode(code);
			if (!found || found.clientId !== client.client_id) throw new InvalidGrantError('Invalid authorization code');
			return found.codeChallenge;
		},

		async exchangeAuthorizationCode(client, code, _verifier, redirectUri) {
			const found = store.takeCode(code);
			if (!found || found.clientId !== client.client_id) throw new InvalidGrantError('Invalid authorization code');
			if (redirectUri !== undefined && redirectUri !== found.redirectUri) throw new InvalidGrantError('redirect_uri does not match');
			return issueTokens(found.grantId, client.client_id, found.resource);
		},

		async exchangeRefreshToken(client, refreshToken) {
			const found = store.findToken(refreshToken, 'refresh');
			if (!found || found.clientId !== client.client_id) throw new InvalidGrantError('Invalid refresh token');
			if (!store.credentialsFor(found.grantId)) throw new InvalidGrantError('This connection was removed');
			store.deleteToken(refreshToken); // refresh tokens are single use
			return issueTokens(found.grantId, client.client_id, found.resource);
		},

		async verifyAccessToken(token) {
			const found = store.findToken(token, 'access');
			if (!found) throw new InvalidTokenError('Invalid or expired access token');
			return {
				token,
				clientId: found.clientId,
				scopes: [SCOPE],
				expiresAt: found.expiresAt,
				resource: new URL(found.resource),
				extra: { grantId: found.grantId },
			};
		},

		/** Disconnecting in Claude revokes the token; revoking either token removes the stored credentials too. */
		async revokeToken(client, request) {
			const found = store.findToken(request.token);
			if (found && found.clientId === client.client_id) store.deleteGrant(found.grantId);
		},
	};
}
