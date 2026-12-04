// Thin client for the Simply Noted API v2. Credentials come from the environment only.
const DEFAULT_BASE_URL = 'https://live.simplynoted.com/api/v2';

export class SimplyNotedError extends Error {
	constructor(message, status) {
		super(message);
		this.name = 'SimplyNotedError';
		this.status = status;
	}
}

/** Drop undefined, null and empty-string values so optional fields are not sent blank. */
export function compact(value) {
	if (Array.isArray(value)) return value.map(compact);
	if (value && typeof value === 'object') {
		const out = {};
		for (const [key, entry] of Object.entries(value)) {
			if (entry === undefined || entry === null || entry === '') continue;
			const cleaned = compact(entry);
			if (cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned) && !Object.keys(cleaned).length) continue;
			out[key] = cleaned;
		}
		return out;
	}
	return value;
}

function errorMessage(status, payload, raw) {
	const error = payload?.error;
	let said;
	if (typeof error === 'string') said = error;
	else if (error && typeof error === 'object') {
		said = error.message || error.code;
		if (error.details) said += ` (${typeof error.details === 'string' ? error.details : JSON.stringify(error.details)})`;
	} else if (typeof payload?.message === 'string') said = payload.message;
	else if (raw && raw.length < 300 && !raw.trim().startsWith('<')) said = raw.trim();

	if (status === 401 || status === 403) return `Simply Noted rejected the API key or user ID (HTTP ${status}).${said ? ` It said: ${said}` : ''}`;
	// The API's own 404 text exposes a database query, so it is never passed on.
	if (status === 404) return 'Not found (HTTP 404). Check the ID and that this Simply Noted account has access to it.';
	return `Simply Noted returned HTTP ${status}${said ? `: ${said}` : '.'}`;
}

export function createClient(env = process.env, fetchImpl = fetch) {
	const apiKey = env.SIMPLYNOTED_API_KEY;
	const userId = env.SIMPLYNOTED_USER_ID;
	const baseUrl = (env.SIMPLYNOTED_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');

	async function request(method, path, { body, query } = {}) {
		if (!apiKey || !userId) {
			throw new SimplyNotedError(
				'Simply Noted is not configured. Set SIMPLYNOTED_API_KEY and SIMPLYNOTED_USER_ID for this MCP server, then restart it.',
				0,
			);
		}
		const url = new URL(`${baseUrl}${path}`);
		for (const [key, value] of Object.entries(query ?? {})) {
			if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
		}
		const headers = { 'x-api-key': apiKey, 'x-user-id': userId, accept: 'application/json' };
		if (body !== undefined) headers['content-type'] = 'application/json';

		let response;
		try {
			response = await fetchImpl(url, {
				method,
				headers,
				body: body === undefined ? undefined : JSON.stringify(body),
				signal: AbortSignal.timeout(60_000),
			});
		} catch (cause) {
			throw new SimplyNotedError(
				`Could not reach Simply Noted (${cause?.name === 'TimeoutError' ? 'timed out after 60s' : cause?.message || 'network error'}). The request may or may not have been processed.`,
				0,
			);
		}
		const raw = await response.text();
		let payload;
		try {
			payload = raw ? JSON.parse(raw) : {};
		} catch {
			payload = undefined;
		}
		if (!response.ok) throw new SimplyNotedError(errorMessage(response.status, payload, raw), response.status);
		return payload ?? { raw };
	}

	return {
		get: (path, query) => request('GET', path, { query }),
		post: (path, body) => request('POST', path, { body }),
		patch: (path, body) => request('PATCH', path, { body }),
		delete: (path) => request('DELETE', path),
	};
}
