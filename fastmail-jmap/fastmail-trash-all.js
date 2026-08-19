// Fastmail JMAP: Preview + move ALL emails from Inbox to Trash
// Usage: 
//   node fastmail-trash-all.js          → preview only
//   node fastmail-trash-all.js --confirm → actually move

const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));
require('dotenv').config({ path: __dirname + '/.env' });

const TOKEN = process.env.FASTMAIL_JMAP_TOKEN;
const SESSION_URL = 'https://api.fastmail.com/jmap/session';

if (!TOKEN) {
  console.error('FASTMAIL_JMAP_TOKEN missing in .env');
  process.exit(1);
}

const CONFIRM = process.argv.includes('--confirm');

async function parseJsonResponse(response, stepLabel) {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${stepLabel} failed: HTTP ${response.status}\n${text.slice(0, 400)}`);
  }
  if (!contentType.includes('application/json')) {
    throw new Error(`${stepLabel} returned non-JSON content`);
  }
  return JSON.parse(text);
}

async function getSession() {
  const response = await fetch(SESSION_URL, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/json'
    }
  });

  const session = await parseJsonResponse(response, 'JMAP session');
  const apiUrl = session.apiUrl;
  const accountId = session.primaryAccounts?.['urn:ietf:params:jmap:mail'];
  if (!apiUrl || !accountId) throw new Error('Missing apiUrl or accountId');
  return { apiUrl, accountId };
}

async function jmapRequest(apiUrl, method, params) {
  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      using: ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
      methodCalls: [[method, params, 'a']]
    })
  });

  const data = await parseJsonResponse(response, `JMAP ${method}`);
  const [name, payload] = data.methodResponses[0] || [];
  if (name?.endsWith('/error')) throw new Error(`${method} error: ${JSON.stringify(payload)}`);
  return payload;
}

async function getMailboxId(apiUrl, accountId, role) {
  const res = await jmapRequest(apiUrl, 'Mailbox/query', {
    accountId,
    filter: { role },
    limit: 1
  });
  return res.ids?.[0];
}

(async () => {
  try {
    const { apiUrl, accountId } = await getSession();
    const inboxId = await getMailboxId(apiUrl, accountId, 'inbox');
    const trashId = await getMailboxId(apiUrl, accountId, 'trash');

    if (!inboxId || !trashId) throw new Error('Could not find inbox or trash mailbox');

    // Get all email IDs in Inbox
    const query = await jmapRequest(apiUrl, 'Email/query', {
      accountId,
      filter: { inMailbox: inboxId },
      sort: [{ property: 'receivedAt', isAscending: false }],
      limit: 999
    });

    const emailIds = query.ids || [];
    console.log(`Found ${emailIds.length} email(s) in Inbox.`);

    if (emailIds.length === 0) {
      console.log('Inbox is already empty.');
      return;
    }

    if (!CONFIRM) {
      console.log('\nThis is a PREVIEW. Run with --confirm to move ALL of them to Trash.');
      console.log('First 5 subjects:');
      const sample = await jmapRequest(apiUrl, 'Email/get', {
        accountId,
        ids: emailIds.slice(0, 5),
        properties: ['subject', 'from']
      });
      sample.list?.forEach(e => {
        console.log(` - ${e.from?.[0]?.name || e.from?.[0]?.email || 'Unknown'}: ${e.subject || '(no subject)'}`);
      });
      console.log('\nRun: node fastmail-trash-all.js --confirm');
      return;
    }

    // === CONFIRMED - MOVE TO TRASH ===
    console.log(`Moving ${emailIds.length} email(s) to Trash...`);

    const update = {};
    for (const id of emailIds) {
      update[id] = {
        [`mailboxIds/${inboxId}`]: null,
        [`mailboxIds/${trashId}`]: true
      };
    }

    const result = await jmapRequest(apiUrl, 'Email/set', { accountId, update });
    const moved = result.updated ? Object.keys(result.updated).length : 0;
    const failed = result.notUpdated ? Object.keys(result.notUpdated).length : 0;

    console.log(JSON.stringify({
      success: true,
      moved,
      failed,
      total: emailIds.length
    }, null, 2));

  } catch (error) {
    console.error(JSON.stringify({ success: false, error: error.message || String(error) }, null, 2));
    process.exit(1);
  }
})();
