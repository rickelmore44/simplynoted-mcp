// SQLite storage for the hosted connector: OAuth clients, sign-in requests, codes, tokens and each
// user's Simply Noted credentials. Credentials are encrypted at rest; tokens and codes are stored as hashes only.
import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const now = () => Math.floor(Date.now() / 1000);
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (value) => createHash('sha256').update(value).digest('base64url');

export function createStore({ path = ':memory:', encryptionKey }) {
	if (!encryptionKey || encryptionKey.length < 32) throw new Error('ENCRYPTION_KEY must be set to at least 32 characters.');
	const key = createHash('sha256').update(encryptionKey).digest();
	const db = new DatabaseSync(path);
	db.exec(`
		PRAGMA journal_mode = WAL;
		CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, info TEXT NOT NULL, created_at INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS pending (id TEXT PRIMARY KEY, data TEXT NOT NULL, expires_at INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, credentials TEXT NOT NULL, created_at INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS codes (hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL, data TEXT NOT NULL, expires_at INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, grant_id TEXT NOT NULL, client_id TEXT NOT NULL, data TEXT NOT NULL, expires_at INTEGER NOT NULL);
		CREATE INDEX IF NOT EXISTS tokens_grant ON tokens (grant_id);
		CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, user_id TEXT, app TEXT);
	`);
	// Added after launch: when each connection was last used and how often (for the admin page).
	const grantColumns = db.prepare('PRAGMA table_info(grants)').all().map((column) => column.name);
	if (!grantColumns.includes('last_used_at')) db.exec('ALTER TABLE grants ADD COLUMN last_used_at INTEGER');
	if (!grantColumns.includes('calls')) db.exec('ALTER TABLE grants ADD COLUMN calls INTEGER NOT NULL DEFAULT 0');

	const encrypt = (value) => {
		const iv = randomBytes(12);
		const cipher = createCipheriv('aes-256-gcm', key, iv);
		const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
		return [iv, cipher.getAuthTag(), body].map((part) => part.toString('base64url')).join('.');
	};
	const decrypt = (stored) => {
		const [iv, tag, body] = stored.split('.').map((part) => Buffer.from(part, 'base64url'));
		const decipher = createDecipheriv('aes-256-gcm', key, iv);
		decipher.setAuthTag(tag);
		return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8'));
	};

	const deleteGrant = (grantId) => {
		db.prepare('DELETE FROM tokens WHERE grant_id = ?').run(grantId);
		db.prepare('DELETE FROM codes WHERE grant_id = ?').run(grantId);
		db.prepare('DELETE FROM grants WHERE id = ?').run(grantId);
	};

	return {
		// ---- OAuth clients (dynamic registration)
		getClient(id) {
			const row = db.prepare('SELECT info FROM clients WHERE id = ?').get(id);
			return row ? JSON.parse(row.info) : undefined;
		},
		saveClient(info) {
			db.prepare('INSERT INTO clients (id, info, created_at) VALUES (?, ?, ?)').run(info.client_id, JSON.stringify(info), now());
			return info;
		},

		// ---- a sign-in that has been started but not finished
		createPending(data, ttl = 600) {
			const id = randomToken();
			db.prepare('INSERT INTO pending (id, data, expires_at) VALUES (?, ?, ?)').run(id, JSON.stringify(data), now() + ttl);
			return id;
		},
		getPending(id) {
			const row = db.prepare('SELECT data FROM pending WHERE id = ? AND expires_at > ?').get(String(id ?? ''), now());
			return row ? JSON.parse(row.data) : undefined;
		},
		deletePending(id) {
			db.prepare('DELETE FROM pending WHERE id = ?').run(id);
		},

		// ---- a grant is one user's connection: their Simply Noted credentials plus the tokens issued for them
		createGrant(clientId, credentials) {
			const id = randomToken(16);
			db.prepare('INSERT INTO grants (id, client_id, credentials, created_at) VALUES (?, ?, ?, ?)').run(id, clientId, encrypt(credentials), now());
			return id;
		},
		credentialsFor(grantId) {
			const row = db.prepare('SELECT credentials FROM grants WHERE id = ?').get(grantId);
			return row ? decrypt(row.credentials) : undefined;
		},
		deleteGrant,
		/** Note that a connection was just used. */
		touchGrant(grantId) {
			db.prepare('UPDATE grants SET last_used_at = ?, calls = calls + 1 WHERE id = ?').run(now(), grantId);
		},

		// ---- what the admin page shows. Never includes an API key.
		/** One sign-in step: 'started', 'connected', 'rejected' (Simply Noted refused the key) or 'unreachable'. */
		recordEvent(kind, { userId, app } = {}) {
			db.prepare('INSERT INTO events (at, kind, user_id, app) VALUES (?, ?, ?, ?)').run(now(), kind, userId ? String(userId).slice(0, 64) : null, app ? String(app).slice(0, 80) : null);
		},
		listConnections() {
			return db.prepare('SELECT g.id, g.credentials, g.created_at, g.last_used_at, g.calls, c.info FROM grants g LEFT JOIN clients c ON c.id = g.client_id ORDER BY g.created_at DESC').all().map((row) => {
				let userId = '(unreadable)';
				try { userId = decrypt(row.credentials).userId; } catch {}
				let app = '';
				try { app = JSON.parse(row.info ?? '{}').client_name ?? ''; } catch {}
				return { userId, app, connectedAt: row.created_at, lastUsedAt: row.last_used_at, calls: row.calls };
			});
		},
		listEvents(limit = 50) {
			return db.prepare('SELECT at, kind, user_id, app FROM events ORDER BY id DESC LIMIT ?').all(limit).map((row) => ({ at: row.at, kind: row.kind, userId: row.user_id, app: row.app }));
		},
		countEvents(sinceSeconds = 30 * 24 * 60 * 60) {
			return Object.fromEntries(db.prepare('SELECT kind, COUNT(*) AS n FROM events WHERE at > ? GROUP BY kind').all(now() - sinceSeconds).map((row) => [row.kind, row.n]));
		},

		// ---- authorization codes: single use, short lived
		createCode(grantId, data, ttl = 300) {
			const code = randomToken();
			db.prepare('INSERT INTO codes (hash, grant_id, data, expires_at) VALUES (?, ?, ?, ?)').run(sha256(code), grantId, JSON.stringify(data), now() + ttl);
			return code;
		},
		peekCode(code) {
			const row = db.prepare('SELECT grant_id, data FROM codes WHERE hash = ? AND expires_at > ?').get(sha256(String(code ?? '')), now());
			return row ? { grantId: row.grant_id, ...JSON.parse(row.data) } : undefined;
		},
		takeCode(code) {
			const found = this.peekCode(code);
			if (found) db.prepare('DELETE FROM codes WHERE hash = ?').run(sha256(code));
			return found;
		},

		// ---- access and refresh tokens
		createToken(kind, grantId, clientId, data, ttl) {
			const token = randomToken();
			const expiresAt = now() + ttl;
			db.prepare('INSERT INTO tokens (hash, kind, grant_id, client_id, data, expires_at) VALUES (?, ?, ?, ?, ?, ?)').run(sha256(token), kind, grantId, clientId, JSON.stringify(data), expiresAt);
			return { token, expiresAt };
		},
		findToken(token, kind) {
			const row = db.prepare('SELECT kind, grant_id, client_id, data, expires_at FROM tokens WHERE hash = ? AND expires_at > ?').get(sha256(String(token ?? '')), now());
			if (!row || (kind && row.kind !== kind)) return undefined;
			return { kind: row.kind, grantId: row.grant_id, clientId: row.client_id, expiresAt: row.expires_at, ...JSON.parse(row.data) };
		},
		deleteToken(token) {
			db.prepare('DELETE FROM tokens WHERE hash = ?').run(sha256(String(token ?? '')));
		},

		/** Remove everything that has expired, and grants left with no token to reach them. */
		sweep() {
			const t = now();
			db.prepare('DELETE FROM pending WHERE expires_at <= ?').run(t);
			db.prepare('DELETE FROM codes WHERE expires_at <= ?').run(t);
			db.prepare('DELETE FROM tokens WHERE expires_at <= ?').run(t);
			db.prepare('DELETE FROM events WHERE at <= ?').run(t - 90 * 24 * 60 * 60);
			db.prepare('DELETE FROM grants WHERE created_at < ? AND id NOT IN (SELECT grant_id FROM tokens) AND id NOT IN (SELECT grant_id FROM codes)').run(t - 600);
		},
		close: () => db.close(),
	};
}
