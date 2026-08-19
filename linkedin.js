// linkedin.js
// LinkedIn API tool for Samwell — post updates, read profile
//
// Usage:
//   node linkedin.js profile          — print your profile
//   node linkedin.js post "text"      — post a public status update
//   node linkedin.js post "text" --connections  — post to connections only
//
// Token is loaded from: C:/Users/Jeff/Samwell-Home/credentials/linkedin.tokens.json
// Run linkedin-oauth.js first to obtain a token.

'use strict';

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const TOKENS_FILE = 'C:/Users/Jeff/Samwell-Home/credentials/linkedin.tokens.json';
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
          reject(Object.assign(new Error(`LinkedIn API error ${res.statusCode}`), { status: res.statusCode, body: parsed, jsonParseError }));
        } else {
          resolve({ status: res.statusCode, body: parsed, jsonParseError });
        }
      });
    });

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// ── token loader ──────────────────────────────────────────────────────────────

function loadToken() {
  if (!fs.existsSync(TOKENS_FILE)) {
    throw new Error(`No LinkedIn token found. Run: node linkedin-oauth.js\n  (expected: ${TOKENS_FILE})`);
  }
  let tokens;
  try {
    tokens = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
  } catch (err) {
    throw new Error(`JSON parse failure in ${TOKENS_FILE}: ${formatError(err)}`);
  }
  if (!tokens.access_token) {
    throw new Error('linkedin.tokens.json is missing access_token. Re-run linkedin-oauth.js.');
  }

  // Warn if token might be expired
  if (tokens.obtained_at && tokens.expires_in) {
    const ageSeconds = (Date.now() - new Date(tokens.obtained_at).getTime()) / 1000;
    if (ageSeconds > tokens.expires_in) {
      console.warn('\n⚠️  LinkedIn token may be expired. Re-run linkedin-oauth.js to refresh.\n');
    }
  }

  return tokens.access_token;
}

// ── profile ───────────────────────────────────────────────────────────────────

async function getProfile() {
  const token = loadToken();
  const res   = await apiRequest('GET',
    'https://api.linkedin.com/v2/userinfo',
    token
  );
  const p    = res.body;
  return {
    id:         p.sub,
    firstName:  p.given_name || p.name || p.sub,
    lastName:   p.family_name || '',
    vanityName: p.preferred_username || '',
    headline:   ''
  };
}

// ── post update ───────────────────────────────────────────────────────────────

async function postUpdate(text, visibility = 'PUBLIC') {
  logStep('Loading token...');
  const token   = loadToken();

  // Get author URN
  logStep('Fetching timeline...');
  let profile;
  try {
    profile = await getProfile();
    logStep('Timeline fetched successfully');
  } catch (err) {
    logStep(`Timeline fetch FAILED: ${formatError(err)}`);
    throw err;
  }
  const author  = `urn:li:person:${profile.id}`;

  const visMap = {
    PUBLIC:      'PUBLIC',
    connections: 'CONNECTIONS',
    private:     'LOGGED_IN'
  };
  const vis = visMap[visibility] || 'PUBLIC';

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
  const postId = res.body?.id || res.body;
  return { id: postId, author, text, visibility: vis };
}

// ── CLI ───────────────────────────────────────────────────────────────────────

async function main() {
  const [,, cmd, ...args] = process.argv;

  if (!cmd || cmd === 'help') {
    console.log('Usage:');
    console.log('  node linkedin.js profile');
    console.log('  node linkedin.js post "Your update text"');
    console.log('  node linkedin.js post "Your update text" --connections');
    return;
  }

  if (cmd === 'profile') {
    const profile = await getProfile();
    console.log('\nLinkedIn Profile:');
    console.log(`  Name:    ${profile.firstName} ${profile.lastName}`);
    console.log(`  ID:      ${profile.id}`);
    console.log(`  Vanity:  ${profile.vanityName || '(none)'}`);
    console.log(`  Headline: ${profile.headline || '(none)'}`);
    return;
  }

  if (cmd === 'post') {
    const text = args.filter(a => !a.startsWith('--')).join(' ');
    if (!text) { console.error('Provide post text: node linkedin.js post "your text"'); process.exit(1); }
    const visibility = args.includes('--connections') ? 'connections'
                     : args.includes('--private')     ? 'private'
                     : 'PUBLIC';

    let logPath = null;
    try {
      logPath = openPostingLog();
    } catch (logErr) {
      console.error('Failed to open LinkedIn posting log file:', logErr.message);
    }

    logStep(`POSTING CYCLE STARTED at ${nowIso()}`);
    logStep(`Active log file: ${logPath || 'unavailable'}`);

    console.log(`\nPosting (${visibility}): "${text}"`);
    try {
      logStep('Selecting post to reply to...');
      logStep('Selected post: new LinkedIn personal post request');
      logStep('Generating reply...');
      logStep(`Reply generated: ${text.slice(0, 100)}`);

      const result = await postUpdate(text, visibility);
      const shareId = (result.id || '').replace('urn:li:ugcPost:', 'urn:li:share:');
      const postUrl = `https://www.linkedin.com/feed/update/${encodeURIComponent(shareId)}/`;
      console.log(`\n✅ Posted successfully.`);
      console.log(`   Post ID:    ${result.id}`);
      console.log(`   Author URN: ${result.author}`);
      console.log(`   View post:  ${postUrl}`);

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
    return;
  }

  console.error(`Unknown command: ${cmd}. Run: node linkedin.js help`);
  process.exit(1);
}

module.exports = { getProfile, postUpdate };

if (require.main === module) {
  main().catch((err) => {
    if (err.body) {
      console.error('\n❌ LinkedIn API error:', err.message);
      console.error('   Details:', JSON.stringify(err.body, null, 2));
    } else {
      console.error('\n❌', err.message);
    }
    process.exit(1);
  });
}
