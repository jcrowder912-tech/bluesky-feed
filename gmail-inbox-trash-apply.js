#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const SAMWELL_HOME = process.env.SAMWELL_HOME || 'C:/Users/Jeff/Samwell-Home';

function loadGoogleApis() {
  try {
    return require('googleapis');
  } catch (_) {
    return require(path.join(SAMWELL_HOME, 'node_modules', 'googleapis'));
  }
}

const { google } = loadGoogleApis();

const ROOT = __dirname;
const LOCAL_CREDENTIALS_DIR = path.join(ROOT, 'credentials');
const FALLBACK_CREDENTIALS_DIR = path.join(SAMWELL_HOME, 'credentials');
const CREDENTIALS_DIR = fs.existsSync(LOCAL_CREDENTIALS_DIR)
  ? LOCAL_CREDENTIALS_DIR
  : FALLBACK_CREDENTIALS_DIR;
const TOKENS_PATH = path.join(CREDENTIALS_DIR, 'gmail.tokens.json');

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function findClientSecretsFile() {
  const explicit = path.join(
    CREDENTIALS_DIR,
    'client_secret_750835566891-bsflh5s9hfj3uuql6atughjkdlnj8o8u.apps.googleusercontent.com.json'
  );

  if (fs.existsSync(explicit)) {
    return explicit;
  }

  const files = fs.readdirSync(CREDENTIALS_DIR);
  const candidate = files.find((name) => name.startsWith('client_secret_') && name.endsWith('.json'));
  return candidate ? path.join(CREDENTIALS_DIR, candidate) : null;
}

function parseArgs(argv) {
  const opts = {
    query: 'category:promotions older_than:30d -in:trash -in:spam',
    max: 25,
    yes: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--query' || arg === '-q') {
      const value = argv[i + 1];
      if (!value) {
        throw new Error('Missing query value after --query');
      }
      opts.query = value;
      i += 1;
    } else if (arg === '--max') {
      const value = Number(argv[i + 1]);
      if (!Number.isFinite(value) || value < 1) {
        throw new Error('Invalid --max value. Example: --max 50');
      }
      opts.max = Math.floor(value);
      i += 1;
    } else if (arg === '--yes') {
      opts.yes = true;
    }
  }

  return opts;
}

function pickHeader(headers, name) {
  const found = (headers || []).find((h) => h.name && h.name.toLowerCase() === name.toLowerCase());
  return found ? found.value : '';
}

function askConfirmation(promptText) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question(promptText, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase() === 'yes');
    });
  });
}

async function getGmailClient() {
  if (!fs.existsSync(TOKENS_PATH)) {
    throw new Error('Missing credentials/gmail.tokens.json. Run: node workspace/gmail-auth.js');
  }

  const secretsPath = findClientSecretsFile();
  if (!secretsPath) {
    throw new Error('Missing OAuth client file in credentials/. Expected client_secret_*.json');
  }

  const secrets = readJson(secretsPath);
  const installed = secrets.installed;
  if (!installed || !installed.client_id || !installed.client_secret || !installed.redirect_uris?.length) {
    throw new Error('Invalid client secrets JSON format. Expected installed.client_id/client_secret/redirect_uris');
  }

  const tokens = readJson(TOKENS_PATH);
  const auth = new google.auth.OAuth2(installed.client_id, installed.client_secret, installed.redirect_uris[0]);
  auth.setCredentials(tokens);

  return google.gmail({ version: 'v1', auth });
}

async function previewMessages(gmail, query, max) {
  const listRes = await gmail.users.messages.list({
    userId: 'me',
    maxResults: max,
    q: query,
  });

  const estimate = listRes.data.resultSizeEstimate || 0;
  const messages = listRes.data.messages || [];

  console.log(`Query: ${query}`);
  console.log(`Total estimate: ${estimate}`);
  console.log(`Fetched for action: ${messages.length}`);

  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    const item = await gmail.users.messages.get({
      userId: 'me',
      id: m.id,
      format: 'metadata',
      metadataHeaders: ['From', 'Subject', 'Date'],
    });

    const headers = item.data.payload?.headers || [];
    const from = pickHeader(headers, 'From') || 'Unknown sender';
    const subject = pickHeader(headers, 'Subject') || '(No Subject)';
    const date = pickHeader(headers, 'Date') || 'Unknown date';

    console.log('');
    console.log(`${i + 1}. ${subject}`);
    console.log(`   From: ${from}`);
    console.log(`   Date: ${date}`);
    console.log(`   Message ID: ${m.id}`);
  }

  return messages;
}

async function moveToTrash(gmail, messages) {
  let moved = 0;
  const failures = [];

  for (const m of messages) {
    try {
      await gmail.users.messages.trash({ userId: 'me', id: m.id });
      moved += 1;
    } catch (err) {
      failures.push({
        id: m.id,
        error: err?.response?.data?.error?.message || err.message,
      });
    }
  }

  return { moved, failures };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const gmail = await getGmailClient();

  const messages = await previewMessages(gmail, opts.query, opts.max);
  if (messages.length === 0) {
    console.log('No matching messages. Nothing to trash.');
    return;
  }

  let confirmed = opts.yes;
  if (!confirmed) {
    console.log('');
    confirmed = await askConfirmation('Type yes to move these messages to Trash: ');
  }

  if (!confirmed) {
    console.log('Canceled. No messages were moved.');
    return;
  }

  const { moved, failures } = await moveToTrash(gmail, messages);
  console.log(`Moved to Trash: ${moved}`);
  if (failures.length) {
    console.log(`Failures: ${failures.length}`);
    for (const f of failures.slice(0, 10)) {
      console.log(` - ${f.id}: ${f.error}`);
    }
  }
}

main().catch((err) => {
  const message = err?.response?.data?.error?.message || err?.message || String(err);
  console.error(`Error: ${message}`);
  process.exit(1);
});
