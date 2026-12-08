// The few HTML pages the hosted connector serves. No scripts, no external assets.
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const layout = (title, body, wide = false) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<link rel="icon" type="image/png" href="/icon.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<title>${esc(title)}</title>
<style>
:root { --ink:#16233a; --muted:#5b6678; --line:#d9dee7; --bg:#f5f6f9; --card:#fff; --brand:#003b73; --bad:#a4262c; --badbg:#fdecec; }
@media (prefers-color-scheme: dark) { :root { --ink:#e8ecf3; --muted:#a3adbd; --line:#34405a; --bg:#0f1624; --card:#182235; --brand:#8fbef0; --bad:#ffb3b3; --badbg:#3a1c1f; } }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif; }
main { max-width:30rem; margin:0 auto; padding:2.5rem 1rem; }
.card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:1.5rem; }
h1 { font-size:1.35rem; margin:0 0 .5rem; }
h2 { font-size:1.05rem; margin:1.5rem 0 .25rem; }
p, li { color:var(--muted); } p { margin:.5rem 0; }
label { display:block; font-weight:600; margin:1rem 0 .25rem; }
input { width:100%; padding:.6rem .7rem; font:inherit; color:var(--ink); background:var(--bg); border:1px solid var(--line); border-radius:8px; }
button { margin-top:1.25rem; width:100%; padding:.7rem; font:inherit; font-weight:600; color:#fff; background:#003b73; border:0; border-radius:8px; cursor:pointer; }
.error { color:var(--bad); background:var(--badbg); border-radius:8px; padding:.6rem .7rem; margin-top:1rem; }
a { color:var(--brand); } code { font-size:.9em; word-break:break-all; }
.fine { font-size:.85rem; margin-top:1rem; }
main.wide { max-width:60rem; } .scroll { overflow-x:auto; }
table { width:100%; border-collapse:collapse; font-size:.92rem; } th, td { text-align:left; padding:.45rem .6rem; border-bottom:1px solid var(--line); white-space:nowrap; } th { color:var(--muted); font-weight:600; }
</style>
</head>
<body><main${wide ? ' class="wide"' : ''}><div class="card">${body}</div></main></body>
</html>`;

/** Sign-in page shown by /authorize. `error` re-shows the form after a failed attempt; the key is never echoed back. */
export function connectPage({ pendingId, clientName, redirectUri, error, userId }) {
	let host = '';
	try {
		host = new URL(redirectUri).host;
	} catch {
		/* shown without a host */
	}
	const app = clientName ? esc(clientName) : 'An app';
	return layout(
		'Connect Simply Noted',
		`<h1>Connect your Simply Noted account</h1>
<p><strong>${app}</strong>${host ? ` (${esc(host)})` : ''} is asking to use your Simply Noted account. It will be able to read your account, create and change records, and <strong>send real handwritten cards that are charged to your account</strong>.</p>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form method="post" action="/connect" autocomplete="off">
<input type="hidden" name="request" value="${esc(pendingId)}">
<label for="user_id">Simply Noted user ID</label>
<input id="user_id" name="user_id" required value="${esc(userId)}" autocapitalize="off" spellcheck="false">
<label for="api_key">Simply Noted API key</label>
<input id="api_key" name="api_key" type="password" required autocapitalize="off" spellcheck="false">
<button type="submit">Connect</button>
</form>
<p class="fine">Both values are in your Simply Noted account. Your key is checked with Simply Noted, stored encrypted, and never shown to the app. Only continue if you started this from an app you trust. <a href="/privacy">Privacy</a></p>`,
	);
}

export const messagePage = (title, message) => layout(title, `<h1>${esc(title)}</h1><p>${esc(message)}</p>`);

export function homePage({ mcpUrl, supportEmail }) {
	return layout(
		'Simply Noted connector for Claude',
		`<h1>Simply Noted connector for Claude</h1>
<p>Send real handwritten cards, run mailings and track delivery from Claude.</p>
<h2>Connect</h2>
<p>In Claude, add a custom connector with this URL, then sign in with your Simply Noted user ID and API key:</p>
<p><code>${esc(mcpUrl)}</code></p>
<h2>Try asking</h2>
<ul>
<li>"Which card designs and sender profiles do I have in Simply Noted?"</li>
<li>"Send a thank-you card to Jane Doe at 123 Main St, Tempe AZ 85281."</li>
<li>"Has my last mailing been delivered?"</li>
</ul>
<p>Claude shows you the recipient, card and message and asks before anything is mailed.</p>
<h2>Help</h2>
<p>Email <a href="mailto:${esc(supportEmail)}">${esc(supportEmail)}</a>. <a href="/privacy">Privacy</a> · <a href="https://simplynoted.com">simplynoted.com</a></p>`,
	);
}

export function setupPage({ mcpUrl, supportEmail }) {
	return layout(
		'Add Simply Noted to Claude',
		`<h1>Add Simply Noted to Claude</h1>
<p>This address is read by Claude, not by a web browser. To use it, paste it into Claude:</p>
<ol>
<li>In Claude, open Settings, then Connectors.</li>
<li>Choose "Add custom connector".</li>
<li>Paste this address and choose Add:<br><code>${esc(mcpUrl)}</code></li>
<li>Choose Connect, then sign in with your Simply Noted user ID and API key.</li>
</ol>
<p>Need help? Email <a href="mailto:${esc(supportEmail)}">${esc(supportEmail)}</a>. <a href="/">About this connector</a></p>`,
	);
}

export function privacyPage({ supportEmail }) {
	return layout(
		'Privacy: Simply Noted connector for Claude',
		`<h1>Privacy: Simply Noted connector for Claude</h1>
<p>This page covers the connector only. Your Simply Noted account itself is covered by the privacy policy at <a href="https://simplynoted.com">simplynoted.com</a>.</p>
<h2>What we store</h2>
<ul>
<li>Your Simply Noted API key and user ID, encrypted, so the connector can act on your account.</li>
<li>Sign-in tokens for the app you connected, stored only as one-way hashes.</li>
<li>When you connected, when the connection was last used and how many requests it has made.</li>
<li>A record of sign-in attempts for 90 days: the time, whether it worked, and the user ID entered. Never the API key.</li>
</ul>
<p>Simply Noted staff can see which user IDs are connected and this sign-in record, to support customers and keep the service safe. They cannot see API keys.</p>
<h2>What we do not store</h2>
<ul>
<li>The content of your requests or of Simply Noted's answers: recipients, addresses, messages and mailings pass through to Simply Noted and are not saved here.</li>
<li>Your conversations with Claude. We never receive them.</li>
</ul>
<h2>Who receives your data</h2>
<p>Requests go to the Simply Noted API and nowhere else. We do not sell or share connector data and do not use it for advertising.</p>
<h2>Removing your data</h2>
<p>Disconnect the connector in Claude and your stored key and tokens are deleted. Connections that are not used for 90 days are deleted automatically. You can also email <a href="mailto:${esc(supportEmail)}">${esc(supportEmail)}</a>.</p>`,
	);
}

const when = (seconds) => (seconds ? `${new Date(seconds * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'never');
const OUTCOME = { started: 'Opened the sign-in page', connected: 'Connected', rejected: 'Key or user ID refused by Simply Noted', unreachable: 'Simply Noted could not be reached' };

/** Private admin page. Shows Simply Noted user IDs and times only; never an API key. */
export function adminPage({ connections, events, counts }) {
	const rows = (items, cells, empty, columns) => (items.length ? items.map((item) => `<tr>${cells(item).map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${columns}">${esc(empty)}</td></tr>`);
	const count = (kind) => counts[kind] ?? 0;
	return layout(
		'Connector admin: Simply Noted',
		`<h1>Simply Noted connector: who is connected</h1>
<p>${connections.length} connected now. Last 30 days: ${count('started')} sign-in pages opened, ${count('connected')} connected, ${count('rejected')} refused, ${count('unreachable')} could not reach Simply Noted.</p>
<h2>Connected accounts</h2>
<div class="scroll"><table><tr><th>Simply Noted user ID</th><th>App</th><th>Connected</th><th>Last used</th><th>Requests</th></tr>
${rows(connections, (c) => [c.userId, c.app || '-', when(c.connectedAt), when(c.lastUsedAt), c.calls], 'Nobody is connected.', 5)}</table></div>
<h2>Recent sign-in activity</h2>
<div class="scroll"><table><tr><th>When</th><th>What happened</th><th>User ID entered</th><th>App</th></tr>
${rows(events, (e) => [when(e.at), OUTCOME[e.kind] ?? e.kind, e.userId || '-', e.app || '-'], 'Nothing recorded yet.', 4)}</table></div>
<p class="fine">API keys are never shown here. Sign-in activity is kept for 90 days. "Requests" and "Last used" count from the day this page was added.</p>`,
		true,
	);
}
