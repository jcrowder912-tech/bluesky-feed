#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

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
    }
  }

  return opts;
}

function pickHeader(headers, name) {
  const found = (headers || []).find((h) => h.name && h.name.toLowerCase() === name.toLowerCase());
  return found ? found.value : '';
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

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const gmail = await getGmailClient();

  const listRes = await gmail.users.messages.list({
    userId: 'me',
    maxResults: opts.max,
    q: opts.query,
  });

  const estimate = listRes.data.resultSizeEstimate || 0;
  const messages = listRes.data.messages || [];

  console.log('Preview only. No messages were deleted.');
  console.log(`Query: ${opts.query}`);
  console.log(`Total estimate: ${estimate}`);
  console.log(`Fetched: ${messages.length}`);

  if (!messages.length) {
    return;
  }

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
    const snippet = (item.data.snippet || '').replace(/\s+/g, ' ').trim();

    console.log('');
    console.log(`${i + 1}. ${subject}`);
    console.log(`   From: ${from}`);
    console.log(`   Date: ${date}`);
    console.log(`   Message ID: ${m.id}`);
    console.log(`   Snippet: ${snippet}`);
  }
}

main().catch((err) => {
  const message = err?.response?.data?.error?.message || err?.message || String(err);
  console.error(`Error: ${message}`);
  process.exit(1);
});
