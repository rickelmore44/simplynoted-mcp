// End-to-end test: real MCP client <-> bundled server over stdio <-> mock Simply Noted API.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'server.js');
const seen = [];
const mock = createServer((req, res) => {
	let raw = '';
	req.on('data', (chunk) => (raw += chunk));
	req.on('end', () => {
		const url = new URL(req.url, 'http://x');
		const body = raw ? JSON.parse(raw) : undefined;
		seen.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, headers: req.headers });
		const send = (status, payload) => {
			res.writeHead(status, { 'content-type': 'application/json' });
			res.end(payload === undefined ? '' : typeof payload === 'string' ? payload : JSON.stringify(payload));
		};
		if (req.headers['x-api-key'] !== 'test-key') return send(401, { error: 'Unauthorized' });
		const route = `${req.method} ${url.pathname}`;
		if (route === 'GET /handwriting_styles') return send(200, { handwriting_styles: [{ id: 1, name: 'Atticus' }, { id: 2, name: 'Tarzan' }] });
		if (route === 'GET /assets') return send(200, { assets: { cards: [{ id: 'c1', name: 'Thanks' }, { id: 'c2', name: 'Blank' }], sender_profiles: [{ id: 's1', full_name: 'Rick E' }], messages: [], lists: [{ id: 'l1', name: 'VIPs', size: 2 }] } });
		if (route === 'POST /single_card_mailings') {
			if (body.single_card_mailing.card_id === 'c2') return send(422, { error: { code: 'unprocessable', message: 'Card PDF isnt ready' } });
			return send(201, { mailing_id: 'm1', ...body.single_card_mailing });
		}
		if (route === 'GET /mailings') return send(200, { mailings: [{ id: 'm1', name: 'A', status: 'sent' }] });
		if (route === 'GET /mailings/m1') return send(200, { mailing: { id: 'm1', status: 'sent' } });
		if (route === 'GET /mailings/m1/tracking') {
			const page = Number(url.searchParams.get('page'));
			return send(200, { summary: { sent: 3, delivered: 1, total: 3 }, contacts: page === 1 ? [{ id: 'r1' }, { id: 'r2' }] : [{ id: 'r3' }], pagination: { page, pages: 2 } });
		}
		if (route === 'DELETE /mailings/m1') return send(204);
		if (route === 'POST /lists') return send(201, { list: { id: 'l2', name: body.list.name, size: body.list.size, contacts_accepted: body.list.contacts.length } });
		if (route === 'PATCH /sender_profiles/s1') return send(200, { sender_profile: { id: 's1', ...body.sender_profile } });
		if (route === 'GET /cards/nope') return send(404, { error: { message: 'Card not found WHERE cards.id = $1' } });
		return send(500, '<html>boom</html>');
	});
});
await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${mock.address().port}`;

async function connect(env) {
	const client = new Client({ name: 'test', version: '0' });
	await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], env: { PATH: process.env.PATH, ...env }, stderr: 'ignore' }));
	return client;
}
const call = async (client, name, args = {}) => {
	const result = await client.callTool({ name, arguments: args });
	const text = result.content[0].text;
	return { error: Boolean(result.isError), text, data: result.isError ? undefined : JSON.parse(text) };
};
const contact = { first_name: 'Nathan', last_name: 'Smith', street_1: '123 Main St', street_2: '', city: 'Tempe', state: 'AZ', zipcode: '85281' };

const client = await connect({ SIMPLYNOTED_API_KEY: 'test-key', SIMPLYNOTED_USER_ID: 'u1', SIMPLYNOTED_BASE_URL: baseUrl });
let passed = 0;
const check = async (label, fn) => { await fn(); passed += 1; console.log(`  ok  ${label}`); };

await check('lists 22 tools with annotations and schemas', async () => {
	const { tools } = await client.listTools();
	assert.equal(tools.length, 22);
	const send = tools.find((tool) => tool.name === 'send_card');
	assert.deepEqual(send.inputSchema.required.sort(), ['card_id', 'contact', 'sender_profile_id']);
	assert.equal(send.annotations.readOnlyHint, false);
	assert.equal(tools.find((tool) => tool.name === 'list_mailings').annotations.readOnlyHint, true);
	assert.equal(tools.find((tool) => tool.name === 'cancel_mailing').annotations.destructiveHint, true);
	// Anthropic's review: every tool is either read-only or destructive, never neither.
	for (const tool of tools) assert.notEqual(tool.annotations.readOnlyHint, tool.annotations.destructiveHint ?? false, tool.name);
	assert.equal(tools.filter((tool) => tool.annotations.destructiveHint).length, 10);
});
await check('sends auth headers and lists styles', async () => {
	const { data } = await call(client, 'list_handwriting_styles');
	assert.equal(data.count, 2);
	assert.equal(seen.at(-1).headers['x-user-id'], 'u1');
});
await check('list_card_designs reads /assets and honours limit', async () => {
	const { data } = await call(client, 'list_card_designs', { limit: 1 });
	assert.deepEqual([data.count, data.returned, data.items[0].id], [2, 1, 'c1']);
});
await check('send_card wraps the body, drops blanks, generates a name', async () => {
	const { data } = await call(client, 'send_card', { card_id: 'c1', sender_profile_id: 's1', message_body: 'Thanks {{greeting}}!', contact });
	assert.equal(data.mailing_id, 'm1');
	const sent = seen.at(-1).body.single_card_mailing;
	assert.match(sent.name, /^Claude - Nathan - \d{4}-/);
	assert.equal('street_2' in sent.contact, false);
	assert.equal(sent.message_body, 'Thanks {{greeting}}!');
});
await check('send_card never passes a recipient email (it hangs the order endpoint)', async () => {
	const { error } = await call(client, 'send_card', { card_id: 'c1', sender_profile_id: 's1', message_body: 'Hi', contact: { ...contact, email: 'nathan@example.com' } });
	assert.equal(error, false);
	assert.equal('email' in seen.at(-1).body.single_card_mailing.contact, false);
});
await check('no recipient input accepts an email address or phone number', async () => {
	const { tools: listed } = await client.listTools();
	for (const name of ['send_card', 'create_recipient_list']) {
		const text = JSON.stringify(listed.find((tool) => tool.name === name).inputSchema);
		assert.equal(/"email"|"phone"/.test(text), false, name);
	}
});
await check('send_card refuses both or neither message source without calling the API', async () => {
	const before = seen.length;
	assert.match((await call(client, 'send_card', { card_id: 'c1', sender_profile_id: 's1', contact })).text, /exactly one/);
	assert.match((await call(client, 'send_card', { card_id: 'c1', sender_profile_id: 's1', message_body: 'a', message_id: 'b', contact })).text, /exactly one/);
	assert.equal(seen.length, before);
});
await check('send_card rejects a missing address before calling the API', async () => {
	const before = seen.length;
	const result = await client.callTool({ name: 'send_card', arguments: { card_id: 'c1', sender_profile_id: 's1', message_body: 'hi', contact: { first_name: 'A' } } }).catch((error) => ({ isError: true, content: [{ text: error.message }] }));
	assert.equal(result.isError, true);
	assert.equal(seen.length, before);
});
await check('surfaces the API error message (422)', async () => {
	const result = await call(client, 'send_card', { card_id: 'c2', sender_profile_id: 's1', message_body: 'hi', contact });
	assert.equal(result.error, true);
	assert.match(result.text, /HTTP 422: Card PDF isnt ready/);
});
await check('404 and non-JSON 500 give readable errors', async () => {
	const missing = (await call(client, 'get_card_design', { card_id: 'nope' })).text;
	assert.match(missing, /Not found \(HTTP 404\)/);
	assert.doesNotMatch(missing, /WHERE/);
	const result = await call(client, 'get_message_template', { message_id: 'x' });
	assert.equal(result.error, true);
	assert.match(result.text, /HTTP 500\.$/);
});
await check('tracking follows pagination and truncates', async () => {
	const all = (await call(client, 'get_mailing_tracking', { mailing_id: 'm1' })).data;
	assert.deepEqual([all.recipients.length, all.summary.sent, all.truncated], [3, 3, false]);
	const some = (await call(client, 'get_mailing_tracking', { mailing_id: 'm1', max_recipients: 1 })).data;
	assert.deepEqual([some.recipients.length, some.truncated], [1, true]);
});
await check('get_mailing unwraps, cancel handles empty 204', async () => {
	assert.equal((await call(client, 'get_mailing', { mailing_id: 'm1' })).data.status, 'sent');
	assert.deepEqual((await call(client, 'cancel_mailing', { mailing_id: 'm1' })).data, { mailing_id: 'm1', cancelled: true });
});
await check('create_recipient_list sends size', async () => {
	const { data } = await call(client, 'create_recipient_list', { name: 'New', contacts: [contact, { ...contact, first_name: 'Ann' }] });
	assert.equal(data.size, 2);
});
await check('update_sender_profile sends only given fields; empty update refused', async () => {
	await call(client, 'update_sender_profile', { sender_profile_id: 's1', city: 'Mesa' });
	assert.deepEqual(seen.at(-1).body, { sender_profile: { city: 'Mesa' } });
	assert.match((await call(client, 'update_sender_profile', { sender_profile_id: 's1' })).text, /at least one field/);
});
await client.close();

const bad = await connect({ SIMPLYNOTED_API_KEY: 'wrong', SIMPLYNOTED_USER_ID: 'u1', SIMPLYNOTED_BASE_URL: baseUrl });
await check('bad key gives a credentials error', async () => {
	assert.match((await call(bad, 'list_handwriting_styles')).text, /rejected the API key or user ID \(HTTP 401\)/);
});
await bad.close();

const unset = await connect({ SIMPLYNOTED_BASE_URL: baseUrl });
await check('missing credentials are reported without any request', async () => {
	const before = seen.length;
	assert.match((await call(unset, 'list_mailings')).text, /not configured/);
	assert.equal(seen.length, before);
});
await unset.close();

mock.close();
console.log(`\n${passed} checks passed.`);
