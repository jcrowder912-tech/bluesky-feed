// linkedin-oauth.js
// LinkedIn OAuth 2.0 token setup for Samwell
//
// Prerequisites:
//   1. Fill in client_secret in C:/Users/Jeff/Samwell-Home/credentials/linkedin.json
//   2. In your LinkedIn app dashboard, add redirect URI: http://127.0.0.1:18790/callback
//   3. Ensure your LinkedIn app has these products enabled:
//        Share on LinkedIn   → grants w_member_social
//        Marketing Developer Platform → grants w_organization_social, r_organization_social
//
// Usage:
//   node linkedin-oauth.js           — personal scopes: openid profile w_member_social
//   node linkedin-oauth.js org       — org scopes: openid profile w_member_social w_organization_social r_organization_social
//   node linkedin-oauth.js verify    — verifies saved token works
//   node linkedin-oauth.js pages     — lists company pages you admin

'use strict';

const http  = require('http');
const https = require('https');
const fs    = require('fs');
const path  = require('path');
const qs    = require('querystring');

const CREDS_DIR   = 'C:/Users/Jeff/Samwell-Home/credentials';
const CREDS_FILE  = path.join(CREDS_DIR, 'linkedin.json');
const TOKENS_FILE = path.join(CREDS_DIR, 'linkedin.tokens.json');

const PERSONAL_SCOPE = 'openid profile w_member_social';
const ORG_SCOPE = 'openid profile w_member_social w_organization_social r_organization_social';

// ── helpers ──────────────────────────────────────────────────────────────────

function loadCreds() {
  if (!fs.existsSync(CREDS_FILE)) {
    console.error(`\nMissing credentials file: ${CREDS_FILE}`);
    console.error('Create it with: { "client_id": "...", "client_secret": "...", "redirect_uri": "http://127.0.0.1:18790/callback" }');
    process.exit(1);
  }
  const c = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'));
  if (!c.client_id || !c.client_secret || c.client_secret === 'YOUR_CLIENT_SECRET_HERE') {
    console.error('\nAdd your LinkedIn client_secret to:', CREDS_FILE);
    process.exit(1);
  }
  return c;
}

