#!/usr/bin/env node
/**
 * Fastmail inbox checker wrapper
 * Returns structured JSON output for use by Samwell
 * Usage: node fastmail-inbox-check.js [limit]
 */

const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));
const path = require('path');
const fs = require('fs');

const envPath = fs.existsSync(path.resolve(__dirname, '.env'))
  ? path.resolve(__dirname, '.env')
  : path.resolve(__dirname, 'fastmail-jmap', '.env');

require('dotenv').config({ path: envPath });

const TOKEN = process.env.FASTMAIL_JMAP_TOKEN;
const LIMIT = Number(process.argv[2] || 5);
const SESSION_URL = 'https://api.fastmail.com/jmap/session';

if (!TOKEN) {
  console.error(JSON.stringify({ error: 'FASTMAIL_JMAP_TOKEN missing in .env' }, null, 2));
  process.exit(1);
}

async function parseJsonResponse(res, stepLabel) {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();

  if (!res.ok) {
    throw new Error(`${stepLabel} failed: HTTP ${res.status}\n${text.slice(0, 400)}`);
  }

  if (!contentType.includes('application/json')) {
    throw new Error(
      `${stepLabel} returned non-JSON content-type (${contentType || 'unknown'}). ` +
      'This usually means the token is invalid, expired, or missing JMAP permissions.'
    );
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${stepLabel} returned invalid JSON. Response preview: ${text.slice(0, 220)}`);
  }
}

async function getSession() {
  const res = await fetch(SESSION_URL, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/json'
    }
  });

  return parseJsonResponse(res, 'JMAP session discovery');
}

async function jmapCall(apiUrl, methodCalls) {
  const res = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      using: ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
      methodCalls
    })
  });

  return parseJsonResponse(res, 'JMAP API call');
}

function formatFrom(from = []) {
  if (!Array.isArray(from) || from.length === 0) return '(unknown sender)';
  const sender = from[0] || {};
  return sender.name ? `${sender.name} <${sender.email || 'unknown'}>` : (sender.email || '(unknown sender)');
}

async function main() {
  try {
    const session = await getSession();
    const apiUrl = session.apiUrl;
    const accountId = session.primaryAccounts && session.primaryAccounts['urn:ietf:params:jmap:mail'];

    if (!apiUrl || !accountId) {
      throw new Error('Session response missing apiUrl or mail accountId.');
    }

    const inboxQuery = await jmapCall(apiUrl, [
      [
        'Mailbox/query',
        {
          accountId,
          filter: { role: 'inbox' },
          limit: 1
        },
        'm1'
      ]
    ]);

    const inboxResponse = inboxQuery.methodResponses.find((item) => item[0] === 'Mailbox/query');
    const inboxId = inboxResponse && inboxResponse[1] && inboxResponse[1].ids && inboxResponse[1].ids[0];

    if (!inboxId) {
      throw new Error('Could not find inbox mailbox ID.');
    }

    const data = await jmapCall(apiUrl, [
      [
        'Email/query',
        {
          accountId,
          filter: { inMailbox: inboxId },
          sort: [{ property: 'receivedAt', isAscending: false }],
          limit: LIMIT
        },
        'q1'
      ],
      [
        'Email/get',
        {
          accountId,
          '#ids': {
            resultOf: 'q1',
            name: 'Email/query',
            path: '/ids'
          },
          properties: ['id', 'subject', 'from', 'receivedAt', 'preview']
        },
        'g1'
      ]
    ]);

    const emailGet = data.methodResponses.find((item) => item[0] === 'Email/get');
    const list = (emailGet && emailGet[1] && emailGet[1].list) || [];

    const messages = list.map((email) => ({
      id: email.id,
      date: email.receivedAt || null,
      from: formatFrom(email.from),
      subject: email.subject || '(no subject)',
      preview: email.preview || null
    }));

    console.log(JSON.stringify({
      success: true,
      account: process.env.FASTMAIL_ACCOUNT || 'fastmail',
      messageCount: list.length,
      messages
    }, null, 2));
  } catch (err) {
    console.log(JSON.stringify({
      success: false,
      error: err.message || String(err)
    }, null, 2));
    process.exit(1);
  }
}

main();
