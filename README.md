# Simply Noted for Claude

Send real handwritten cards from Claude. This is a Claude Code plugin and MCP server for the [Simply Noted](https://simplynoted.com) API v2: ask Claude to mail a thank-you card, mail a whole list, or check whether cards were delivered.

> "Send a thank-you card to Nathan Smith at 123 Main St, Tempe AZ 85281 for coming to the open house."

Claude looks up your card designs and sender profiles, drafts the message, shows you exactly what will be mailed, and sends it only after you say yes.

Status: tested end to end against a mock of the API. It has not yet been run against a live Simply Noted account.

## Install in Claude Code

```bash
claude plugin marketplace add rickelmore44/simplynoted-mcp
```

```bash
claude plugin install simplynoted@simplynoted
```

Claude Code asks for two values and stores the API key in your system keychain:

- **Simply Noted API key**
- **Simply Noted user ID**

Both come from your Simply Noted account. Restart Claude Code, then try: *"List my Simply Noted card designs."*

## Use with Claude Desktop or any other MCP client

The server is a single file with no install step beyond Node.js 18+. Add it to your MCP client's configuration:

```json
{
  "mcpServers": {
    "simplynoted": {
      "command": "npx",
      "args": ["-y", "simplynoted-mcp"],
      "env": {
        "SIMPLYNOTED_API_KEY": "your-api-key",
        "SIMPLYNOTED_USER_ID": "your-user-id"
      }
    }
  }
}
```

(`npx simplynoted-mcp` works once the package is published to npm. Until then, clone this repository and use `"command": "node", "args": ["/path/to/simplynoted-mcp/dist/server.js"]`.)

## Tools

| Area | Tools |
|---|---|
| Cards | `send_card` |
| Mailings | `create_mailing`, `list_mailings`, `get_mailing`, `get_mailing_tracking`, `cancel_mailing` |
| Recipient lists | `create_recipient_list`, `get_recipient_list`, `list_recipient_lists` |
| Message templates | `create_message_template`, `update_message_template`, `get_message_template`, `list_message_templates` |
| Card designs | `create_card_design`, `get_card_design`, `list_card_designs` |
| Sender profiles | `create_sender_profile`, `update_sender_profile`, `delete_sender_profile`, `get_sender_profile`, `list_sender_profiles` |
| Other | `list_handwriting_styles` |

The plugin also adds a `send-handwritten-card` skill that teaches Claude the workflow: look up IDs, collect a full address, keep the message card-length, and confirm before anything is mailed.

## Safety

- `send_card` and `create_mailing` mail physical cards and charge your account. The tools tell Claude to confirm with you first, and Claude Code asks for your permission before each call. Do not put these two tools on an always-allow list.
- Read-only tools are marked as such, so you can allow them freely.
- The server talks only to `live.simplynoted.com`. Credentials are read from the environment and never logged.

## Development

```bash
npm install
```

```bash
npm test
```

`npm test` bundles `src/` into `dist/server.js` and runs a real MCP client against it with a mock Simply Noted API. `dist/server.js` is committed on purpose: the plugin runs it directly, so installing needs no build.

Test the plugin locally without publishing:

```bash
claude --plugin-dir .
```

## Known gaps

- List tools for cards, sender profiles, message templates and lists read `GET /assets`, the one endpoint with a documented response shape.
- No tools for QR scans, sub users or payments.
- The API has no webhooks, so there are no push notifications for delivery; ask Claude to check tracking.

## License

MIT

## Hosted connector (for claude.ai)

`hosted/` is the same 22 tools served as a remote MCP server, so people can add Simply Noted in claude.ai without installing anything. The Claude Code plugin and the npm package do not use it.

- **Sign-in:** OAuth 2.1 with PKCE and dynamic client registration. Simply Noted has no OAuth of its own, so the sign-in page asks for the user's Simply Noted user ID and API key once, checks them with Simply Noted, and stores them encrypted (AES-256-GCM). Claude only ever holds an opaque token.
- **Transport:** Streamable HTTP at `/mcp`, stateless.
- **Storage:** one SQLite file (`node:sqlite`, so Node 22 or newer). Tokens and codes are stored as hashes. Disconnecting in Claude deletes the stored key.
- **Pages:** `/` (how to connect, example prompts), `/privacy`, `/healthz`.

Run it locally:

```bash
PUBLIC_URL=http://localhost:3000 ENCRYPTION_KEY=$(openssl rand -hex 32) npm run start:hosted
```

| Variable | Meaning |
| --- | --- |
| `PUBLIC_URL` | The https address the service is reached at, no trailing slash. Required, except on Render where the service's own address is used when it is unset. |
| `ENCRYPTION_KEY` | At least 32 characters. Changing it makes every stored key unreadable, so everyone must connect again. Required. |
| `DATABASE_PATH` | SQLite file, default `./hosted.db`. Put it on a persistent disk. |
| `PORT` | Default `3000`. |
| `SUPPORT_EMAIL` | Shown on the pages, default `support@simplynoted.com`. |

`render.yaml` deploys it on Render. `node test/hosted.mjs` runs the sign-in and tool-call checks against a mock Simply Noted API (also part of `npm test`).

Not yet verified: a real connection from claude.ai, and a run against the live Simply Noted API.