function httpsPost(options, body) {
  return new Promise((resolve, reject) => {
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

function httpsGet(url, accessToken) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const options = {
      hostname: parsed.hostname,
      path:     parsed.pathname + parsed.search,
      method:   'GET',
      headers:  {
        'Authorization': `Bearer ${accessToken}`,
        'Accept':        'application/json',
        'X-Restli-Protocol-Version': '2.0.0'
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
    req.end();
  });
}

// ── token exchange ────────────────────────────────────────────────────────────

async function exchangeCode(code, creds) {
  const body = qs.stringify({
    grant_type:   'authorization_code',
    code,
    redirect_uri:  creds.redirect_uri,
    client_id:     creds.client_id,
    client_secret: creds.client_secret
  });

  const result = await httpsPost({
    hostname: 'www.linkedin.com',
    path:     '/oauth/v2/accessToken',
    method:   'POST',
    headers: {
      'Content-Type':   'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(body)
    }
  }, body);

  if (result.status !== 200 || !result.body.access_token) {
    throw new Error(`Token exchange failed (${result.status}): ${JSON.stringify(result.body)}`);
  }

  return result.body;
}

// ── profile verify ────────────────────────────────────────────────────────────

async function verifyToken() {
  if (!fs.existsSync(TOKENS_FILE)) {
    console.error('No saved token found. Run: node linkedin-oauth.js');
    process.exit(1);
  }
  const tokens = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
  console.log('\nVerifying token against LinkedIn /v2/userinfo ...');
  const res = await httpsGet(
    'https://api.linkedin.com/v2/userinfo',
    tokens.access_token
  );
  if (res.status === 200) {
    const p = res.body;
    const name = p.name || [p.given_name, p.family_name].filter(Boolean).join(' ') || p.sub;
    console.log(`\n✅ Token valid.`);
    console.log(`   Name:     ${name}`);
    console.log(`   ID:       ${p.sub || '(none)'}`);
    console.log(`   Email:    ${p.email || '(none)'}`);
  } else {
    console.error(`\n❌ Token invalid (${res.status}):`, res.body);
    process.exit(1);
  }
}

// ── main: OAuth callback server ───────────────────────────────────────────────

async function listAdminPages() {
  if (!fs.existsSync(TOKENS_FILE)) {
    console.error('No saved token found. Run: node linkedin-oauth.js');
    process.exit(1);
  }
  const tokens = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
  console.log('\nFetching company pages you admin...');
  const res = await httpsGet(
    'https://api.linkedin.com/v2/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED' +
    '&projection=(elements*(organization~(id,name,vanityName,logoV2)))',
    tokens.access_token
  );
  if (res.status !== 200) {
    console.error(`\n❌ Failed (${res.status}):`, JSON.stringify(res.body, null, 2));
    console.error('\nIf you see a scope error, re-run: node linkedin-oauth.js org');
    process.exit(1);
  }
  const elements = res.body.elements || [];
  if (!elements.length) {
    console.log('\nNo company pages found where you are an admin.');
    return;
  }
  console.log(`\nFound ${elements.length} company page(s):`);
  for (const el of elements) {
    const org = el['organization~'] || {};
    const id  = (el.organization || '').split(':').pop();
    console.log(`\n  Name:    ${org.name?.localized?.en_US || '(unknown)'}`);
    console.log(`  ID:      ${id}`);
    console.log(`  Vanity:  ${org.vanityName || '(none)'}`);
    console.log(`  → Post:  node linkedin-post.js "your text" --page ${id}`);
    console.log(`  → Save:  add "org_id": "${id}" to ${CREDS_FILE}`);
  }
  console.log('');
}

async function main() {
  if (process.argv[2] === 'verify') {
    return verifyToken();
  }

  if (process.argv[2] === 'pages') {
    return listAdminPages();
  }

  const mode = process.argv[2] === 'org' ? 'org' : 'personal';
  const creds     = loadCreds();
  const port      = parseInt(new URL(creds.redirect_uri).port, 10) || 18790;
  const scope     = mode === 'org' ? ORG_SCOPE : PERSONAL_SCOPE;
  const authUrl   = 'https://www.linkedin.com/oauth/v2/authorization?' + qs.stringify({
    response_type: 'code',
    client_id:      creds.client_id,
    redirect_uri:   creds.redirect_uri,
    scope,
    state:          'samwell' + Date.now()
  });

  console.log('\n─────────────────────────────────────────────────────────');
  console.log(` LinkedIn OAuth Setup (${mode})`);
  console.log('─────────────────────────────────────────────────────────');
  console.log(`\n1. Make sure your LinkedIn app has this redirect URI registered:`);
  console.log(`   ${creds.redirect_uri}`);
  console.log(`\n   Requested scopes: ${scope}`);
  console.log(`\n2. Open this URL in your browser and approve access:\n`);
  console.log(`   ${authUrl}`);
  console.log(`\n3. Waiting for callback on port ${port} ...\n`);

  await new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const url    = new URL(req.url, `http://127.0.0.1:${port}`);
      const code   = url.searchParams.get('code');
      const error  = url.searchParams.get('error');

      if (!code && !error) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('Waiting for LinkedIn callback...');
        return;
      }

      if (error) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(`<h2>❌ Authorization denied</h2><p>${error}: ${url.searchParams.get('error_description') || ''}</p>`);
        server.close();
        reject(new Error(`Authorization denied: ${error}`));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<h2>✅ Authorization code received!</h2><p>Exchanging for token...</p><p>You can close this tab.</p>`);

      server.close();

      try {
        console.log('   Code received. Exchanging for access token...');
        const tokens = await exchangeCode(code, creds);

        // Save tokens
        const saved = {
          access_token:             tokens.access_token,
          expires_in:               tokens.expires_in,
          scope:                    tokens.scope,
          token_type:               tokens.token_type,
          refresh_token:            tokens.refresh_token || null,
          refresh_token_expires_in: tokens.refresh_token_expires_in || null,
          obtained_at:              new Date().toISOString()
        };
        fs.writeFileSync(TOKENS_FILE, JSON.stringify(saved, null, 2));

        console.log(`\n✅ Token saved to: ${TOKENS_FILE}`);
        console.log(`   Scope:      ${tokens.scope}`);
        console.log(`   Expires in: ${Math.round(tokens.expires_in / 86400)} days`);
        if (tokens.refresh_token) {
          console.log(`   Refresh token: present (expires in ${Math.round(tokens.refresh_token_expires_in / 86400)} days)`);
        } else {
          console.log(`   Refresh token: none (LinkedIn basic apps don't issue these)`);
        }

        console.log('\n   Run verify: node linkedin-oauth.js verify');
        resolve();
      } catch (err) {
        console.error('\n❌ Token exchange failed:', err.message);
        reject(err);
      }
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`\nPort ${port} is already in use. Free it or change redirect_uri in ${CREDS_FILE}.`);
      }
      reject(err);
    });

    server.listen(port, '127.0.0.1');
  });
}

main().catch((err) => {
  console.error('\nFailed:', err.message);
  process.exit(1);
});
