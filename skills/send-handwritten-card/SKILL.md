---
name: send-handwritten-card
description: Send a real handwritten card or a bulk mailing through Simply Noted, or check on delivery. Use when the user wants to mail a thank-you note, birthday card, follow-up card or any handwritten card, mail a list of people, or asks whether cards were delivered.
---

# Sending handwritten cards with Simply Noted

Cards are physical mail. Every send costs money and cannot be recalled once it is in production, so nothing is sent without the user's explicit yes.

## One card

1. Look up what the account has: `list_card_designs`, `list_sender_profiles`, and `list_message_templates` if the user mentioned a saved message. Never invent an ID.
2. If the user did not say which card design or sender to use and there is more than one, ask. With exactly one, use it and say so.
3. Get the full mailing address: first name, street, city, two-letter state, ZIP. Ask for anything missing; do not guess addresses.
4. Draft the message. Handwritten cards are short: aim for 40 to 90 words, warm and specific, no emoji, no markdown. Merge tags available: `{{greeting}}`, `{{sender_first_name}}`, `{{custom_1}}` to `{{custom_4}}`.
5. Show the user the recipient and address, card design, sender and exact message, and ask for a go-ahead.
6. On yes, call `send_card` once. Report the mailing ID. If the call fails, do not retry blindly: a timeout may still have sent the card, so check `list_mailings` first.

If Simply Noted says the card PDF is not ready, that design is still processing; offer another design or wait.

## Many cards

1. `create_recipient_list` with the contacts. Report any rejected contacts and why.
2. The message must be a saved template: reuse one or `create_message_template`.
3. Wait about a minute for the list to process (`get_recipient_list` shows status).
4. Confirm with the user: list name and size, card design, sender, message text.
5. On yes, `create_mailing`.

## Delivery

`get_mailing_tracking` gives counts (sent, in transit, delivered, failed) and each recipient's status. `cancel_mailing` works only before production and cannot be undone.
