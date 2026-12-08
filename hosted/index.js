// Entry point for the hosted connector. Configuration comes from the environment only.
import { createApp } from './app.js';
import { createStore } from './store.js';

// On Render, RENDER_EXTERNAL_URL is the service's own address; PUBLIC_URL overrides it once a custom domain is used.
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
const { ENCRYPTION_KEY, DATABASE_PATH = './hosted.db', PORT = '3000', SIMPLYNOTED_BASE_URL, SUPPORT_EMAIL, ADMIN_PASSWORD } = process.env;
if (!PUBLIC_URL) throw new Error('PUBLIC_URL must be set to the https address this service is reached at.');

const store = createStore({ path: DATABASE_PATH, encryptionKey: ENCRYPTION_KEY });
const app = createApp({ publicUrl: PUBLIC_URL, store, apiBaseUrl: SIMPLYNOTED_BASE_URL, supportEmail: SUPPORT_EMAIL || undefined, adminPassword: ADMIN_PASSWORD || undefined });

store.sweep();
setInterval(() => store.sweep(), 60 * 60 * 1000).unref();

const server = app.listen(Number(PORT), () => console.log(`Simply Noted connector listening on :${PORT} for ${PUBLIC_URL}`));
for (const signal of ['SIGTERM', 'SIGINT']) {
	process.on(signal, () => server.close(() => { store.close(); process.exit(0); }));
}
