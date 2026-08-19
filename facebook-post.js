// facebook-post.js
// Post to a Facebook Page via the Graph API
//
// Prerequisites:
//   1. Run facebook-oauth.js to authorize and save tokens
//   2. Ensure your app has pages_manage_posts permission
//
// Usage:
//   node facebook-post.js "Your post text"
//   node facebook-post.js "Your post text" --page <page-id>

'use strict';

const https = require('https');
const fs    = require('fs');
const path  = require('path');
const qs    = require('querystring');

const CREDS_DIR   = 'C:/Users/Jeff/Samwell-Home/credentials';
const CREDS_FILE  = path.join(CREDS_DIR, 'facebook.json');
const TOKENS_FILE = path.join(CREDS_DIR, 'facebook.tokens.json');

const GRAPH_VER = 'v21.0';

// ── helpers ──────────────────────────────────────────────────────────────────

function loadTokens() {
  if (!fs.existsSync(TOKENS_FILE)) {
    throw new Error(`No Facebook tokens. Run: node facebook-oauth.js\n  (expected: ${TOKENS_FILE})`);
  }
  const tokens = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
  if (!tokens.user_access_token && (!tokens.pages || !tokens.pages.length)) {
    throw new Error('facebook.tokens.json missing tokens. Re-run facebook-oauth.js.');
  }
  if (tokens.obtained_at && tokens.expires_in) {
    const age = (Date.now() - new Date(tokens.obtained_at).getTime()) / 1000;
    if (age > tokens.expires_in) {
      console.warn('\nWarning: Facebook user token may be expired. Re-run facebook-oauth.js.\n');
    }
  }
  return tokens;
}

function getPageToken(tokens, pageId) {
  if (!tokens.pages || !tokens.pages.length) {
    throw new Error('No pages stored in tokens file. Re-run facebook-oauth.js.');
  }
  if (pageId) {
    const page = tokens.pages.find(p => p.id === String(pageId));
    if (!page) throw new Error(`Page ${pageId} not found in stored tokens. Re-run facebook-oauth.js or use an id from: node facebook-oauth.js pages`);
    return page;
  }
  // Default to first page
  return tokens.pages[0];
}

function graphPost(pageId, pageToken, message) {
  return new Promise((resolve, reject) => {
    const body    = qs.stringify({ message, access_token: pageToken });
    const options = {
      hostname: 'graph.facebook.com',
      path:     `/${GRAPH_VER}/${pageId}/feed`,
      method:   'POST',
      headers:  {
        'Content-Type':   'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
        'Accept':         'application/json'
      }
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ── main ──────────────────────────────────────────────────────────────────────

async function main() {
  const args    = process.argv.slice(2);
  const pageIdx = args.indexOf('--page');
  let pageId    = null;
  let textArgs  = args;

  if (pageIdx !== -1) {
    pageId   = args[pageIdx + 1];
    textArgs = args.filter((_, i) => i !== pageIdx && i !== pageIdx + 1);
  }

  const text = textArgs.join(' ').trim();
  if (!text) {
    console.error('Usage: node facebook-post.js "Your post text" [--page <page-id>]');
    process.exit(1);
  }

  let tokens, page;
  try {
    tokens = loadTokens();
    page   = getPageToken(tokens, pageId);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  console.log(`Posting to page: ${page.name} (${page.id})...`);

  const result = await graphPost(page.id, page.access_token, text);

  if (result.status !== 200 || !result.body.id) {
    const msg = result.body?.error?.message || result.body?.error || JSON.stringify(result.body);
    if (/token/i.test(msg)) {
      console.error('Auth failed. Re-run facebook-oauth.js to refresh tokens.');
    }
    console.error('Post failed:', msg);
    process.exit(1);
  }

  const postId  = result.body.id;
  const [pid, eid] = postId.split('_');
  const postUrl = `https://www.facebook.com/${pid}/posts/${eid}`;

  console.log(`Posted to ${page.name}:`);
  console.log(`"${text}"`);
  console.log(`URL: ${postUrl}`);
}

main().catch(err => {
  console.error('Unexpected error:', err.message || err);
  process.exit(1);
});
