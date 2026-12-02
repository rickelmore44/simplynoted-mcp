#!/usr/bin/env node
// Entry point: runs the Simply Noted MCP server over stdio.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { buildServer } from './server.js';

// stdout carries the protocol; anything human-readable goes to stderr.
if (!process.env.SIMPLYNOTED_API_KEY || !process.env.SIMPLYNOTED_USER_ID) {
	console.error('simplynoted-mcp: SIMPLYNOTED_API_KEY and SIMPLYNOTED_USER_ID are not set; tools will report this until they are.');
}
await buildServer().connect(new StdioServerTransport());
