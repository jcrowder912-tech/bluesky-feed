// Fastmail JMAP inbox fetcher
// Usage: node fastmail-inbox.js

const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));
require('dotenv').config({ path: __dirname + '/.env' });

const TOKEN = process.env.FASTMAIL_JMAP_TOKEN;
const LIMIT = Number(process.env.FASTMAIL_INBOX_LIMIT || 5);
const SESSION_URL = 'https://api.fastmail.com/jmap/session';

if (!TOKEN) {
  console.error('FASTMAIL_JMAP_TOKEN missing in .env');
  process.exit(1);
}

function maskToken(token) {
  return token.length <= 8 ? '********' : `${token.slice(0, 8)}...`;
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
      `This usually means the token is invalid/expired or missing JMAP permissions. ` +
      `Response preview: ${text.slice(0, 220)}`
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
  console.log('Using token:', maskToken(TOKEN));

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

  if (list.length === 0) {
    console.log('No inbox messages found.');
    return;
  }

  console.log(`Latest ${list.length} inbox messages:`);
  for (const email of list) {
    console.log('-'.repeat(72));
    console.log(`ID: ${email.id}`);
    console.log(`Date: ${email.receivedAt || '(unknown date)'}`);
    console.log(`From: ${formatFrom(email.from)}`);
    console.log(`Subject: ${email.subject || '(no subject)'}`);
    if (email.preview) {
      console.log(`Preview: ${email.preview}`);
    }
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
