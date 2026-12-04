// Tool definitions for the Simply Noted MCP server.
import { z } from 'zod';
import { compact } from './api.js';

const MERGE_TAGS =
	'Supports merge tags: {{greeting}} (recipient first names), {{sender_first_name}}, and {{custom_1}} to {{custom_4}}.';
const REAL_MAIL =
	'This mails REAL physical cards and charges the Simply Noted account. Before calling, show the user the recipient(s), card design, sender and exact message, and get their explicit go-ahead.';

const id = (what) => z.string().min(1).describe(`${what} ID (a UUID). Get it from the matching list tool; never guess.`);

const contact = (addressRequired) => {
	const address = (label) => (addressRequired ? z.string().min(1).describe(label) : z.string().optional().describe(label));
	return z.object({
		first_name: z.string().min(1).describe('First name'),
		last_name: z.string().optional().describe('Last name'),
		street_1: address('Street address'),
		street_2: z.string().optional().describe('Apartment, suite, etc.'),
		city: address('City'),
		state: address('Two-letter US state code, e.g. AZ'),
		zipcode: address('ZIP code'),
		email: z.string().optional(),
		phone: z.string().optional(),
		second_first_name: z.string().optional().describe('Second recipient in the household, e.g. a spouse; included in {{greeting}}'),
		second_last_name: z.string().optional(),
		custom_1: z.string().optional().describe('Value for the {{custom_1}} merge tag'),
		custom_2: z.string().optional().describe('Value for the {{custom_2}} merge tag'),
		custom_3: z.string().optional().describe('Value for the {{custom_3}} merge tag'),
		custom_4: z.string().optional().describe('Value for the {{custom_4}} merge tag'),
	});
};

const senderFields = (required) => {
	const text = (label) => (required ? z.string().min(1).describe(label) : z.string().optional().describe(label));
	return {
		first_name: text('Signer first name'),
		last_name: text('Signer last name'),
		handwriting_style_id: (required ? z.number().int() : z.number().int().optional()).describe('From list_handwriting_styles'),
		street_1: text('Return address street'),
		street_2: z.string().optional(),
		city: text('Return address city'),
		state_code: text('Two-letter US state code, e.g. AZ'),
		zipcode: text('Return address ZIP code'),
		email: z.string().optional(),
		phone: z.string().optional(),
	};
};

const limit = z.number().int().min(1).max(500).optional().describe('Maximum items to return (default 50)');
const take = (items, max = 50) => {
	const list = Array.isArray(items) ? items : [];
	return { count: list.length, returned: Math.min(list.length, max), items: list.slice(0, max) };
};

const READ = { readOnlyHint: true, openWorldHint: true };
// Every tool that changes the account is marked destructive, including the ones that only add records:
// Anthropic's connector review asks for it, and it makes Claude ask before mailing a card or spending money.
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

const assetsTool = (name, title, key, what) => ({
	name,
	title,
	description: `List the account's ${what}. Use the returned id values in other tools.`,
	annotations: READ,
	input: { limit },
	run: async (api, args) => take((await api.get('/assets')).assets?.[key], args.limit),
});

async function tracking(api, mailingId, maxContacts) {
	const contacts = [];
	let summary;
	let page = 1;
	let pages = 1;
	do {
		const body = await api.get(`/mailings/${encodeURIComponent(mailingId)}/tracking`, { page });
		summary ??= body.summary;
		contacts.push(...(body.contacts ?? []));
		pages = Number(body.pagination?.pages ?? 1);
		page += 1;
	} while (page <= pages && contacts.length < maxContacts && page <= 50);
	return { mailing_id: mailingId, summary, recipients: contacts.slice(0, maxContacts), truncated: contacts.length > maxContacts || page <= pages };
}

