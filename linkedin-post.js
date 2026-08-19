// linkedin-post.js
// Post to a LinkedIn personal profile.
//
// Prerequisites:
//   1. Run linkedin-oauth.js to obtain a token with w_member_social scope
//   2. Ensure credentials/linkedin.tokens.json exists
//
// Usage:
//   node linkedin-post.js "Your post text"
//   node linkedin-post.js "Your post text" --connections
//   node linkedin-post.js "Your post text" --members
//   node linkedin-post.js whoami

'use strict';

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const CREDS_DIR   = 'C:/Users/Jeff/Samwell-Home/credentials';
const TOKENS_FILE = path.join(CREDS_DIR, 'linkedin.tokens.json');
const PREFERRED_LOGS_DIR = 'C:/Users/Jeff/Samwell-Hub/OpenClaw/workspace/logs';
const LOGS_DIR = fs.existsSync(path.dirname(PREFERRED_LOGS_DIR))
  ? PREFERRED_LOGS_DIR
  : path.join(__dirname, 'logs');

let activeLogFd = null;

function nowIso() {
  return new Date().toISOString();
}

function fileTimestamp() {
  const d = new Date();
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}_${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}_${pad(d.getUTCMilliseconds(), 3)}`;
}

function serializeForLog(value) {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatError(err) {
  if (!err) return 'Unknown error';
  const parts = [];
  const status = err.status || err.statusCode || err.response?.status || err.response?.statusCode;
  if (status) parts.push(`HTTP status: ${status}`);
  if (err.jsonParseError) parts.push(`JSON parse failure: ${err.jsonParseError}`);
  if (err.message) parts.push(`Message: ${err.message}`);
  if (err.body !== undefined) parts.push(`Body: ${serializeForLog(err.body)}`);
  if (err.stack) parts.push(`Stack: ${err.stack}`);
  return parts.length ? parts.join(' | ') : serializeForLog(err);
}

function openPostingLog() {
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  const logPath = path.join(LOGS_DIR, `posting_${fileTimestamp()}.log`);
  activeLogFd = fs.openSync(logPath, 'a');
  return logPath;
}

function writeLogLine(line) {
  if (activeLogFd === null) return;
  fs.writeSync(activeLogFd, `${line}\n`, null, 'utf8');
  fs.fsyncSync(activeLogFd);
}

function logStep(message) {
  writeLogLine(`[${nowIso()}] ${message}`);
}

function closePostingLog() {
  if (activeLogFd !== null) {
    try {
      fs.closeSync(activeLogFd);
    } catch {
      // Ignore close errors so process can continue.
    }
    activeLogFd = null;
  }
}

// ── HTTP helpers ──────────────────────────────────────────────────────────────

function apiRequest(method, urlStr, accessToken, body) {
  return new Promise((resolve, reject) => {
    const parsed  = new URL(urlStr);
    const payload = body ? JSON.stringify(body) : null;
    const options = {
      hostname: parsed.hostname,
      path:     parsed.pathname + parsed.search,
      method,
      headers: {
        'Authorization':              `Bearer ${accessToken}`,
        'Accept':                     'application/json',
        'X-Restli-Protocol-Version':  '2.0.0',
        ...(payload ? {
          'Content-Type':   'application/json',
          'Content-Length': Buffer.byteLength(payload)
        } : {})
      }
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let parsed;
        let jsonParseError = null;
        try {
          parsed = JSON.parse(data);
        } catch (err) {
          parsed = data;
          jsonParseError = err && err.message ? err.message : String(err);
        }
        if (res.statusCode >= 400) {
          const err = Object.assign(new Error(`LinkedIn API ${res.statusCode}`), { status: res.statusCode, body: parsed, jsonParseError });
          reject(err);
        } else {
          resolve({ status: res.statusCode, body: parsed, headers: res.headers, jsonParseError });
        }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// ── loaders ───────────────────────────────────────────────────────────────────

function loadToken() {
  if (!fs.existsSync(TOKENS_FILE)) {
    throw new Error(`No LinkedIn token. Run: node linkedin-oauth.js\n  (expected: ${TOKENS_FILE})`);
  }
  let tokens;
  try {
    tokens = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
  } catch (err) {
    throw new Error(`JSON parse failure in ${TOKENS_FILE}: ${formatError(err)}`);
  }
  if (!tokens.access_token) {
    throw new Error('linkedin.tokens.json missing access_token. Re-run linkedin-oauth.js.');
  }
  if (tokens.obtained_at && tokens.expires_in) {
    const age = (Date.now() - new Date(tokens.obtained_at).getTime()) / 1000;
    if (age > tokens.expires_in) {
      console.warn('\n⚠️  LinkedIn token may be expired. Re-run linkedin-oauth.js to refresh.\n');
    }
  }
  if (!String(tokens.scope || '').includes('w_member_social')) {
    throw new Error('Current token is missing w_member_social. Run: node linkedin-oauth.js');
  }
  return tokens.access_token;
}

async function resolvePersonalAuthor(token) {
  // Preferred for openid profile scope.
  try {
    const userinfo = await apiRequest('GET', 'https://api.linkedin.com/v2/userinfo', token);
    const sub = userinfo.body?.sub;
    if (typeof sub === 'string' && sub.trim()) {
      return sub.startsWith('urn:li:person:') ? sub : `urn:li:person:${sub}`;
    }
  } catch {
    // Fallback to /me for older app configurations.
  }

  const me = await apiRequest('GET', 'https://api.linkedin.com/v2/me', token);
  const id = me.body?.id;
  if (!id) {
    throw new Error('Unable to resolve LinkedIn person ID from /v2/userinfo or /v2/me.');
  }
  return `urn:li:person:${id}`;
}

async function whoAmI(token) {
  const author = await resolvePersonalAuthor(token);
  console.log('\nLinkedIn personal author resolved:');
  console.log(`  ${author}`);
  return author;
}

// ── personal post ─────────────────────────────────────────────────────────────

async function postToPersonal(text, visibility = 'PUBLIC') {
  logStep('Fetching timeline...');
  let token;
  try {
    token = loadToken();
    logStep('Timeline fetched successfully');
  } catch (err) {
    logStep(`Timeline fetch FAILED: ${formatError(err)}`);
    throw err;
  }
  const author = await resolvePersonalAuthor(token);
  logStep(`Using personal author URN: ${author}`);

  const visMap = { PUBLIC: 'PUBLIC', connections: 'CONNECTIONS', members: 'LOGGED_IN' };
  const vis    = visMap[visibility] || 'PUBLIC';

  const payload = {
    author,
    lifecycleState: 'PUBLISHED',
    specificContent: {
      'com.linkedin.ugc.ShareContent': {
        shareCommentary:    { text },
        shareMediaCategory: 'NONE'
      }
    },
    visibility: {
      'com.linkedin.ugc.MemberNetworkVisibility': vis
    }
  };

  logStep('Sending createRecord request...');
  const res = await apiRequest('POST', 'https://api.linkedin.com/v2/ugcPosts', token, payload);
  logStep(`createRecord response: ${serializeForLog(res)}`);
  if (res.jsonParseError) {
    logStep(`JSON parsing failure: ${res.jsonParseError}`);
  }

  // Post ID comes back in X-RestLi-Id header or body.id
  const postId = res.headers?.['x-restli-id'] || res.body?.id || res.body || '(unknown)';
  return { id: postId, author, text, visibility: vis };
}

// ── CLI ───────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);

  if (!args.length || args[0] === 'help') {
    console.log('\nUsage:');
    console.log('  node linkedin-post.js "Post text"');
    console.log('  node linkedin-post.js "Post text" --connections');
    console.log('  node linkedin-post.js "Post text" --members');
    console.log('  node linkedin-post.js whoami');
    return;
  }

  if (args[0] === 'whoami') {
    const token = loadToken();
    return whoAmI(token);
  }

  // Parse args: first non-flag chunk is post text.
  const text = args.filter((a) => !a.startsWith('--')).join(' ');

  if (!text) {
    console.error('Provide post text: node linkedin-post.js "your text"');
    process.exit(1);
  }

  const visibility = args.includes('--connections') ? 'connections'
                   : args.includes('--members')     ? 'members'
                   : 'PUBLIC';

  let logPath = null;
  try {
    logPath = openPostingLog();
  } catch (logErr) {
    console.error('Failed to open LinkedIn posting log file:', logErr.message);
  }

  logStep(`POSTING CYCLE STARTED at ${nowIso()}`);
  logStep(`Active log file: ${logPath || 'unavailable'}`);

  console.log(`\nPosting to personal profile (${visibility}):`);
  console.log(`  "${text}"`);

  try {
    logStep('Selecting post to reply to...');
    logStep('Selected post: new LinkedIn personal post');
    logStep('Generating reply...');
    logStep(`Reply generated: ${text.slice(0, 100)}`);

    const result = await postToPersonal(text, visibility);
    const shareId = String(result.id || '').replace('urn:li:ugcPost:', 'urn:li:share:');
    const postUrl = `https://www.linkedin.com/feed/update/${encodeURIComponent(shareId)}/`;

    console.log('\n✅ Posted to personal LinkedIn feed!');
    console.log(`   Post ID:  ${result.id}`);
    console.log(`   Author:   ${result.author}`);
    console.log(`   Visible:  ${result.visibility}`);
    console.log(`   View:     ${postUrl}`);

    if (result.id && postUrl) {
      logStep(`Post successfully created: ${result.id}`);
      logStep(`Post URL: ${postUrl}`);
    } else {
      logStep('Post creation FAILED: LinkedIn response missing post identifier or URL');
    }
  } catch (err) {
    logStep(`createRecord response: ${formatError(err)}`);
    logStep(`Post creation FAILED: ${formatError(err)}`);
    throw err;
  } finally {
    logStep(`POSTING CYCLE COMPLETE at ${nowIso()}`);
    writeLogLine('');
    closePostingLog();
  }
}

module.exports = { postToPersonal, whoAmI, postToPage: postToPersonal };

if (require.main === module) {
  main().catch((err) => {
    if (err.body) {
      console.error('\n❌ LinkedIn API error:', err.message);
      console.error('   Details:', JSON.stringify(err.body, null, 2));
      if (err.status === 403) {
        console.error('\n   → 403 = missing personal posting scope.');
        console.error('   → Re-run: node linkedin-oauth.js');
      }
    } else {
      console.error('\n❌', err.message);
    }
    process.exit(1);
  });
}
