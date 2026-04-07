// Fastmail JMAP API tool (Node.js)
// Usage: node fastmail-jmap.js <command>
// Commands: list-inbox

const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));
require('dotenv').config({ path: __dirname + '/.env' });

const TOKEN = process.env.FASTMAIL_JMAP_TOKEN;
const SESSION_URL = 'https://api.fastmail.com/jmap/session';

if (!TOKEN) {
  console.error('FASTMAIL_JMAP_TOKEN missing in .env');
  process.exit(1);
}

async function parseJsonResponse(response, stepLabel) {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${stepLabel} failed: HTTP ${response.status}\n${text.slice(0, 400)}`);
  }
  if (!contentType.includes('application/json')) {
    throw new Error(`${stepLabel} returned non-JSON content (${contentType || 'unknown'})`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${stepLabel} returned invalid JSON`);
  }
}

async function getSession() {
  const response = await fetch(SESSION_URL, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/json'
    }
  });

  const session = await parseJsonResponse(response, 'JMAP session discovery');
  const apiUrl = session.apiUrl;
  const accountId = session.primaryAccounts && session.primaryAccounts['urn:ietf:params:jmap:mail'];
  if (!apiUrl || !accountId) {
    throw new Error('Session response missing apiUrl or mail accountId');
  }

  return { apiUrl, accountId };
}

async function jmapRequest(apiUrl, method, params) {
  const requestBody = JSON.stringify({
    using: ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
    methodCalls: [[method, params, 'a']]
  });

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: requestBody
  });

  const data = await parseJsonResponse(response, `JMAP ${method}`);
  const [name, payload] = data.methodResponses[0] || [];
  if (typeof name === 'string' && name.endsWith('/error')) {
    throw new Error(`${method} returned error: ${JSON.stringify(payload)}`);
  }
  return payload;
}

async function listInbox(limit = 5) {
  const { apiUrl, accountId } = await getSession();
  const inboxMailbox = await jmapRequest(apiUrl, 'Mailbox/query', {
    accountId,
    filter: { role: 'inbox' },
    limit: 1
  });

  const inboxId = inboxMailbox && inboxMailbox.ids && inboxMailbox.ids[0];
  if (!inboxId) throw new Error('Inbox mailbox not found');

  const query = await jmapRequest(apiUrl, 'Email/query', {
    accountId,
    filter: { inMailbox: inboxId },
    sort: [{ property: 'receivedAt', isAscending: false }],
    limit
  });

  const ids = query.ids || [];
  if (!ids.length) {
    return [];
  }

  const emails = await jmapRequest(apiUrl, 'Email/get', {
    accountId,
    ids,
    properties: ['id', 'subject', 'from', 'receivedAt', 'preview']
  });

  return emails.list || [];
}

(async () => {
  try {
    const command = process.argv[2] || 'list-inbox';
    if (command !== 'list-inbox') {
      throw new Error(`Unsupported command: ${command}`);
    }

    const limit = Number(process.argv[3] || 5);
    const emails = await listInbox(limit);
    console.log(JSON.stringify({ success: true, count: emails.length, emails }, null, 2));
  } catch (error) {
    console.error(JSON.stringify({ success: false, error: error.message || String(error) }, null, 2));
    process.exit(1);
  }
})();
