// Fastmail JMAP: Move Cars & Bids emails from Inbox to Trash
// Usage: node fastmail-trash-carsandbids.js

const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));
require('dotenv').config({ path: __dirname + '/.env' });

const TOKEN = process.env.FASTMAIL_JMAP_TOKEN;
const SESSION_URL = 'https://api.fastmail.com/jmap/session';

if (!TOKEN) {
  console.error(JSON.stringify({ success: false, error: 'FASTMAIL_JMAP_TOKEN missing in .env' }, null, 2));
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
  if (typeof name === 'string' && name.endsWith('/error')) {
    throw new Error(`${method} returned error: ${JSON.stringify(payload)}`);
  }
  return payload;
}

async function getMailboxId(apiUrl, accountId, role) {
  const mailboxQuery = await jmapRequest(apiUrl, 'Mailbox/query', {
    accountId,
    filter: { role },
    limit: 1
  });
  return mailboxQuery.ids && mailboxQuery.ids[0];
}

async function findCarsAndBidsEmails(apiUrl, accountId, inboxId) {
  const filter = {
    operator: 'AND',
    conditions: [
      { inMailbox: inboxId },
      {
        operator: 'OR',
        conditions: [
          { from: 'carsandbids.com' },
          { from: 'no-reply@carsandbids.com' },
          { subject: 'Cars and Bids' },
          { subject: 'carsandbids' }
        ]
      }
    ]
  };

  const query = await jmapRequest(apiUrl, 'Email/query', {
    accountId,
    filter,
    sort: [{ property: 'receivedAt', isAscending: false }],
    limit: 100
  });

  return query.ids || [];
}

async function moveEmailsToTrash(apiUrl, accountId, emailIds, inboxId, trashId) {
  if (!emailIds.length) {
    return { updated: 0, failed: 0 };
  }

  const update = {};
  for (const id of emailIds) {
    update[id] = {
      [`mailboxIds/${inboxId}`]: null,
      [`mailboxIds/${trashId}`]: true
    };
  }

  const result = await jmapRequest(apiUrl, 'Email/set', { accountId, update });
  return {
    updated: result.updated ? Object.keys(result.updated).length : 0,
    failed: result.notUpdated ? Object.keys(result.notUpdated).length : 0,
    failures: result.notUpdated || {}
  };
}

(async () => {
  try {
    const { apiUrl, accountId } = await getSession();
    const inboxId = await getMailboxId(apiUrl, accountId, 'inbox');
    const trashId = await getMailboxId(apiUrl, accountId, 'trash');

    if (!inboxId || !trashId) {
      throw new Error('Unable to resolve inbox or trash mailbox ID');
    }

    const emailIds = await findCarsAndBidsEmails(apiUrl, accountId, inboxId);
    const result = await moveEmailsToTrash(apiUrl, accountId, emailIds, inboxId, trashId);

    console.log(JSON.stringify({
      success: true,
      matched: emailIds.length,
      moved: result.updated,
      failed: result.failed,
      failures: result.failures
    }, null, 2));
  } catch (error) {
    console.error(JSON.stringify({ success: false, error: error.message || String(error) }, null, 2));
    process.exit(1);
  }
})();
