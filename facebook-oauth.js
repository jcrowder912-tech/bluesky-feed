// facebook-oauth.js
// Facebook OAuth 2.0 token setup for posting to a Facebook Page
//
// Prerequisites:
//   1. Create a Facebook Developer App at https://developers.facebook.com/
//   2. Add your App ID and App Secret to credentials/facebook.json
//   3. In your Facebook App dashboard:
//        - Add product: Facebook Login
//        - Under Facebook Login > Settings, add redirect URI: http://127.0.0.1:18791/callback
//        - Request permissions: pages_manage_posts, pages_read_engagement
//
// Usage:
//   node facebook-oauth.js           — authorize and save tokens
//   node facebook-oauth.js pages     — list pages you manage
//   node facebook-oauth.js verify    — verify saved token works

'use strict';

const http  = require('http');
const https = require('https');
const fs    = require('fs');
const path  = require('path');
const qs    = require('querystring');
const { exec } = require('child_process');

const CREDS_DIR   = 'C:/Users/Jeff/Samwell-Home/credentials';
const CREDS_FILE  = path.join(CREDS_DIR, 'facebook.json');
const TOKENS_FILE = path.join(CREDS_DIR, 'facebook.tokens.json');

const GRAPH_VER = 'v21.0';
const SCOPE     = 'pages_manage_posts,pages_read_engagement';

// ── helpers ──────────────────────────────────────────────────────────────────

function loadCreds() {
  if (!fs.existsSync(CREDS_FILE)) {
    console.error(`\nMissing credentials file: ${CREDS_FILE}`);
    console.error('Create it with: { "app_id": "...", "app_secret": "...", "redirect_uri": "http://127.0.0.1:18791/callback" }');
    process.exit(1);
  }
  const c = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'));
  if (!c.app_id || c.app_id === 'YOUR_APP_ID_HERE' ||
      !c.app_secret || c.app_secret === 'YOUR_APP_SECRET_HERE') {
    console.error('\nFill in app_id and app_secret in:', CREDS_FILE);
    process.exit(1);
  }
  return c;
}

function graphGet(urlPath, accessToken) {
  return new Promise((resolve, reject) => {
    const url     = `https://graph.facebook.com/${GRAPH_VER}${urlPath}`;
    const parsed  = new URL(url);
    const sep     = parsed.search ? '&' : '?';
    const fullPath = parsed.pathname + parsed.search + sep + 'access_token=' + encodeURIComponent(accessToken);
    const options = {
      hostname: 'graph.facebook.com',
      path:     fullPath,
      method:   'GET',
      headers:  { 'Accept': 'application/json' }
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
    req.end();
  });
}

function graphGetUrl(url) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const options = {
      hostname: parsed.hostname,
      path:     parsed.pathname + parsed.search,
      method:   'GET',
      headers:  { 'Accept': 'application/json' }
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
    req.end();
  });
}

function openBrowser(url) {
  const cmd = `start "" "${url}"`;
  exec(cmd, (err) => { if (err) console.error('Could not auto-open browser:', err.message); });
}

// ── token exchange ────────────────────────────────────────────────────────────

async function exchangeCodeForToken(creds, code) {
  const url = `https://graph.facebook.com/${GRAPH_VER}/oauth/access_token?` +
    `client_id=${encodeURIComponent(creds.app_id)}` +
    `&redirect_uri=${encodeURIComponent(creds.redirect_uri)}` +
    `&client_secret=${encodeURIComponent(creds.app_secret)}` +
    `&code=${encodeURIComponent(code)}`;

  const result = await graphGetUrl(url);
  if (result.status !== 200 || !result.body.access_token) {
    throw new Error(`Token exchange failed: ${JSON.stringify(result.body)}`);
  }
  return result.body.access_token;
}

async function getLongLivedToken(creds, shortToken) {
  const url = `https://graph.facebook.com/${GRAPH_VER}/oauth/access_token?` +
    `grant_type=fb_exchange_token` +
    `&client_id=${encodeURIComponent(creds.app_id)}` +
    `&client_secret=${encodeURIComponent(creds.app_secret)}` +
    `&fb_exchange_token=${encodeURIComponent(shortToken)}`;

  const result = await graphGetUrl(url);
  if (result.status !== 200 || !result.body.access_token) {
    throw new Error(`Long-lived token exchange failed: ${JSON.stringify(result.body)}`);
  }
  return result.body;
}

// ── OAuth server ──────────────────────────────────────────────────────────────

function startOAuthFlow(creds) {
  return new Promise((resolve, reject) => {
    const port     = parseInt(new URL(creds.redirect_uri).port, 10) || 18791;
    const authUrl  = `https://www.facebook.com/${GRAPH_VER}/dialog/oauth?` +
      `client_id=${encodeURIComponent(creds.app_id)}` +
      `&redirect_uri=${encodeURIComponent(creds.redirect_uri)}` +
      `&scope=${encodeURIComponent(SCOPE)}` +
      `&response_type=code`;

    const server = http.createServer(async (req, res) => {
      if (!req.url.startsWith('/callback')) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const params = Object.fromEntries(new URL(req.url, `http://127.0.0.1:${port}`).searchParams);

      if (params.error) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<h2>Authorization denied.</h2><p>You can close this tab.</p>');
        server.close();
        reject(new Error(`OAuth denied: ${params.error_description || params.error}`));
        return;
      }

      if (!params.code) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end('<h2>Missing code parameter.</h2>');
        server.close();
        reject(new Error('No code received'));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<h2>Authorization successful!</h2><p>You can close this tab.</p>');
      server.close();
      resolve(params.code);
    });

    server.listen(port, '127.0.0.1', () => {
      console.log(`\nOAuth callback listening on port ${port}`);
      console.log('Opening browser for Facebook authorization...\n');
      console.log('Auth URL (open manually if browser does not open):');
      console.log(authUrl + '\n');
      openBrowser(authUrl);
    });

    server.on('error', reject);
  });
}

