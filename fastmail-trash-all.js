#!/usr/bin/env node
/**
 * fastmail-trash-all.js
 * Moves ALL messages in the Fastmail inbox to Trash.
 * Uses the same JMAP setup as samwell.js.
 * 
 * Usage:
 *   node fastmail-trash-all.js          # preview only
 *   node fastmail-trash-all.js --confirm
 */

const { readFileSync } = require('fs');
const { resolve } = require('path');

const ENV_PATH = resolve(__dirname, '.env');

// Load FASTMAIL_JMAP_TOKEN from .env
function loadEnv() {
  try {
    const content = readFileSync(ENV_PATH, 'utf8');
    const match = content.match(/FASTMAIL_JMAP_TOKEN\s*=\s*["']?([^"'\s]+)["']?/);
    if (match && match[1]) {
      return match[1];
    }
  } catch (e) {
    console.error('Could not read .env file');
  }
  return process.env.FASTMAIL_JMAP_TOKEN;
}

const TOKEN = loadEnv();

if (!TOKEN) {
  console.error('Error: FASTMAIL_JMAP_TOKEN not found in .env or environment.');
  console.error('Make sure C:\\Users\\Jeff\\.openclaw\\workspace\\.env contains FASTMAIL_JMAP_TOKEN=your_token');
  process.exit(1);
}

async function getSession() {
  const response = await fetch('https://api.fastmail.com/.well-known/jmap', {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
    },
  });
  const data = await response.json();
  if (data.apiUrl) API_URL = data.apiUrl;
  return data;
}

async function jmapCall(method, args = {}) {
  const payload = {
    using: ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
    methodCalls: [[method, { accountId: 'u75a64052', ...args }, '0']],
  };

  const response = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text();

  if (!response.ok) {
    throw new Error(`JMAP HTTP error ${response.status}: ${text}`);
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error('Invalid JSON from Fastmail: ' + text);
  }

  if (!data.methodResponses || !Array.isArray(data.methodResponses) || data.methodResponses.length === 0) {
    console.error('Raw response was:', text);
    throw new Error('Invalid JMAP response: no methodResponses array');
  }

  const first = data.methodResponses[0];
  const type = first[0];
  const result = first[1];

  if (type === 'error') {
    throw new Error(result?.description || result?.message || JSON.stringify(result));
  }
  return result;
}

async function main() {
  const confirm = process.argv.includes('--confirm');

  console.log('Fastmail Trash-All Tool');
  console.log('=======================');

  console.log('Discovering API endpoint...');
  await getSession();
  console.log('Using:', API_URL);

  console.log('Getting mailboxes...');
  const mailboxResult = await jmapCall('Mailbox/get', {
    properties: ['id', 'name', 'role'],
  });

  const mailboxes = mailboxResult.list || [];
  const inbox = mailboxes.find(m => m.role === 'inbox' || m.name.toLowerCase() === 'inbox');
  const trash = mailboxes.find(m => m.role === 'trash' || m.name.toLowerCase() === 'trash');

  if (!inbox) {
    console.error('Available mailboxes:', mailboxes);
    throw new Error('Could not find Inbox mailbox');
  }
  if (!trash) throw new Error('Could not find Trash mailbox');

  console.log(`Inbox : ${inbox.id} (${inbox.name || 'Inbox'})`);
  console.log(`Trash : ${trash.id} (${trash.name || 'Trash'})`);

  console.log('Querying inbox...');
  const queryResult = await jmapCall('Email/query', {
    filter: { inMailbox: inbox.id },
    limit: 1000,
  });

  const messageIds = queryResult.ids || [];
  console.log(`Messages in Inbox: ${messageIds.length}`);

  if (messageIds.length === 0) {
    console.log('Inbox is already empty.');
    return;
  }

  if (!confirm) {
    console.log('\nPreview only — no changes made.');
    console.log('Run with --confirm to trash all.');
    return;
  }

  console.log(`\nTrashing ${messageIds.length} messages...`);
  const update = messageIds.reduce((acc, id) => {
    acc[id] = { mailboxIds: { [trash.id]: true } };
    return acc;
  }, {});

  await jmapCall('Email/set', { update });

  console.log(`✅ Success — moved ${messageIds.length} messages to Trash.`);
}

main().catch(err => {
  console.error('Error:', err.message);
  process.exit(1);
});