export const tools = [
	// ---- lookups
	{
		name: 'list_handwriting_styles',
		title: 'List handwriting styles',
		description: 'List the handwriting styles available for sender profiles. Also the quickest way to check that the Simply Noted connection works.',
		annotations: READ,
		input: {},
		run: async (api) => take((await api.get('/handwriting_styles')).handwriting_styles, 500),
	},
	assetsTool('list_card_designs', 'List card designs', 'cards', 'card designs (the printed artwork)'),
	assetsTool('list_sender_profiles', 'List sender profiles', 'sender_profiles', 'sender profiles (signer, return address and handwriting style)'),
	assetsTool('list_message_templates', 'List message templates', 'messages', 'saved message templates'),
	assetsTool('list_recipient_lists', 'List recipient lists', 'lists', 'recipient lists'),

	// ---- single card
	{
		name: 'send_card',
		title: 'Send a handwritten card',
		description: `Send one real handwritten card to one recipient. ${REAL_MAIL} Provide either message_body or message_id, not both. If Simply Noted answers that the card PDF is not ready, that card design is still processing: pick another or retry later.`,
		annotations: WRITE,
		input: {
			card_id: id('Card design'),
			sender_profile_id: id('Sender profile'),
			message_body: z.string().optional().describe(`The text to handwrite. ${MERGE_TAGS}`),
			message_id: z.string().optional().describe('ID of a saved message template to use instead of message_body'),
			// No email here: Simply Noted's order endpoint hangs for 60 seconds when contact.email is present (seen 2026-12-04).
			contact: contact(true).omit({ email: true }).describe('The recipient and their mailing address'),
			name: z.string().optional().describe('Internal name for this send; must be unique in the account. Generated if omitted.'),
			qr_override_url: z.string().url().optional().describe('Point the QR code on this card at a different https:// URL'),
		},
		run: async (api, args) => {
			if (Boolean(args.message_body) === Boolean(args.message_id)) throw new Error('Provide exactly one of message_body or message_id.');
			const name = args.name || `Claude - ${args.contact.first_name} - ${new Date().toISOString().replace('T', ' ').replace('Z', '')}`;
			const { email: _dropped, ...recipient } = args.contact;
			return api.post('/single_card_mailings', { single_card_mailing: compact({ ...args, contact: recipient, name }) });
		},
	},

	// ---- mailings
	{
		name: 'list_mailings',
		title: 'List mailings',
		description: 'List mailings (bulk mailings and single-card sends) with their status.',
		annotations: READ,
		input: { limit },
		run: async (api, args) => take((await api.get('/mailings')).mailings, args.limit),
	},
	{
		name: 'get_mailing',
		title: 'Get a mailing',
		description: 'Get one mailing and its status, card design and preview URLs.',
		annotations: READ,
		input: { mailing_id: id('Mailing') },
		run: async (api, args) => {
			const body = await api.get(`/mailings/${encodeURIComponent(args.mailing_id)}`);
			return body.mailing ?? body;
		},
	},
	{
		name: 'get_mailing_tracking',
		title: 'Get mailing tracking',
		description: 'Get delivery tracking for a mailing: a summary (sent, in transit, delivered, failed) plus the status of each recipient.',
		annotations: READ,
		input: {
			mailing_id: id('Mailing'),
			max_recipients: z.number().int().min(0).max(2000).optional().describe('Maximum recipients to return (default 100; 0 for the summary only)'),
		},
		run: async (api, args) => tracking(api, args.mailing_id, args.max_recipients ?? 100),
	},
	{
		name: 'create_mailing',
		title: 'Create a mailing',
		description: `Create a mailing that sends a card to everyone on one or more recipient lists. ${REAL_MAIL} A newly created list needs about 60 seconds of processing before it can be mailed.`,
		annotations: WRITE,
		input: {
			name: z.string().min(1).describe('Mailing name; must be unique in the account'),
			card_id: id('Card design'),
			message_id: id('Message template'),
			sender_profile_id: id('Sender profile'),
			list_ids: z.array(z.string().min(1)).min(1).describe('IDs of the recipient lists to mail'),
			campaign_name: z.string().optional(),
		},
		run: async (api, args) => {
			const body = await api.post('/mailings', { mailing: compact(args) });
			return body.mailing ?? body;
		},
	},
	{
		name: 'cancel_mailing',
		title: 'Cancel a mailing',
		description: 'Cancel a mailing that has not gone to production yet. This cannot be undone; confirm with the user first.',
		annotations: WRITE,
		input: { mailing_id: id('Mailing') },
		run: async (api, args) => {
			await api.delete(`/mailings/${encodeURIComponent(args.mailing_id)}`);
			return { mailing_id: args.mailing_id, cancelled: true };
		},
	},

	// ---- lists
	{
		name: 'create_recipient_list',
		title: 'Create a recipient list',
		description: 'Create a list of recipients to use in a mailing. Creating a list does not send anything. The response reports which contacts were accepted or rejected (for example for a bad address).',
		annotations: WRITE,
		input: {
			name: z.string().min(1).describe('List name'),
			contacts: z.array(contact(true)).min(1).describe('The recipients. If the message uses custom merge tags, every recipient needs a value.'),
		},
		run: async (api, args) => {
			const contacts = compact(args.contacts);
			const body = await api.post('/lists', { list: { name: args.name, size: contacts.length, contacts } });
			return body.list ?? body;
		},
	},
	{
		name: 'get_recipient_list',
		title: 'Get a recipient list',
		description: 'Get one recipient list, including its size and processing status.',
		annotations: READ,
		input: { list_id: id('List') },
		run: async (api, args) => {
			const body = await api.get(`/lists/${encodeURIComponent(args.list_id)}`);
			return body.list ?? body;
		},
	},

	// ---- message templates
	{
		name: 'get_message_template',
		title: 'Get a message template',
		description: 'Get one saved message template with its full text.',
		annotations: READ,
		input: { message_id: id('Message template') },
		run: async (api, args) => api.get(`/messages/${encodeURIComponent(args.message_id)}`),
	},
	{
		name: 'create_message_template',
		title: 'Create a message template',
		description: `Save a reusable message template. ${MERGE_TAGS}`,
		annotations: WRITE,
		input: { name: z.string().min(1), body: z.string().min(1).describe('The text to handwrite') },
		run: async (api, args) => api.post('/messages', { message: args }),
	},
	{
		name: 'update_message_template',
		title: 'Update a message template',
		description: `Change the name or text of a saved message template. Mailings that use this template later will get the new text. ${MERGE_TAGS}`,
		annotations: WRITE,
		input: { message_id: id('Message template'), name: z.string().optional(), body: z.string().optional() },
		run: async (api, { message_id, ...fields }) => {
			const message = compact(fields);
			if (!Object.keys(message).length) throw new Error('Provide name and/or body to update.');
			return api.patch(`/messages/${encodeURIComponent(message_id)}`, { message });
		},
	},

	// ---- card designs
	{
		name: 'get_card_design',
		title: 'Get a card design',
		description: 'Get one card design with its preview URLs.',
		annotations: READ,
		input: { card_id: id('Card design') },
		run: async (api, args) => {
			const body = await api.get(`/cards/${encodeURIComponent(args.card_id)}`);
			return body.card ?? body;
		},
	},
	{
		name: 'create_card_design',
		title: 'Create a card design',
		description: 'Create a card design from publicly accessible image URLs. The design needs a short while to process before it can be sent.',
		annotations: WRITE,
		input: {
			name: z.string().min(1),
			orientation: z.enum(['landscape', 'portrait']).default('landscape'),
			front: z.object({
				image_url: z.string().url().describe('Publicly accessible image URL'),
				full_bleed: z.boolean().optional().describe('Whether the image runs to the card edge (default true)'),
				image_zoom: z.number().optional(),
			}),
			back: z
				.object({
					image_url: z.string().url().optional(),
					full_bleed: z.boolean().optional(),
					image_zoom: z.number().optional(),
					qr_code_url: z.string().url().optional().describe('Prints a trackable QR code on the back'),
					qr_code_cta: z.string().optional().describe('Text next to the QR code, e.g. "Scan here to learn more"'),
					cta_font: z.enum(['Anton', 'Lobster', 'Oswald', 'Pacifico', 'Roboto']).optional(),
				})
				.optional(),
			is_blank: z.boolean().optional().describe('Whether the front is a blank card'),
		},
		run: async (api, args) => api.post('/cards', { card: compact({ ...args, front: { full_bleed: true, ...args.front } }) }),
	},

	// ---- sender profiles
	{
		name: 'get_sender_profile',
		title: 'Get a sender profile',
		description: 'Get one sender profile.',
		annotations: READ,
		input: { sender_profile_id: id('Sender profile') },
		run: async (api, args) => {
			const body = await api.get(`/sender_profiles/${encodeURIComponent(args.sender_profile_id)}`);
			return body.sender_profile ?? body;
		},
	},
	{
		name: 'create_sender_profile',
		title: 'Create a sender profile',
		description: 'Create a sender profile: who cards are from, the return address and the handwriting style.',
		annotations: WRITE,
		input: senderFields(true),
		run: async (api, args) => {
			const body = await api.post('/sender_profiles', { sender_profile: compact(args) });
			return body.sender_profile ?? body;
		},
	},
	{
		name: 'update_sender_profile',
		title: 'Update a sender profile',
		description: 'Update fields of a sender profile. Only the fields you pass are changed. If Simply Noted rejects a partial update with HTTP 422, read the profile with get_sender_profile and resend every field.',
		annotations: WRITE,
		input: { sender_profile_id: id('Sender profile'), ...senderFields(false) },
		run: async (api, { sender_profile_id, ...fields }) => {
			const sender_profile = compact(fields);
			if (!Object.keys(sender_profile).length) throw new Error('Provide at least one field to update.');
			const body = await api.patch(`/sender_profiles/${encodeURIComponent(sender_profile_id)}`, { sender_profile });
			return body.sender_profile ?? body;
		},
	},
	{
		name: 'delete_sender_profile',
		title: 'Delete a sender profile',
		description: 'Permanently delete a sender profile. This cannot be undone; confirm with the user first.',
		annotations: WRITE,
		input: { sender_profile_id: id('Sender profile') },
		run: async (api, args) => {
			await api.delete(`/sender_profiles/${encodeURIComponent(args.sender_profile_id)}`);
			return { sender_profile_id: args.sender_profile_id, deleted: true };
		},
	},
];