// ── commands ──────────────────────────────────────────────────────────────────

async function cmdAuthorize() {
  const creds = loadCreds();

  const code       = await startOAuthFlow(creds);
  console.log('Got authorization code. Exchanging for token...');

  const shortToken = await exchangeCodeForToken(creds, code);
  console.log('Got short-lived user token. Exchanging for long-lived token...');

  const longData   = await getLongLivedToken(creds, shortToken);
  const userToken  = longData.access_token;
  console.log(`Long-lived token obtained (expires in ~${Math.round((longData.expires_in || 0) / 86400)} days).`);

  // Fetch pages
  const pagesRes = await graphGet('/me/accounts', userToken);
  if (pagesRes.status !== 200 || !pagesRes.body.data) {
    console.warn('Could not fetch page list:', JSON.stringify(pagesRes.body));
  }
  const pages = (pagesRes.body.data || []);

  const tokens = {
    user_access_token:  userToken,
    expires_in:         longData.expires_in,
    obtained_at:        new Date().toISOString(),
    pages:              pages.map(p => ({
      id:           p.id,
      name:         p.name,
      access_token: p.access_token,
      category:     p.category
    }))
  };

  fs.writeFileSync(TOKENS_FILE, JSON.stringify(tokens, null, 2));
  console.log(`\nTokens saved to ${TOKENS_FILE}`);

  if (pages.length === 0) {
    console.log('\nNo pages found. Make sure your app has pages_read_engagement and you manage at least one Page.');
  } else {
    console.log(`\nPages you manage (${pages.length}):`);
    pages.forEach((p, i) => console.log(`  [${i}] ${p.name}  (id: ${p.id})`));
    if (!tokens.pages[0]) return;
    const defaultPage = tokens.pages[0];
    // Optionally store default page id in creds file
    const credsData = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'));
    if (!credsData.default_page_id) {
      credsData.default_page_id = defaultPage.id;
      credsData.default_page_name = defaultPage.name;
      fs.writeFileSync(CREDS_FILE, JSON.stringify(credsData, null, 2));
      console.log(`\nDefault page set to: ${defaultPage.name} (${defaultPage.id})`);
    }
  }
}

async function cmdPages() {
  const creds = loadCreds();
  if (!fs.existsSync(TOKENS_FILE)) {
    console.error('No tokens found. Run: node facebook-oauth.js');
    process.exit(1);
  }
  const tokens   = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
  if (!tokens.user_access_token) {
    console.error('Missing user_access_token in tokens file. Re-run: node facebook-oauth.js');
    process.exit(1);
  }
  const pagesRes = await graphGet('/me/accounts', tokens.user_access_token);
  if (pagesRes.status !== 200) {
    console.error('Failed to list pages:', JSON.stringify(pagesRes.body));
    process.exit(1);
  }
  const pages = pagesRes.body.data || [];
  if (pages.length === 0) {
    console.log('No pages found.');
    return;
  }
  console.log(`Pages you manage (${pages.length}):`);
  pages.forEach((p, i) => console.log(`  [${i}] ${p.name}  (id: ${p.id})  category: ${p.category}`));
}

async function cmdVerify() {
  if (!fs.existsSync(TOKENS_FILE)) {
    console.error('No tokens found. Run: node facebook-oauth.js');
    process.exit(1);
  }
  const tokens = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
  if (!tokens.user_access_token) {
    console.error('Missing user_access_token. Re-run: node facebook-oauth.js');
    process.exit(1);
  }
  const res = await graphGet('/me?fields=id,name', tokens.user_access_token);
  if (res.status !== 200 || !res.body.id) {
    console.error('Token verification failed:', JSON.stringify(res.body));
    process.exit(1);
  }
  console.log(`Token valid. Authorized as: ${res.body.name} (id: ${res.body.id})`);
  if (tokens.obtained_at && tokens.expires_in) {
    const age  = (Date.now() - new Date(tokens.obtained_at).getTime()) / 1000;
    const left = tokens.expires_in - age;
    if (left < 604800) { // < 7 days
      console.warn(`\nWarning: token expires in ${Math.round(left / 86400)} days. Re-run facebook-oauth.js to refresh.`);
    } else {
      console.log(`Token expires in ~${Math.round(left / 86400)} days.`);
    }
  }
  if (tokens.pages && tokens.pages.length) {
    console.log(`\nStored pages (${tokens.pages.length}):`);
    tokens.pages.forEach((p, i) => console.log(`  [${i}] ${p.name}  (id: ${p.id})`));
  }
}

// ── main ──────────────────────────────────────────────────────────────────────

const cmd = process.argv[2] || '';

(async () => {
  try {
    if (cmd === 'pages')  await cmdPages();
    else if (cmd === 'verify') await cmdVerify();
    else                  await cmdAuthorize();
  } catch (err) {
    console.error('Error:', err.message || err);
    process.exit(1);
  }
})();
