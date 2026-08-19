'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { BskyAgent } = require('@atproto/api');
const { checkFastmailInbox, trashCarsAndBids } = require('./fastmail-check.js');
const { printFastmailInbox } = require('./fastmail-cli-format.js');
const { postUpdate } = require('./linkedin.js');
const { postToPage } = require('./linkedin-post.js');
const { getAttieSignals } = require('./attieBridge.js');
const attieConfig = require('./attieConfig.js');
const { buildHybridFeed, fetchTimelineWithFallback } = require('./hybridFeedBuilder.js');
const { publishFeedGenerator, feedGeneratorConfig, printDeploymentInstructions, validateHostname, validateDidDocument, runDeployCheck, publishAllFeeds } = require('./samwellFeedGenerator.js');
const { samwellFeeds, listFeedIds, getFeedById } = require('./samwellFeeds.js');
const { dynamicAttieWeights, summarizeAttieInfluence } = require('./attieCoGenerator.js');
const { getHistoricalMetrics, computePerformanceScore, clearFeedMetrics, METRICS_PATH } = require('./samwellMetrics.js');
const { autotuneWeights, autotuneCandidateSources } = require('./samwellAutotune.js');
const samwellPredictor = require('./samwellPredictor.js');
const samwellCrossLearning = require('./samwellCrossLearning.js');
const { recordCrossFeedSnapshot, getCrossFeedSnapshots, clearCrossFeedSnapshots, recordCooperativeSnapshot, getCooperativeSnapshots, clearCooperativeSnapshots } = require('./samwellMetrics.js');
const samwellExchange = require('./samwellAttieExchange.js');
const samwellCoTraining = require('./samwellAttieCoTraining.js');
const samwellTemporal = require('./samwellTemporalMemory.js');
const samwellMeta = require('./samwellMetaLearning.js');
const { recordCoTrainingSnapshot, getCoTrainingSnapshots, clearCoTrainingSnapshots } = require('./samwellMetrics.js');
const { startFeedServer } = require('./samwellFeedServer.js');

const CREDS_CANDIDATES = [
  path.join(__dirname, 'bluesky-creds.json'),
  'C:/Users/Jeff/Samwell-Home/credentials/bluesky.json',
  path.join(__dirname, 'credentials', 'bluesky.json')
];
const POST_LOG_PATH = path.join(__dirname, 'logs', 'bluesky-posts.jsonl');
const LINKEDIN_CREDS_FILE = 'C:/Users/Jeff/Samwell-Home/credentials/linkedin.json';

const CHAT_AUD = 'did:web:api.bsky.chat';
const CHAT_BASE = 'https://api.bsky.chat/xrpc';
const PUBLIC_APPVIEW = 'https://public.api.bsky.app';

const runtimeState = {
  attie: null,
  attieLoadedAt: null
};

function resolveCredsPath() {
  const found = CREDS_CANDIDATES.find((p) => fs.existsSync(p));
  return found || CREDS_CANDIDATES[0];
}

function loadCreds() {
  const credsPath = resolveCredsPath();
  if (!fs.existsSync(credsPath)) {
    throw new Error(
      `Missing credentials file: ${credsPath}\n` +
      'Create it with { "identifier": "samwellclaw.bsky.social", "app_password": "xxxx-xxxx-xxxx-xxxx" }'
    );
  }

  const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
  const missing = ['identifier', 'app_password'].filter((k) => !creds[k]);
  if (missing.length) {
    throw new Error(`Missing credentials: ${missing.join(', ')}`);
  }
  return creds;
}

function extractPostRkey(uri) {
  const parts = String(uri || '').split('/');
  return parts[parts.length - 1] || null;
}

function appendPostLog(entry) {
  fs.mkdirSync(path.dirname(POST_LOG_PATH), { recursive: true });
  const row = {
    loggedAt: new Date().toISOString(),
    ...entry
  };
  fs.appendFileSync(POST_LOG_PATH, `${JSON.stringify(row)}\n`, 'utf8');
}

function formatPreview(text, max = 180) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

function loadOpenClawXaiKey() {
  const candidates = [
    path.join(__dirname, 'OpenClaw', 'openclaw.json'),
    path.join(__dirname, '..', 'openclaw.json')
  ];

  for (const configPath of candidates) {
    if (!fs.existsSync(configPath)) continue;
    try {
      const raw = fs.readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(raw);
      const key = parsed?.models?.providers?.xai?.apiKey;
      if (typeof key === 'string' && key.trim()) {
        return key.trim();
      }
    } catch {
      // Try next candidate.
    }
  }

  return null;
}

function getXaiApiKey() {
  return (
    process.env.XAI_API_KEY ||
    process.env.SAMWELL_XAI_KEY ||
    loadOpenClawXaiKey() ||
    null
  );
}

function parseVideoEditArgs(args) {
  const opts = {
    input: '',
    prompt: '',
    promptFile: '',
    model: process.env.XAI_VIDEO_MODEL || 'grok-imagine-video',
    baseUrl: process.env.XAI_BASE_URL || 'https://api.x.ai/v1',
    pollMs: Number(process.env.XAI_VIDEO_POLL_MS || 5000),
    timeoutMs: Number(process.env.XAI_VIDEO_TIMEOUT_MS || 10 * 60 * 1000)
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--input' || token === '-i') {
      opts.input = args[i + 1] || '';
      i += 1;
      continue;
    }
    if (token === '--prompt' || token === '-p') {
      opts.prompt = args[i + 1] || '';
      i += 1;
      continue;
    }
    if (token === '--prompt-file') {
      opts.promptFile = args[i + 1] || '';
      i += 1;
      continue;
    }
    if (token === '--model') {
      opts.model = args[i + 1] || opts.model;
      i += 1;
      continue;
    }
    if (token === '--base-url') {
      opts.baseUrl = args[i + 1] || opts.baseUrl;
      i += 1;
      continue;
    }
    if (token === '--poll-ms') {
      const pollMs = Number(args[i + 1]);
      if (Number.isFinite(pollMs) && pollMs > 0) {
        opts.pollMs = pollMs;
      }
      i += 1;
      continue;
    }
    if (token === '--timeout-ms') {
      const timeoutMs = Number(args[i + 1]);
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        opts.timeoutMs = timeoutMs;
      }
      i += 1;
      continue;
    }
  }

  opts.input = String(opts.input || '').trim();
  if (!opts.prompt && opts.promptFile) {
    const resolved = path.resolve(String(opts.promptFile));
    opts.prompt = String(fs.readFileSync(resolved, 'utf8') || '').trim();
  } else {
    opts.prompt = String(opts.prompt || '').trim();
  }
  opts.model = String(opts.model || '').trim();
  opts.baseUrl = String(opts.baseUrl || '').replace(/\/+$/, '');
  return opts;
}

function pickVideoOutputUrl(payload) {
  if (!payload || typeof payload !== 'object') return null;

  const candidates = [
    payload.output_url,
    payload.url,
    payload.video_url,
    payload.result?.url,
    payload.result?.video_url,
    payload.output?.url,
    payload.output?.video_url,
    payload.data?.[0]?.url,
    payload.data?.[0]?.video_url,
    payload.choices?.[0]?.url
  ];

  for (const value of candidates) {
    if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
      return value;
    }
  }
  return null;
}

async function xaiRequest(apiKey, method, url, body, extraHeaders = {}) {
  const headers = {
    authorization: `Bearer ${apiKey}`,
    ...extraHeaders
  };

  const res = await fetch(url, {
    method,
    headers,
    body
  });

  const raw = await res.text();
  let json = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch {
    // Keep raw as fallback.
  }

  if (!res.ok) {
    const message = json?.error?.message || raw || `HTTP ${res.status}`;
    throw new Error(`xAI request failed (${res.status}): ${message}`);
  }

  return json || { raw };
}

async function submitXaiVideoEdit(opts) {
  const apiKey = getXaiApiKey();
  if (!apiKey) {
    throw new Error('Missing xAI API key. Set XAI_API_KEY or SAMWELL_XAI_KEY, or configure OpenClaw models.providers.xai.apiKey.');
  }

  const endpoint = `${opts.baseUrl}/videos/edits`;
  const isUrlInput = /^https?:\/\//i.test(opts.input);

  if (isUrlInput) {
    const payload = {
      model: opts.model,
      prompt: opts.prompt,
      video: { url: opts.input }
    };

    return xaiRequest(
      apiKey,
      'POST',
      endpoint,
      JSON.stringify(payload),
      { 'content-type': 'application/json' }
    );
  }

  const resolved = path.resolve(opts.input);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Input video not found: ${resolved}`);
  }
  throw new Error(
    'xAI /videos/edits currently requires a hosted video URL. Local file paths are not accepted by this endpoint. Pass --input <https://...>.'
  );
}

async function pollXaiVideoResult(opts, submission) {
  const apiKey = getXaiApiKey();
  const jobId =
    submission?.id ||
    submission?.job_id ||
    submission?.request_id ||
    submission?.data?.id ||
    submission?.data?.request_id ||
    null;
  if (!jobId) {
    return submission;
  }

  const started = Date.now();
  const statusEndpoint = `${opts.baseUrl}/videos/${encodeURIComponent(jobId)}`;

  while (Date.now() - started <= opts.timeoutMs) {
    const current = await xaiRequest(apiKey, 'GET', statusEndpoint, undefined);
    const status = String(current?.status || current?.state || '').toLowerCase();
    const outputUrl = pickVideoOutputUrl(current);

    if (outputUrl || status === 'completed' || status === 'succeeded' || status === 'success') {
      return current;
    }

    if (status === 'failed' || status === 'error' || status === 'cancelled') {
      const detail = current?.error?.message || current?.error || 'Video job failed.';
      throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
    }

    await sleep(opts.pollMs);
  }

  throw new Error(`Timed out waiting for video job completion after ${opts.timeoutMs} ms.`);
}

async function runVideoEdit(args) {
  const opts = parseVideoEditArgs(args);
  if (!opts.input || !opts.prompt) {
    console.error('Usage: node samwell.js video-edit --input <url> --prompt "edit prompt" [--model grok-imagine-video]');
    console.error('   or: node samwell.js video-edit --input <url> --prompt-file <path> [--model grok-imagine-video]');
    process.exit(1);
  }

  console.log(`Submitting video edit with model: ${opts.model}`);
  const submission = await submitXaiVideoEdit(opts);
  const jobId =
    submission?.id ||
    submission?.job_id ||
    submission?.request_id ||
    submission?.data?.id ||
    submission?.data?.request_id ||
    null;
  if (jobId) {
    console.log(`jobId: ${jobId}`);
  }

  const finalResult = await pollXaiVideoResult(opts, submission);
  const outputUrl = pickVideoOutputUrl(finalResult) || pickVideoOutputUrl(submission);

  if (outputUrl) {
    console.log(`VIDEO_EDIT_CONFIRMED`);
    console.log(`OUTPUT_URL: ${outputUrl}`);
  } else {
    console.log('Video edit request accepted, but no output URL was returned yet.');
    console.log(JSON.stringify(finalResult, null, 2));
  }
}

function readPostLog(limit) {
  const capped = Number.isFinite(limit) && limit > 0 ? Math.min(limit, 100) : 20;
  if (!fs.existsSync(POST_LOG_PATH)) {
    return [];
  }

  const raw = fs.readFileSync(POST_LOG_PATH, 'utf8');
  const lines = raw.split(/\r?\n/).filter(Boolean).slice(-capped);
  const parsed = [];
  for (const line of lines) {
    try {
      parsed.push(JSON.parse(line));
    } catch {
      // Ignore malformed historical rows.
    }
  }
  return parsed;
}

function printPostLog(limit) {
  const rows = readPostLog(limit);
  if (!rows.length) {
    console.log('No post log rows found yet.');
    return;
  }

  rows.forEach((row, idx) => {
    console.log(`${idx + 1}. ${row.event || 'unknown'} | ${row.loggedAt || 'n/a'}`);
    if (row.requestId) console.log(`   requestId: ${row.requestId}`);
    if (row.source) console.log(`   source: ${row.source}`);
    if (row.preview) console.log(`   preview: ${row.preview}`);
    if (row.uri) console.log(`   URI: ${row.uri}`);
    if (row.url) console.log(`   URL: ${row.url}`);
    if (row.error) console.log(`   error: ${row.error}`);
  });
}

function parseHeicConvertArgs(args) {
  const opts = {
    input: '',
    outputDir: '',
    recursive: false,
    overwrite: false,
    quality: 90
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--input' || token === '-i') {
      opts.input = args[i + 1] || '';
      i += 1;
      continue;
    }
    if (token === '--output-dir' || token === '--out-dir' || token === '-o') {
      opts.outputDir = args[i + 1] || '';
      i += 1;
      continue;
    }
    if (token === '--quality' || token === '-q') {
      const parsed = Number(args[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 100) {
        opts.quality = Math.round(parsed);
      }
      i += 1;
      continue;
    }
    if (token === '--recursive' || token === '-r') {
      opts.recursive = true;
      continue;
    }
    if (token === '--overwrite') {
      opts.overwrite = true;
      continue;
    }
    if (!opts.input) {
      opts.input = token;
    }
  }

  opts.input = String(opts.input || '').trim();
  opts.outputDir = String(opts.outputDir || '').trim();
  return opts;
}

function isHeicFile(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return ext === '.heic' || ext === '.heif';
}

function collectHeicFiles(inputPath, recursive) {
  const resolved = path.resolve(inputPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Input path not found: ${resolved}`);
  }

  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    if (!isHeicFile(resolved)) {
      throw new Error(`Input is not a .heic/.heif file: ${resolved}`);
    }
    return [resolved];
  }

  if (!stat.isDirectory()) {
    throw new Error(`Input path must be a file or directory: ${resolved}`);
  }

  const out = [];
  const walk = [resolved];

  while (walk.length) {
    const current = walk.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });

    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (recursive) {
          walk.push(full);
        }
        continue;
      }
      if (entry.isFile() && isHeicFile(full)) {
        out.push(full);
      }
    }
  }

  return out.sort((a, b) => a.localeCompare(b));
}

async function convertHeicFile(convert, sourcePath, opts) {
  const inputBuffer = await fs.promises.readFile(sourcePath);
  const outputBuffer = await convert({
    buffer: inputBuffer,
    format: 'JPEG',
    quality: opts.quality / 100
  });

  const baseName = path.basename(sourcePath, path.extname(sourcePath));
  const targetDir = opts.outputDir || path.dirname(sourcePath);
  const outputPath = path.join(targetDir, `${baseName}.jpg`);

  if (!opts.overwrite && fs.existsSync(outputPath)) {
    return { status: 'skipped', outputPath };
  }

  await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.promises.writeFile(outputPath, outputBuffer);
  return { status: 'converted', outputPath };
}

async function runHeicToJpeg(args) {
  const opts = parseHeicConvertArgs(args);
  if (!opts.input) {
    console.error('Usage: node samwell.js heic-to-jpeg <file-or-folder> [--out-dir <folder>] [--quality 1-100] [--recursive] [--overwrite]');
    process.exit(1);
  }

  let convert;
  try {
    convert = require('heic-convert');
  } catch {
    throw new Error('Missing dependency: heic-convert. Run: npm install heic-convert');
  }

  const files = collectHeicFiles(opts.input, opts.recursive);
  if (!files.length) {
    console.log('No .heic/.heif files found for conversion.');
    return;
  }

  let converted = 0;
  let skipped = 0;
  let failed = 0;

  for (const source of files) {
    try {
      const result = await convertHeicFile(convert, source, opts);
      if (result.status === 'skipped') {
        skipped += 1;
        console.log(`SKIPPED: ${source} -> ${result.outputPath} (already exists)`);
      } else {
        converted += 1;
        console.log(`CONVERTED: ${source} -> ${result.outputPath}`);
      }
    } catch (err) {
      failed += 1;
      console.error(`FAILED: ${source} (${err?.message || String(err)})`);
    }
  }

  console.log(`HEIC_CONVERSION_DONE converted=${converted} skipped=${skipped} failed=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDid(value) {
  return String(value || '').startsWith('did:');
}

function isUpstreamFailure(err) {
  const status = Number(err?.status || 0);
  const label = String(err?.error || '');
  return status === 502 || status === 503 || status === 504 ||
    label === 'UpstreamFailure' || label === 'UpstreamTimeout';
}

let publicAppviewAgent = null;
function getPublicAppviewAgent() {
  if (!publicAppviewAgent) {
    publicAppviewAgent = new BskyAgent({ service: PUBLIC_APPVIEW });
  }
  return publicAppviewAgent;
}

// bsky.social's appview proxy intermittently 502s; retry, then read from the public appview.
async function appviewRead(agent, method, params, options = {}) {
  const attempts = options.attempts || 3;
  const delayMs = options.delayMs || 1500;
  let lastErr = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await agent[method](params);
    } catch (err) {
      lastErr = err;
      if (!isUpstreamFailure(err)) throw err;
      if (attempt < attempts) await sleep(delayMs * attempt);
    }
  }

  if (options.allowPublicFallback !== false) {
    try {
      return await getPublicAppviewAgent()[method](params);
    } catch {
      // Fall through to the original upstream error.
    }
  }

  throw lastErr;
}

async function resolveHandle(agent, fallbackHandle) {
  try {
    const profile = await appviewRead(agent, 'getProfile', { actor: agent.session.did });
    return profile?.data?.handle || fallbackHandle;
  } catch {
    return fallbackHandle;
  }
}

async function verifyTopPost(agent, actor, expectedUri, options = {}) {
  const attempts = options.attempts || 6;
  const delayMs = options.delayMs || 2000;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const feed = await appviewRead(agent, 'getAuthorFeed', { actor, limit: 5 });
    const topUri = feed?.data?.feed?.[0]?.post?.uri || null;
    if (topUri === expectedUri) {
      return { verified: true, attempts: attempt };
    }
    if (attempt < attempts) {
      await sleep(delayMs);
    }
  }

  return { verified: false, attempts };
}

async function resolveActorDid(agent, actor) {
  const value = String(actor || '').trim();
  if (!value) {
    throw new Error('Target handle or DID is required.');
  }

  if (isDid(value)) {
    return value;
  }

  const resolved = await appviewRead(agent, 'resolveHandle', { handle: value });
  const did = resolved?.data?.did;
  if (!did) {
    throw new Error(`Could not resolve handle: ${value}`);
  }
  return did;
}

async function getProfileBasics(agent, actor) {
  const profile = await appviewRead(agent, 'getProfile', { actor });
  return {
    did: profile?.data?.did || actor,
    handle: profile?.data?.handle || actor,
    displayName: profile?.data?.displayName || null
  };
}

async function getConvoAvailability(agent, targetDid) {
  const membersParam = encodeURIComponent(targetDid);
  const res = await chatApiCall(
    agent,
    `chat.bsky.convo.getConvoAvailability?members=${membersParam}`,
    'chat.bsky.convo.getConvoAvailability'
  );
  return res || { canChat: false };
}

async function getConvoForMembers(agent, targetDid) {
  const membersParam = encodeURIComponent(targetDid);
  const res = await chatApiCall(
    agent,
    `chat.bsky.convo.getConvoForMembers?members=${membersParam}`,
    'chat.bsky.convo.getConvoForMembers'
  );
  return res?.convo || null;
}

async function getChatServiceToken(agent, lxm) {
  const auth = await agent.com.atproto.server.getServiceAuth({ aud: CHAT_AUD, lxm });
  const token = auth?.data?.token;
  if (!token) {
    throw new Error(`No chat service token returned for ${lxm}`);
  }
  return token;
}

async function chatApiCall(agent, pathname, lxm, body) {
  const token = await getChatServiceToken(agent, lxm);
  const res = await fetch(`${CHAT_BASE}/${pathname}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined
  });

  const raw = await res.text();
  let json = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch {
    // Preserve raw response for troubleshooting.
  }

  if (!res.ok) {
    throw new Error(`${lxm} failed (${res.status}): ${raw || '(no response body)'}`);
  }

  return json;
}

function formatConvoStatus(status) {
  return status || 'unknown';
}

async function checkDmAvailability(agent, actor) {
  const targetDid = await resolveActorDid(agent, actor);
  const target = await getProfileBasics(agent, targetDid);
  const availability = await getConvoAvailability(agent, targetDid);
  let relationship = null;

  try {
    const relRes = await agent.app.bsky.graph.getRelationships({
      actor: agent.session.did,
      others: [targetDid]
    });
    relationship = relRes?.data?.relationships?.[0] || null;
  } catch {
    // Relationship details are helpful but optional.
  }

  console.log(`Target: @${target.handle}${target.displayName ? ` (${target.displayName})` : ''}`);
  console.log(`DID: ${target.did}`);
  console.log(`Can chat: ${availability.canChat ? 'yes' : 'no'}`);

  if (typeof availability.reason === 'string' && availability.reason) {
    console.log(`Availability reason: ${availability.reason}`);
  }
  if (availability?.message) {
    console.log(`Availability message: ${availability.message}`);
  }

  if (relationship) {
    const iFollow = relationship.following ? 'yes' : 'no';
    const followsMe = relationship.followedBy ? 'yes' : 'no';
    console.log(`You follow target: ${iFollow}`);
    console.log(`Target follows you: ${followsMe}`);
  }

  if (availability.convo) {
    console.log(`Conversation ID: ${availability.convo.id}`);
    console.log(`Conversation status: ${formatConvoStatus(availability.convo.status)}`);
  }

  if (!availability.canChat) {
    console.log('DMs are not currently available for this target. Bluesky generally requires mutual follows and chat availability.');
  }
}

async function listDms(agent, limit) {
  const cappedLimit = Number.isFinite(limit) && limit > 0 ? Math.min(limit, 50) : 10;
  const res = await chatApiCall(
    agent,
    `chat.bsky.convo.listConvos?limit=${encodeURIComponent(String(cappedLimit))}`,
    'chat.bsky.convo.listConvos'
  );
  const convos = res?.convos || [];

  if (!convos.length) {
    console.log('No DM conversations found.');
    return;
  }

  convos.forEach((convo, index) => {
    const others = (convo.members || []).filter((member) => member.did !== agent.session.did);
    const label = others
      .map((member) => `@${member.handle || member.did}`)
      .join(', ') || '(self)';
    const lastText = convo.lastMessage && 'text' in convo.lastMessage ? convo.lastMessage.text : '';

    console.log(`${index + 1}. ${label}`);
    console.log(`   convoId: ${convo.id}`);
    console.log(`   status: ${formatConvoStatus(convo.status)} | unread: ${convo.unreadCount}`);
    if (lastText) {
      console.log(`   last: ${lastText}`);
    }
  });
}

async function sendDm(agent, actor, text) {
  const clean = String(text || '').trim();
  if (!clean) {
    throw new Error('DM text cannot be empty.');
  }

  const targetDid = await resolveActorDid(agent, actor);
  const target = await getProfileBasics(agent, targetDid);
  const availability = await getConvoAvailability(agent, targetDid);

  if (!availability.canChat) {
    throw new Error(
      `Cannot DM @${target.handle}. Bluesky chat is unavailable for this target. Mutual follows and chat availability are usually required.`
    );
  }

  const convo = availability.convo || await getConvoForMembers(agent, targetDid);
  if (!convo?.id) {
    throw new Error(`Chat is available for @${target.handle}, but no conversation ID was returned.`);
  }

  if (convo.status === 'request') {
    await chatApiCall(
      agent,
      'chat.bsky.convo.acceptConvo',
      'chat.bsky.convo.acceptConvo',
      { convoId: convo.id }
    );
  }

  const result = await chatApiCall(
    agent,
    'chat.bsky.convo.sendMessage',
    'chat.bsky.convo.sendMessage',
    {
      convoId: convo.id,
      message: { text: clean }
    }
  );

  if (!result?.id) {
    throw new Error('DM send failed: Bluesky did not return a message ID.');
  }

  console.log(`DM sent to @${target.handle}.`);
  console.log(`convoId: ${convo.id}`);
  console.log(`messageId: ${result.id}`);
  console.log(`Sent at: ${result.sentAt}`);
}

async function listNotifications(agent, limit) {
  const cappedLimit = Number.isFinite(limit) && limit > 0 ? Math.min(limit, 100) : 20;
  const res = await appviewRead(agent, 'listNotifications', { limit: cappedLimit }, { allowPublicFallback: false });
  const notifications = res?.data?.notifications || [];
  const checkedAt = new Date().toISOString();

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  console.log(`Notifications checked: ${checkedAt}`);
  console.log(`Fetched: ${notifications.length} | Unread: ${unreadCount}`);

  if (!notifications.length) {
    console.log('No notifications found.');
    return;
  }

  console.log('');

  notifications.forEach((n, index) => {
    const handle = n.author?.handle || n.author?.did || 'unknown';
    const displayName = n.author?.displayName || '';
    const authorLabel = displayName ? `@${handle} (${displayName})` : `@${handle}`;
    const readFlag = n.isRead ? '      ' : '[NEW] ';
    const reason = String(n.reason || '').padEnd(10);
    const at = n.indexedAt || '';

    let detail = '';
    if (n.reason === 'like') {
      const rkey = extractPostRkey(n.reasonSubject || '');
      detail = rkey
        ? `liked your post: https://bsky.app/profile/${agent.session.handle}/post/${rkey}`
        : 'liked your post';
    } else if (n.reason === 'repost') {
      const rkey = extractPostRkey(n.reasonSubject || '');
      detail = rkey
        ? `reposted your post: https://bsky.app/profile/${agent.session.handle}/post/${rkey}`
        : 'reposted your post';
    } else if (n.reason === 'follow') {
      detail = 'followed you';
    } else if (n.reason === 'mention' || n.reason === 'reply' || n.reason === 'quote') {
      const text = n.record?.text ? formatPreview(n.record.text, 120) : '';
      const rkey = extractPostRkey(n.uri || '');
      const postUrl = rkey ? `https://bsky.app/profile/${handle}/post/${rkey}` : '';
      const actionWord = n.reason === 'mention' ? 'mentioned you' : n.reason === 'reply' ? 'replied to you' : 'quoted you';
      detail = [actionWord, text ? `"${text}"` : '', postUrl ? `post: ${postUrl}` : ''].filter(Boolean).join(' — ');
    } else {
      detail = n.reason || 'unknown';
    }

    console.log(`${index + 1}. ${readFlag}${reason} ${authorLabel}`);
    console.log(`   ${detail}`);
    console.log(`   at: ${at}`);
  });

  console.log('');
  console.log(`Summary: ${unreadCount} unread of ${notifications.length} fetched.`);
}

async function loginAgent() {
  const creds = loadCreds();
  const agent = new BskyAgent({ service: 'https://bsky.social' });
  await agent.login({ identifier: creds.identifier, password: creds.app_password });
  return agent;
}

async function loadAttieSignals(agent, options = {}) {
  if (runtimeState.attie && !options.force) {
    return runtimeState.attie;
  }

  const signals = await getAttieSignals(agent, options.did || agent?.session?.did);
  runtimeState.attie = signals;
  runtimeState.attieLoadedAt = signals.fetchedAt;

  if (signals.errors?.length && options.verbose) {
    signals.errors.forEach((msg) => console.warn(`Attie signal warning — ${msg}`));
  }

  return signals;
}

function getAttieState() {
  return runtimeState.attie;
}

// --- Ranking pipeline (placeholders) ---
// Attie signals are loaded and stored, but no ranking logic is wired up yet.

function applyAttieClusterBoost(candidates /* , attie = getAttieState() */) {
  // TODO: boost candidates matching runtimeState.attie.clusters.
  return candidates;
}

function applyAttieTrendingBoost(candidates /* , attie = getAttieState() */) {
  // TODO: boost candidates matching runtimeState.attie.trending topics.
  return candidates;
}

function applyAttieInfluencerBoost(candidates /* , attie = getAttieState() */) {
  // TODO: boost candidates authored by runtimeState.attie.influencers.
  return candidates;
}

// --- Per-post Attie score adjustments ---
// Implementation lives in attieRanking.js so the serverless feed can rank without loading this CLI.

const {
  getPostText,
  matchesTerm,
  applyAttieClusters,
  applyAttieInfluencers,
  applyAttieTrending,
  integrateAttieSignalsIntoRanking,
  setFallbackSignalsProvider
} = require('./attieRanking.js');

setFallbackSignalsProvider(getAttieState);

function computeBaseScore(post) {
  return Number.isFinite(post?.score) ? post.score : 0;
}

async function loadHybridTimeline(agent, options = {}) {
  const attieSignals = getAttieState() || await loadAttieSignals(agent, options);
  const fetched = await fetchTimelineWithFallback(agent, options);

  if (fetched.usedFallback) {
    console.warn(`Hybrid feed: AppView degraded, fell back to ${fetched.source}.`);
    if (fetched.fallbackReason) {
      console.warn(`Hybrid feed: fallback reason — ${fetched.fallbackReason}`);
    }
  }

  return {
    source: fetched.source,
    usedFallback: fetched.usedFallback,
    attieLoadedAt: runtimeState.attieLoadedAt,
    timeline: buildHybridFeed(fetched.posts, attieSignals)
  };
}

function printHybridTimeline(result) {
  console.log(`Source: ${result.source}${result.usedFallback ? ' (fallback)' : ''}`);
  console.log(`Attie signals loaded: ${result.attieLoadedAt || 'none'}`);
  console.log(`Posts ranked: ${result.timeline.length}`);

  if (!result.timeline.length) {
    console.log('No posts returned.');
    return;
  }

  console.log('');
  result.timeline.forEach((entry, index) => {
    const handle = entry.post?.author?.handle || entry.post?.author?.did || 'unknown';
    const text = formatPreview(entry.post?.record?.text || '', 100);
    console.log(`${index + 1}. score ${entry.score} (base ${entry.baseScore} + attie ${entry.attieDelta}) @${handle}`);
    if (text) console.log(`   ${text}`);
  });
}

function rankCandidates(candidates) {
  let ranked = Array.isArray(candidates) ? candidates.slice() : [];
  ranked = applyAttieClusterBoost(ranked);
  ranked = applyAttieTrendingBoost(ranked);
  ranked = applyAttieInfluencerBoost(ranked);

  const attieSignals = getAttieState();
  return ranked.map((post) => {
    const baseScore = computeBaseScore(post);
    return { ...post, baseScore, score: integrateAttieSignalsIntoRanking(post, baseScore, attieSignals) };
  });
}

async function postText(agent, text) {
  const clean = String(text || '').trim();
  if (!clean) throw new Error('Post text cannot be empty.');

  const res = await agent.post({ text: clean, createdAt: new Date().toISOString() });
  if (!res?.uri) {
    throw new Error('Post failed: Bluesky did not return a post URI.');
  }

  const handle = await resolveHandle(agent, agent?.session?.handle || 'unknown');
  const rkey = extractPostRkey(res?.uri);
  if (!rkey) {
    throw new Error('Post failed: Bluesky returned a URI without a post key.');
  }

  const url = `https://bsky.app/profile/${handle}/post/${rkey}`;
  const verification = await verifyTopPost(agent, agent.session.did, res.uri);
  if (!verification.verified) {
    throw new Error(`Post created but top-of-feed verification failed for URI ${res.uri}`);
  }

  console.log(`LIVE on @${handle} (verified top post in ${verification.attempts} check${verification.attempts === 1 ? '' : 's'}).`);
  console.log(`URI: ${res.uri}`);
  console.log(`URL: ${url}`);

  return {
    uri: res.uri,
    url,
    handle,
    verifiedAttempts: verification.attempts
  };
}

function printUsage() {
  console.log('Samwell commands:');
  console.log('');
  console.log('Bluesky:');
  console.log('  node samwell.js post "text"                # post now');
  console.log('  node samwell.js post --stdin                # read post text from STDIN');
  console.log('  node samwell.js post --text-file <path>     # read post text from UTF-8 file');
  console.log('  node samwell.js post-safe --stdin           # post with strict confirmation token');
  console.log('  node samwell.js post-safe --text-file <path> # strict confirmation from UTF-8 file');
  console.log('  node samwell.js cross-post "text"          # post to LinkedIn, then Bluesky');
  console.log('  node samwell.js cross-post-safe --stdin     # strict proof output for both platforms');
  console.log('  node samwell.js post-log [limit]            # show recent post audit rows');
  console.log('  node samwell.js notifications [limit]       # list recent Bluesky notifications');
  console.log('  node samwell.js listen         # interactive posting mode');
  console.log('  node samwell.js check          # verify login only');
  console.log('  node samwell.js dm-check actor # check whether DMs are available');
  console.log('  node samwell.js dm actor "text" # send a Bluesky DM');
  console.log('  node samwell.js dms [limit]    # list recent DM conversations');
  console.log('  node samwell.js attie [did]    # fetch and show Attie signals (feeds, clusters, trending, influencers)');
  console.log('  node samwell.js hybrid-feed [limit] # Attie-ranked timeline with public-appview fallback');
  console.log('  node samwell.js publish-feed [--dry-run] [--no-serve] [--port N] # publish feed generator record and serve it');
  console.log('  node samwell.js deploy-check   # validate did.json, feed skeleton, and published record');
  console.log('  node samwell.js list-feeds     # list all feed definitions');
  console.log('  node samwell.js publish-all [--dry-run] [--no-serve] [--port N] # publish every feed record');
  console.log('  node samwell.js serve-feed <feedId> [--port N] # serve a single feed for debugging');
  console.log('  node samwell.js attie-report <feedId> [limit]  # show Attie signals, dynamic weights, and influence');
  console.log('  node samwell.js autotune-report <feedId>       # metrics, performance score, and autotuned weights');
  console.log('  node samwell.js reset-autotune <feedId>        # clear metrics and revert to static weights');
  console.log('  node samwell.js predict-report <feedId>        # model coefficients, predicted vs actual engagement');
  console.log('  node samwell.js reset-predictor                # delete the trained model, predictions go neutral');
  console.log('  node samwell.js cross-feed-report              # correlations, shared signals, unified weight deltas');
  console.log('  node samwell.js reset-cross-learning           # clear cross-feed snapshots and unified weights');
  console.log('  node samwell.js cooperative-report <feedId>    # Samwell/Attie insight exchange and agreement zones');
  console.log('  node samwell.js reset-cooperative              # clear cooperative snapshots and adjustments');
  console.log('  node samwell.js cotraining-report <feedId>     # latent factors, gradients, model co-evolution');
  console.log('  node samwell.js reset-cotraining               # clear co-training, shadow Attie, and predictive model');
  console.log('  node samwell.js temporal-report <feedId>       # multi-week averages, seasonality, drift');
  console.log('  node samwell.js reset-temporal [feedId]        # clear long-term memory');
  console.log('  node samwell.js meta-report <feedId>           # learning-subsystem analysis and meta adjustments');
  console.log('  node samwell.js reset-meta [feedId]            # clear meta memory and adjustments');
  console.log('');
  console.log('Fastmail:');
  console.log('  node samwell.js fastmail [limit]            # list recent Fastmail inbox messages');
  console.log('  node samwell.js fastmail-source             # show Fastmail credential source (no secret output)');
  console.log('  node samwell.js trash-carsandbids           # trash Cars and Bids emails via Fastmail JMAP');
  console.log('');
  console.log('Media:');
  console.log('  node samwell.js video-edit --input <file-or-url> --prompt "text" [--model grok-imagine-video]');
  console.log('  node samwell.js heic-to-jpeg <file-or-folder> [--out-dir <folder>] [--quality 1-100] [--recursive] [--overwrite]');
}

function getFastmailSourceInfo() {
  const envPath = fs.existsSync(path.resolve(__dirname, '.env'))
    ? path.resolve(__dirname, '.env')
    : path.resolve(__dirname, 'fastmail-jmap', '.env');
  const envExists = fs.existsSync(envPath);
  const envText = envExists ? fs.readFileSync(envPath, 'utf8') : '';
  const hasTokenInFile = /^FASTMAIL_JMAP_TOKEN=/m.test(envText);
  const hasTokenInProcess = Boolean(process.env.FASTMAIL_JMAP_TOKEN);

  return {
    envPath,
    envExists,
    hasTokenInFile,
    hasTokenInProcess
  };
}

function printFastmailSource() {
  const info = getFastmailSourceInfo();
  console.log('Fastmail credential source');
  console.log(`Env file: ${info.envPath}`);
  console.log(`Env file exists: ${info.envExists ? 'yes' : 'no'}`);
  console.log(`FASTMAIL_JMAP_TOKEN in env file: ${info.hasTokenInFile ? 'yes' : 'no'}`);
  console.log(`FASTMAIL_JMAP_TOKEN in process env: ${info.hasTokenInProcess ? 'yes' : 'no'}`);
  console.log('Secret value is intentionally not printed.');
}

function readAllStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

async function resolvePostText(args) {
  if (!args.length) return { text: '', source: 'args' };

  if (args[0] === '--stdin') {
    const input = await readAllStdin();
    return { text: String(input || '').trim(), source: 'stdin' };
  }

  if (args[0] === '--text-file') {
    const filePath = args[1];
    if (!filePath) {
      throw new Error('Usage: node samwell.js post --text-file <path>');
    }
    const resolved = path.resolve(filePath);
    return {
      text: String(fs.readFileSync(resolved, 'utf8') || '').trim(),
      source: `text-file:${resolved}`
    };
  }

  return { text: args.join(' ').trim(), source: 'args' };
}

function loadLinkedInSettings() {
  if (!fs.existsSync(LINKEDIN_CREDS_FILE)) {
    return {};
  }

  try {
    return JSON.parse(fs.readFileSync(LINKEDIN_CREDS_FILE, 'utf8')) || {};
  } catch {
    return {};
  }
}

function getDefaultLinkedInPageId() {
  const settings = loadLinkedInSettings();
  const value = settings?.org_id;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function buildLinkedInPostUrl(postId) {
  const value = String(postId || '').trim();
  if (!value) {
    return null;
  }

  const shareId = value.replace('urn:li:ugcPost:', 'urn:li:share:');
  return `https://www.linkedin.com/feed/update/${encodeURIComponent(shareId)}/`;
}

async function resolveCrossPostRequest(args) {
  const opts = {
    mode: 'auto',
    pageId: '',
    visibility: 'PUBLIC',
    source: 'args',
    textTokens: [],
    textFile: '',
    dryRun: false
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--stdin') {
      opts.source = 'stdin';
      continue;
    }
    if (token === '--text-file') {
      opts.source = 'text-file';
      opts.textFile = args[i + 1] || '';
      i += 1;
      continue;
    }
    if (token === '--linkedin-company') {
      opts.mode = 'company';
      continue;
    }
    if (token === '--linkedin-personal') {
      opts.mode = 'personal';
      continue;
    }
    if (token === '--page' || token === '--linkedin-page') {
      opts.pageId = args[i + 1] || '';
      opts.mode = 'company';
      i += 1;
      continue;
    }
    if (token === '--connections') {
      opts.visibility = 'connections';
      continue;
    }
    if (token === '--members') {
      opts.visibility = 'members';
      continue;
    }
    if (token === '--private') {
      opts.visibility = 'private';
      continue;
    }
    if (token === '--dry-run') {
      opts.dryRun = true;
      continue;
    }
    opts.textTokens.push(token);
  }

  let text = '';
  if (opts.source === 'stdin') {
    text = String(await readAllStdin() || '').trim();
  } else if (opts.source === 'text-file') {
    if (!opts.textFile) {
      throw new Error('Usage: node samwell.js cross-post --text-file <path>');
    }
    const resolved = path.resolve(opts.textFile);
    text = String(fs.readFileSync(resolved, 'utf8') || '').trim();
    opts.source = `text-file:${resolved}`;
  } else {
    text = opts.textTokens.join(' ').trim();
  }

  return { text, options: opts };
}

async function postToLinkedInWithFallback(text, options = {}) {
  const clean = String(text || '').trim();
  if (!clean) {
    throw new Error('LinkedIn post text cannot be empty.');
  }

  const mode = options.mode || 'auto';
  const pageId = options.pageId || getDefaultLinkedInPageId();
  const visibility = options.visibility || 'PUBLIC';

  if (mode === 'company' || (mode === 'auto' && pageId)) {
    if (!pageId) {
      throw new Error(
        'LinkedIn company posting requested, but no page ID is configured. Use --page <id> or set org_id in C:/Users/Jeff/Samwell-Home/credentials/linkedin.json.'
      );
    }

    try {
      const result = await postToPage(clean, pageId, visibility);
      return {
        target: 'company',
        id: result.id,
        author: result.author,
        visibility: result.visibility,
        url: buildLinkedInPostUrl(result.id)
      };
    } catch (err) {
      if (mode === 'company') {
        throw err;
      }
      console.warn(`LinkedIn company post failed, falling back to personal profile: ${err.message || String(err)}`);
    }
  }

  const personalVisibility = visibility === 'members'
    ? 'private'
    : visibility === 'connections'
      ? 'connections'
      : 'PUBLIC';
  const result = await postUpdate(clean, personalVisibility);
  return {
    target: 'personal',
    id: result.id,
    author: result.author,
    visibility: result.visibility,
    url: buildLinkedInPostUrl(result.id)
  };
}

async function crossPost(agent, text, source, options = {}) {
  const clean = String(text || '').trim();
  if (!clean) {
    throw new Error('Cross-post text cannot be empty.');
  }

  if (options.dryRun) {
    const pageId = options.pageId || getDefaultLinkedInPageId();
    const linkedinTarget = options.mode === 'personal'
      ? 'personal'
      : options.mode === 'company'
        ? `company:${pageId || 'missing-page-id'}`
        : pageId
          ? `company:${pageId} (auto)`
          : 'personal (auto)';
    console.log('CROSS_POST_DRY_RUN');
    console.log(`LinkedIn target: ${linkedinTarget}`);
    console.log(`LinkedIn visibility: ${options.visibility}`);
    console.log(`Bluesky source: ${source}`);
    console.log(`Preview: ${formatPreview(clean)}`);
    return null;
  }

  const linkedin = await postToLinkedInWithFallback(clean, options);
  console.log('LINKEDIN_POST_CONFIRMED');
  console.log(`LINKEDIN_TARGET: ${linkedin.target}`);
  console.log(`LINKEDIN_POST_ID: ${linkedin.id}`);
  if (linkedin.url) {
    console.log(`LINKEDIN_POST_URL: ${linkedin.url}`);
  }

  const bluesky = await postWithAudit(agent, clean, source);
  return { linkedin, bluesky };
}

async function crossPostSafe(agent, text, source, options = {}) {
  try {
    const result = await crossPost(agent, text, source, options);
    if (!result?.bluesky?.uri || !result?.bluesky?.url) {
      throw new Error('Cross-post completed without Bluesky proof.');
    }
    if (!result?.linkedin?.id) {
      throw new Error('Cross-post completed without LinkedIn proof.');
    }

    console.log('CROSS_POST_CONFIRMED');
    console.log(`PROOF_URI: ${result.bluesky.uri}`);
    console.log(`PROOF_URL: ${result.bluesky.url}`);
    console.log(`LINKEDIN_POST_ID: ${result.linkedin.id}`);
    if (result.linkedin.url) {
      console.log(`LINKEDIN_POST_URL: ${result.linkedin.url}`);
    }
    return result;
  } catch (err) {
    console.log('CROSS_POST_NOT_CONFIRMED');
    throw err;
  }
}

async function postWithAudit(agent, text, source) {
  const clean = String(text || '').trim();
  const requestId = `post-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const preview = formatPreview(clean);

  appendPostLog({
    event: 'attempt',
    requestId,
    source,
    preview,
    textLength: clean.length
  });

  try {
    const result = await postText(agent, clean);
    appendPostLog({
      event: 'success',
      requestId,
      source,
      preview,
      textLength: clean.length,
      uri: result.uri,
      url: result.url,
      verifiedAttempts: result.verifiedAttempts
    });
    return result;
  } catch (err) {
    appendPostLog({
      event: 'error',
      requestId,
      source,
      preview,
      textLength: clean.length,
      error: err?.message || String(err)
    });
    throw err;
  }
}

async function postSafe(agent, text, source) {
  try {
    const result = await postWithAudit(agent, text, source);
    if (!result?.uri || !result?.url) {
      throw new Error('Post command completed without URI/URL proof.');
    }

    console.log('POST_CONFIRMED');
    console.log(`PROOF_URI: ${result.uri}`);
    console.log(`PROOF_URL: ${result.url}`);
    return result;
  } catch (err) {
    console.log('POST_NOT_CONFIRMED');
    throw err;
  }
}

async function listenMode(agent) {
  console.log('Samwell is listening.');
  console.log('Type a post and press Enter to publish.');
  console.log('Commands: /exit, /quit, /help');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'samwell> ' });
  rl.prompt();

  rl.on('line', async (line) => {
    const input = line.trim();

    if (!input) {
      rl.prompt();
      return;
    }

    if (input === '/exit' || input === '/quit') {
      rl.close();
      return;
    }

    if (input === '/help') {
      console.log('Enter any text to post it to Bluesky.');
      console.log('Use /exit to quit.');
      rl.prompt();
      return;
    }

    try {
      await postWithAudit(agent, input, 'listen');
    } catch (err) {
      console.error('Post failed:', err.message || String(err));
    }
    rl.prompt();
  });

  rl.on('close', () => {
    console.log('Samwell offline.');
    process.exit(0);
  });
}

async function main() {
  const [,, cmd, ...args] = process.argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printUsage();
    return;
  }

  if (cmd === 'post-log') {
    const limit = args[0] ? Number(args[0]) : 20;
    printPostLog(limit);
    return;
  }

  if (cmd === 'video-edit') {
    await runVideoEdit(args);
    return;
  }

  if (cmd === 'heic-to-jpeg' || cmd === 'convert-heic' || cmd === 'heic2jpg') {
    await runHeicToJpeg(args);
    return;
  }

  let agent;
  try {
    agent = await loginAgent();
  } catch (err) {
    const msg = err?.message || String(err);
    if (/identifier|password|auth|invalid/i.test(msg)) {
      console.error('Auth failed. Check identifier and app_password in your Bluesky credentials.');
    }
    throw err;
  }

  if (cmd === 'check') {
    console.log(`Auth OK as ${agent.session.handle}`);
    return;
  }

  if (cmd === 'post') {
    const { text, source } = await resolvePostText(args);
    if (!text) {
      console.error('Usage: node samwell.js post "text"');
      console.error('   or: node samwell.js post --stdin');
      console.error('   or: node samwell.js post --text-file <path>');
      process.exit(1);
    }
    await postWithAudit(agent, text, source);
    return;
  }

  if (cmd === 'post-safe') {
    const { text, source } = await resolvePostText(args);
    if (!text) {
      console.error('Usage: node samwell.js post-safe --stdin');
      console.error('   or: node samwell.js post-safe --text-file <path>');
      console.error('   or: node samwell.js post-safe "text"');
      process.exit(1);
    }
    await postSafe(agent, text, source);
    return;
  }

  if (cmd === 'cross-post' || cmd === 'post-both') {
    const { text, options } = await resolveCrossPostRequest(args);
    if (!text) {
      console.error('Usage: node samwell.js cross-post "text"');
      console.error('   or: node samwell.js cross-post --stdin');
      console.error('   or: node samwell.js cross-post --text-file <path>');
      console.error('Optional LinkedIn flags: --linkedin-company | --linkedin-personal | --page <id> | --connections | --members | --dry-run');
      process.exit(1);
    }
    await crossPost(agent, text, options.source, options);
    return;
  }

  if (cmd === 'cross-post-safe' || cmd === 'post-both-safe') {
    const { text, options } = await resolveCrossPostRequest(args);
    if (!text) {
      console.error('Usage: node samwell.js cross-post-safe --stdin');
      console.error('   or: node samwell.js cross-post-safe --text-file <path>');
      console.error('   or: node samwell.js cross-post-safe "text"');
      console.error('Optional LinkedIn flags: --linkedin-company | --linkedin-personal | --page <id> | --connections | --members | --dry-run');
      process.exit(1);
    }
    await crossPostSafe(agent, text, options.source, options);
    return;
  }

  if (cmd === 'listen') {
    await listenMode(agent);
    return;
  }

  if (cmd === 'dm-check') {
    const actor = args[0];
    if (!actor) {
      console.error('Usage: node samwell.js dm-check actor');
      process.exit(1);
    }
    await checkDmAvailability(agent, actor);
    return;
  }

  if (cmd === 'dm') {
    const [actor, ...messageParts] = args;
    const text = messageParts.join(' ').trim();
    if (!actor || !text) {
      console.error('Usage: node samwell.js dm actor "text"');
      process.exit(1);
    }
    await sendDm(agent, actor, text);
    return;
  }

  if (cmd === 'dms') {
    const limit = args[0] ? Number(args[0]) : 10;
    await listDms(agent, limit);
    return;
  }

  if (cmd === 'notifications') {
    const limit = args[0] ? Number(args[0]) : 20;
    await listNotifications(agent, limit);
    return;
  }

  if (cmd === 'attie') {
    const signals = await loadAttieSignals(agent, { did: args[0], force: true, verbose: true });
    console.log(JSON.stringify(signals, null, 2));
    return;
  }

  if (cmd === 'hybrid-feed') {
    const limit = args[0] ? Number(args[0]) : 30;
    const result = await loadHybridTimeline(agent, { limit, force: true });
    printHybridTimeline(result);
    return;
  }

  if (cmd === 'publish-feed') {
    const dryRun = args.includes('--dry-run');
    const noServe = args.includes('--no-serve');
    const skipValidation = args.includes('--allow-local');
    const portArg = args[args.indexOf('--port') + 1];
    const port = args.includes('--port') && portArg ? Number(portArg) : feedGeneratorConfig.port;

    const host = validateHostname();
    if (!host.ok && !skipValidation) {
      console.error('Cannot publish: hostname is not publicly reachable over HTTPS.');
      host.problems.forEach((problem) => console.error(`  - ${problem}`));
      console.error('');
      printDeploymentInstructions();
      console.error('');
      console.error('Re-run with --allow-local to publish anyway (local testing only).');
      process.exitCode = 1;
      return;
    }

    if (host.ok) {
      const didCheck = await validateDidDocument();
      if (!didCheck.ok && !skipValidation) {
        console.error(`Cannot publish: did:web document check failed — ${didCheck.message}`);
        console.error(`  Checked: ${didCheck.url}`);
        console.error('Deploy the service first, then re-run. Use --allow-local to override.');
        process.exitCode = 1;
        return;
      }
      console.log(`did:web check: ${didCheck.message}`);
    }

    const published = await publishFeedGenerator(agent, { dryRun });

    if (noServe) {
      printDeploymentInstructions();
      return;
    }

    await loadAttieSignals(agent, { verbose: true }).catch((err) => {
      console.warn(`Attie signals unavailable: ${err?.message || err}`);
    });

    await startFeedServer({ agent, port, getAttieSignals: getAttieState });
    console.log(`Feed URI: ${published.feedUri}`);
    console.log('Press Ctrl+C to stop the feed server.');
    return new Promise(() => {});
  }

  if (cmd === 'deploy-check') {
    const result = await runDeployCheck(agent);
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'meta-report') {
    const feed = args[0] ? getFeedById(args[0]) : null;
    if (!feed) {
      console.error('Usage: node samwell.js meta-report <feedId>');
      console.error(`Available: ${listFeedIds().join(', ')}`);
      process.exitCode = 1;
      return;
    }

    const snapshots = samwellMeta.getMetaMemory(feed.id);
    const profile = samwellMeta.analyzeLearningSubsystems(snapshots);

    console.log(`Meta-learning report: ${feed.id} (${feed.displayName})`);
    console.log(`Snapshots: ${snapshots.length} (min ${samwellMeta.MIN_META_SAMPLES} to analyze)`);
    console.log('');

    if (!profile.applied) {
      console.log(`Not enough meta memory: ${profile.reason}`);
      console.log('Serve the feed repeatedly to accumulate learning-subsystem statistics.');
      return;
    }

    console.log('Learning subsystem analysis (normalized -1..1):');
    console.log(`  fast-layer volatility:    ${profile.fastVolatility}   (variance of predictive deltas)`);
    console.log(`  slow-layer inertia:       ${profile.slowInertia}   (1 - |drift/performance coupling|)`);
    console.log(`  cooperative stability:    ${profile.cooperativeStability}   (agreement vs divergence)`);
    console.log(`  co-training stability:    ${profile.coTrainingStability}   (gradient/shadow saturation)`);
    console.log(`  cross-feed coherence:     ${profile.crossFeedCoherence}`);
    console.log('');
    console.log('Detail:');
    console.log(`  predictive variance:      ${profile.detail.predictiveVariance}`);
    console.log(`  drift/perf coupling:      ${profile.detail.driftPerformanceCoupling}`);
    console.log(`  agreement / divergence:   ${profile.detail.agreement} / ${profile.detail.divergence}`);
    console.log(`  coefficient saturation:   ${profile.detail.coefficientSaturation}`);
    console.log(`  shadow saturation:        ${profile.detail.shadowSaturation}`);
    console.log('');

    const adjustments = samwellMeta.deriveMetaAdjustments(profile);
    console.log(`Meta adjustments (capped +/-${Math.round(samwellMeta.MAX_META_ADJUSTMENT * 100)}%):`);
    console.log(`  predictive learning rate: x${adjustments.predictiveLearningRate.toFixed(4)}`);
    console.log(`  autotune cap:             x${adjustments.autotuneCapMultiplier.toFixed(4)}`);
    console.log(`  cooperative cap:          x${adjustments.cooperativeCapMultiplier.toFixed(4)}`);
    console.log(`  co-training gradient:     x${adjustments.coTrainingGradientMultiplier.toFixed(4)}`);
    console.log(`  temporal drift:           x${adjustments.temporalDriftMultiplier.toFixed(4)}`);
    console.log(`  cross-feed blend:         x${adjustments.crossFeedBlendMultiplier.toFixed(4)}`);
    console.log(`  cooperative blend:        x${adjustments.cooperativeBlendMultiplier.toFixed(4)}`);
    console.log('');

    const signals = getAttieState();
    const histories = {};
    samwellFeeds.forEach((f) => { histories[f.id] = getHistoricalMetrics(f.id); });
    const crossProfile = samwellCrossLearning.aggregateCrossFeedMetrics(histories);
    const model = samwellPredictor.loadPredictiveModel({ force: true });
    const dyn = dynamicAttieWeights(signals, feed, feed.scorer?.staticConfig);
    const tuned = autotuneWeights(feed, signals, histories[feed.id], feed.scorer?.staticConfig, {
      capMultiplier: adjustments.autotuneCapMultiplier
    });
    const crossAdj = samwellCrossLearning.deriveCrossFeedAdjustments(crossProfile, feed);
    const unified = samwellCrossLearning.mergeFeedIntelligence(dyn, tuned, model, crossAdj);
    const merged = samwellMeta.mergeMetaIntelligence(unified, adjustments);

    console.log('Hierarchical weight deltas (fast -> slow -> meta):');
    console.log(`  before: clusters=${JSON.stringify(merged.meta.before.clusterWeights)} trend=${merged.meta.before.trendingWeight} infl=${merged.meta.before.influencerWeight}`);
    console.log(`  after:  clusters=${JSON.stringify(merged.clusterWeights)} trend=${merged.trendingWeight} infl=${merged.influencerWeight}`);
    return;
  }

  if (cmd === 'reset-meta') {
    const target = args[0] ? getFeedById(args[0])?.id : null;
    const result = samwellMeta.clearMetaMemory(target);
    console.log(result.removed
      ? `Cleared ${result.removed} meta snapshots${target ? ` for ${target}` : ''}.`
      : 'No meta memory to clear.');
    console.log(`  file: ${result.path} (${result.remaining} snapshots remain)`);
    console.log('Meta adjustments reset; all learning layers revert to their configured caps.');
    return;
  }

  if (cmd === 'temporal-report') {
    const feed = args[0] ? getFeedById(args[0]) : null;
    if (!feed) {
      console.error('Usage: node samwell.js temporal-report <feedId>');
      console.error(`Available: ${listFeedIds().join(', ')}`);
      process.exitCode = 1;
      return;
    }

    const profile = samwellTemporal.aggregateTemporalMemory(feed.id);
    console.log(`Temporal report: ${feed.id} (${feed.displayName})`);
    console.log('');

    if (!profile.applied) {
      console.log(`No temporal memory yet: ${profile.reason}`);
      console.log('Serve the feed over multiple weeks to build long-term memory.');
      return;
    }

    console.log(`Weeks tracked: ${profile.weeks} (${profile.snapshots} snapshots)`);
    console.log(`Week keys: ${profile.weekKeys.join(', ')}`);
    console.log('');
    console.log('Moving averages:');
    console.log(`  4-week:  clusters=${JSON.stringify(profile.movingAverages.fourWeek.clusterWeights)} trend=${profile.movingAverages.fourWeek.trendingWeight} infl=${profile.movingAverages.fourWeek.influencerWeight} coherence=${profile.movingAverages.fourWeek.coherence} perf=${profile.movingAverages.fourWeek.performanceScore}`);
    console.log(`  12-week: clusters=${JSON.stringify(profile.movingAverages.twelveWeek.clusterWeights)} trend=${profile.movingAverages.twelveWeek.trendingWeight} infl=${profile.movingAverages.twelveWeek.influencerWeight} coherence=${profile.movingAverages.twelveWeek.coherence} perf=${profile.movingAverages.twelveWeek.performanceScore}`);
    console.log('');
    console.log('Seasonal trends:');
    console.log(`  weekday avg: ${profile.seasonal.weekdayAverage} (${profile.seasonal.weekdaySamples} samples)`);
    console.log(`  weekend avg: ${profile.seasonal.weekendAverage} (${profile.seasonal.weekendSamples} samples)`);
    console.log(`  weekend lift: ${profile.seasonal.weekendLift}`);
    console.log(`  month-of-year: ${JSON.stringify(profile.seasonal.monthAverages)}`);
    console.log('');
    console.log(`Persistent latent factors (>=${samwellTemporal.PERSISTENCE_WEEKS} weeks at >=${samwellTemporal.PERSISTENCE_THRESHOLD}):`);
    if (!profile.persistentFactors.length) {
      console.log('  none');
    } else {
      profile.persistentFactors.forEach((f) => {
        console.log(`  ${f.name.padEnd(22)} weeks=${f.weeks} avgStrength=${f.averageStrength}`);
      });
    }
    console.log('');
    console.log('Long-term drift (normalized -1..1):');
    console.log(`  clusters:    ${JSON.stringify(profile.drift.clusters)}`);
    console.log(`  trending:    ${profile.drift.trending}`);
    console.log(`  influencer:  ${profile.drift.influencer}`);
    console.log(`  coherence:   ${profile.drift.coherence}`);
    console.log(`  performance: ${profile.drift.performance}`);
    console.log('');

    const adjustments = samwellTemporal.deriveTemporalAdjustments(profile, feed);
    console.log(`Temporal adjustments (capped +/-${Math.round(samwellTemporal.MAX_TEMPORAL_ADJUSTMENT * 100)}% per week):`);
    if (!adjustments.applied) {
      console.log(`  not applied: ${adjustments.reason}`);
      return;
    }
    console.log(`  clusters:   ${Object.entries(adjustments.clusterMultipliers).map(([k, v]) => `${k}=x${Number(v).toFixed(4)}`).join(', ') || 'none'}`);
    console.log(`  trending:   x${adjustments.trendingMultiplier.toFixed(4)}`);
    console.log(`  influencer: x${adjustments.influencerMultiplier.toFixed(4)}`);
    console.log(`  predictive: x${adjustments.predictiveMultiplier.toFixed(4)}`);
    console.log(`  sources:    ${Object.entries(adjustments.sourceMultipliers).map(([k, v]) => `${k}=x${Number(v).toFixed(4)}`).join(', ') || 'none'}`);
    return;
  }

  if (cmd === 'reset-temporal') {
    const target = args[0] ? getFeedById(args[0])?.id : null;
    const result = samwellTemporal.clearTemporalMemory(target);
    console.log(result.removed
      ? `Cleared ${result.removed} temporal snapshots${target ? ` for ${target}` : ''}.`
      : 'No temporal memory to clear.');
    console.log(`  file: ${result.path} (${result.remaining} snapshots remain)`);
    console.log('Long-term adjustments reset; weights revert to co-training output.');
    return;
  }

  if (cmd === 'cotraining-report') {
    const feed = args[0] ? getFeedById(args[0]) : null;
    if (!feed) {
      console.error('Usage: node samwell.js cotraining-report <feedId>');
      console.error(`Available: ${listFeedIds().join(', ')}`);
      process.exitCode = 1;
      return;
    }

    const rawSignals = getAttieState() || await loadAttieSignals(agent).catch(() => null);
    const shadowBefore = samwellCoTraining.readShadow();
    const signals = samwellCoTraining.mergeShadowAttie(rawSignals, shadowBefore);

    const histories = {};
    samwellFeeds.forEach((f) => { histories[f.id] = getHistoricalMetrics(f.id); });

    const crossProfile = samwellCrossLearning.aggregateCrossFeedMetrics(histories);
    const model = samwellPredictor.loadPredictiveModel({ force: true });
    const dynamic = dynamicAttieWeights(signals, feed, feed.scorer?.staticConfig);
    const tuned = autotuneWeights(feed, signals, histories[feed.id], feed.scorer?.staticConfig);
    const crossAdj = samwellCrossLearning.deriveCrossFeedAdjustments(crossProfile, feed);
    const unified = samwellCrossLearning.mergeFeedIntelligence(dynamic, tuned, model, crossAdj);

    const samwellInsights = samwellExchange.extractSamwellInsights(feed.id, unified, model, crossProfile);
    const attieInsights = samwellExchange.extractAttieInsights(signals);
    const latent = samwellCoTraining.deriveSharedLatentFactors(samwellInsights, attieInsights);
    const gradients = samwellCoTraining.computeCrossAgentGradients(latent);

    console.log(`Co-training report: ${feed.id} (${feed.displayName})`);
    console.log(`Snapshots recorded: ${getCoTrainingSnapshots(0, feed.id).length}`);
    console.log(`Shadow model: ${samwellCoTraining.SHADOW_PATH}`);
    console.log('');

    if (!latent.applied) {
      console.log(`Co-training not available: ${latent.reason}`);
      return;
    }

    console.log('Shared latent factors (normalized -1..1):');
    Object.entries(latent.factors).forEach(([name, value]) => {
      console.log(`  ${name.padEnd(22)} ${Number(value).toFixed(4)}`);
    });
    console.log(`  ${'coherence'.padEnd(22)} ${latent.coherence}`);
    console.log('');
    console.log(`Cross-agent gradients (capped +/-${samwellCoTraining.MAX_GRADIENT}):`);
    Object.entries(gradients.gradients).forEach(([name, value]) => {
      const direction = value > 0 ? 'agree' : value < 0 ? 'diverge' : 'neutral';
      console.log(`  ${name.padEnd(22)} ${value >= 0 ? '+' : ''}${Number(value).toFixed(6)}  (${direction})`);
    });
    console.log('');

    const samwellUpdate = samwellCoTraining.updateSamwellModel(model, gradients, { persist: false });
    console.log(`Predictive model changes (capped +/-${Math.round(samwellCoTraining.MAX_COEF_CHANGE * 100)}%):`);
    if (!samwellUpdate.updated) {
      console.log(`  skipped: ${samwellUpdate.reason}`);
    } else {
      const names = model.featureNames || [];
      Object.entries(samwellUpdate.deltas).forEach(([feature, delta]) => {
        const index = names.indexOf(feature);
        const before = Number(samwellUpdate.before[index] || 0);
        console.log(`  ${feature.padEnd(20)} ${before.toFixed(4)} -> ${(before + delta).toFixed(4)}  (${delta >= 0 ? '+' : ''}${delta.toFixed(6)})`);
      });
      if (!Object.keys(samwellUpdate.deltas).length) console.log('  no matching features');
    }
    console.log('');

    const shadowUpdate = samwellCoTraining.updateAttieShadowModel(rawSignals, gradients, { persist: false });
    console.log('Attie shadow model changes (local only, never written back to Attie):');
    if (!shadowUpdate.updated) {
      console.log(`  skipped: ${shadowUpdate.reason}`);
    } else {
      console.log(`  version: ${shadowBefore?.version || 0} -> ${shadowUpdate.shadow.version}`);
      console.log(`  clusters:  ${JSON.stringify(shadowUpdate.shadow.clusterStrengths)}`);
      console.log(`  trending:  ${JSON.stringify(shadowUpdate.shadow.trendingStrengths)}`);
      console.log(`  density:   ${shadowUpdate.shadow.influencerDensity} (${shadowUpdate.deltas.influencerDensity >= 0 ? '+' : ''}${shadowUpdate.deltas.influencerDensity})`);
    }
    console.log('');
    console.log('Unified co-training deltas:');
    const changedCoefs = Object.values(samwellUpdate.deltas || {}).filter((v) => v !== 0).length;
    const changedClusters = shadowUpdate.updated
      ? Object.values(shadowUpdate.deltas.clusters || {}).filter((v) => v !== 0).length
      : 0;
    console.log(`  coherence: ${latent.coherence}`);
    console.log(`  samwell:   ${changedCoefs} coefficient(s) changed`);
    console.log(`  attie:     ${changedClusters} cluster strength(s) changed`);

    recordCoTrainingSnapshot(feed.id, {
      latentFactors: latent.factors,
      coherence: latent.coherence,
      gradients: gradients.gradients,
      predictiveDeltas: samwellUpdate.deltas || {},
      shadowDeltas: shadowUpdate.deltas || {},
      shadowVersion: shadowUpdate.shadow?.version || 0,
      note: 'cli cotraining-report'
    });
    return;
  }

  if (cmd === 'reset-cotraining') {
    const snaps = clearCoTrainingSnapshots();
    const shadow = samwellCoTraining.resetCoTraining();
    const modelReset = samwellPredictor.resetPredictiveModel();

    console.log(snaps.removed ? `Cleared ${snaps.removed} co-training snapshots.` : 'No co-training snapshots to clear.');
    console.log(shadow.removed ? `Deleted Attie shadow model: ${shadow.path}` : `No Attie shadow model at ${shadow.path}`);
    console.log(modelReset.removed ? `Deleted predictive model: ${modelReset.path}` : `No predictive model at ${modelReset.path}`);
    console.log('Co-training reset; both agents revert to pre-co-training state.');
    return;
  }

  if (cmd === 'cooperative-report') {
    const feed = args[0] ? getFeedById(args[0]) : null;
    if (!feed) {
      console.error('Usage: node samwell.js cooperative-report <feedId>');
      console.error(`Available: ${listFeedIds().join(', ')}`);
      process.exitCode = 1;
      return;
    }

    const signals = getAttieState() || await loadAttieSignals(agent).catch(() => null);
    const histories = {};
    samwellFeeds.forEach((f) => { histories[f.id] = getHistoricalMetrics(f.id); });

    const crossProfile = samwellCrossLearning.aggregateCrossFeedMetrics(histories);
    const model = samwellPredictor.loadPredictiveModel({ force: true });
    const dynamic = dynamicAttieWeights(signals, feed, feed.scorer?.staticConfig);
    const tuned = autotuneWeights(feed, signals, histories[feed.id], feed.scorer?.staticConfig);
    const crossAdj = samwellCrossLearning.deriveCrossFeedAdjustments(crossProfile, feed);
    const unified = samwellCrossLearning.mergeFeedIntelligence(dynamic, tuned, model, crossAdj);

    const samwellInsights = samwellExchange.extractSamwellInsights(feed.id, unified, model, crossProfile);
    const attieInsights = samwellExchange.extractAttieInsights(signals);
    const cooperative = samwellExchange.mergeAgentInsights(samwellInsights, attieInsights);
    const coopWeights = samwellExchange.applyCooperativeAdjustments(unified, cooperative);

    console.log(`Cooperative report: ${feed.id} (${feed.displayName})`);
    console.log(`Snapshots recorded: ${getCooperativeSnapshots(0, feed.id).length}`);
    console.log('');
    console.log('Samwell insights (normalized -1..1):');
    console.log(`  clusters:   ${JSON.stringify(samwellInsights.clusters)}`);
    console.log(`  trending:   ${JSON.stringify(samwellInsights.trending)}`);
    console.log(`  influencers:${JSON.stringify(samwellInsights.influencers)}`);
    console.log(`  predictive: ${samwellInsights.predictiveCoefficients.map((c) => `${c.name}=${c.strength}`).join(', ') || 'none (model untrained)'}`);
    console.log(`  shared:     ${JSON.stringify(samwellInsights.sharedSignals)}`);
    console.log('');
    console.log('Attie insights (normalized -1..1):');
    if (!attieInsights.available) {
      console.log('  unavailable (no Attie signals loaded)');
    } else {
      console.log(`  clusters:   ${JSON.stringify(attieInsights.clusters)}`);
      console.log(`  trending:   ${JSON.stringify(attieInsights.trending)}`);
      console.log(`  influencers:${JSON.stringify(attieInsights.influencers)}`);
      console.log(`  influencer graph density: ${attieInsights.influencerDensity}`);
      console.log(`  attie feeds: ${JSON.stringify(attieInsights.feedPerformance)}`);
    }
    console.log('');

    if (!cooperative.applied) {
      console.log(`Cooperative adjustments not applied: ${cooperative.reason}`);
      return;
    }

    console.log(`Consensus: ${cooperative.consensus} (agreement=${cooperative.agreementZones.length}, divergence=${cooperative.divergenceZones.length})`);
    console.log('');
    console.log('Agreement zones (both agents emphasize):');
    if (!cooperative.agreementZones.length) {
      console.log('  none');
    } else {
      cooperative.agreementZones.forEach((z) => {
        console.log(`  ${z.domain}:${z.key} samwell=${z.samwell} attie=${z.attie} strength=${z.strength}`);
      });
    }
    console.log('');
    console.log('Divergence zones (only one agent emphasizes):');
    if (!cooperative.divergenceZones.length) {
      console.log('  none');
    } else {
      cooperative.divergenceZones.forEach((z) => {
        console.log(`  ${z.domain}:${z.key} only in ${z.onlyIn} (samwell=${z.samwell} attie=${z.attie} gap=${z.gap})`);
      });
    }
    console.log('');
    console.log('Cooperative multipliers:');
    ['clusters', 'trending', 'influencers'].forEach((domain) => {
      const r = cooperative.reinforcement[domain] || {};
      const c = cooperative.correction[domain] || {};
      const all = { ...c, ...r };
      console.log(`  ${domain.padEnd(12)} ${Object.keys(all).length ? Object.entries(all).map(([k, v]) => `${k}=x${Number(v).toFixed(3)}`).join(', ') : 'none'}`);
    });
    console.log(`  predictive   x${cooperative.predictiveMultiplier.toFixed(3)}`);
    console.log('');
    console.log('Unified weight deltas:');
    console.log(`  before: clusters=${JSON.stringify(coopWeights.cooperative.before.clusterWeights)} trend=${coopWeights.cooperative.before.trendingWeight} infl=${coopWeights.cooperative.before.influencerWeight}`);
    console.log(`  after:  clusters=${JSON.stringify(coopWeights.clusterWeights)} trend=${coopWeights.trendingWeight} infl=${coopWeights.influencerWeight}`);
    console.log('');

    const baseSources = autotuneCandidateSources(feed, histories[feed.id]).priorities || [];
    const shifted = samwellExchange.applyAttieCooperativeCandidates(baseSources, cooperative);
    console.log('Candidate source shifts:');
    if (!shifted.applied || !shifted.priorities.length) {
      console.log('  none (no source history)');
    } else {
      shifted.priorities.forEach((p) => {
        console.log(`  ${p.name} priority=${p.priority} x${Number(p.cooperativeMultiplier || 1).toFixed(3)}`);
      });
    }

    recordCooperativeSnapshot(feed.id, cooperative, { note: 'cli cooperative-report' });
    return;
  }

  if (cmd === 'reset-cooperative') {
    const result = clearCooperativeSnapshots();
    console.log(result.removed ? `Cleared ${result.removed} cooperative snapshots.` : 'No cooperative snapshots to clear.');
    console.log(`  file: ${result.path}`);
    console.log('Cooperative adjustments reset; weights revert to cross-feed unified values.');
    return;
  }

  if (cmd === 'cross-feed-report') {
    const { predictiveBoost } = require('./samwellAutotune.js');
    const histories = {};
    samwellFeeds.forEach((feed) => { histories[feed.id] = getHistoricalMetrics(feed.id); });

    const profile = samwellCrossLearning.aggregateCrossFeedMetrics(histories);
    const model = samwellPredictor.loadPredictiveModel({ force: true });

    console.log('Cross-feed report');
    console.log(`Snapshots: ${getCrossFeedSnapshots(0).length} recorded`);
    console.log('');

    if (!profile.applied) {
      console.log(`Not available: ${profile.reason}`);
      return;
    }

    console.log(`Global average performance: ${profile.globalAverage}`);
    console.log('');
    console.log('Per-feed performance:');
    profile.feedIds.forEach((id) => {
      const p = profile.perFeed[id];
      console.log(`  ${id.padEnd(18)} score=${String(p.performanceScore).padStart(3)} delta=${String(p.deltaVsGlobal).padStart(7)} samples=${p.samples}`);
    });
    console.log('');
    console.log('Cross-feed correlations:');
    if (!profile.correlations.length) {
      console.log('  none (need 2+ feeds with history)');
    } else {
      profile.correlations.forEach((c) => {
        console.log(`  ${c.feeds[0]} <-> ${c.feeds[1]}: performance=${c.performance} signals=${c.signals}`);
      });
    }
    console.log('');
    console.log(`Shared high-performing clusters: ${profile.sharedClusters.map((c) => `${c.value}(${c.averageScore})`).join(', ') || 'none'}`);
    console.log(`Shared trending topics:          ${profile.sharedTrending.map((c) => `${c.value}(${c.averageScore})`).join(', ') || 'none'}`);
    console.log(`Shared influencer patterns:      ${profile.sharedInfluencers.map((c) => `${c.value}(${c.averageScore})`).join(', ') || 'none'}`);
    console.log('');
    console.log('Unified weight deltas per feed:');
    samwellFeeds.forEach((feed) => {
      const signals = getAttieState();
      const dynamic = dynamicAttieWeights(signals, feed, feed.scorer?.staticConfig);
      const tuned = autotuneWeights(feed, signals, histories[feed.id], feed.scorer?.staticConfig);
      const cross = samwellCrossLearning.deriveCrossFeedAdjustments(profile, feed);
      const unified = samwellCrossLearning.mergeFeedIntelligence(dynamic, tuned, model, cross);

      console.log(`  ${feed.id}`);
      console.log(`    before: clusters=${JSON.stringify(unified.meta.before.clusterWeights)} trend=${unified.meta.before.trendingWeight} infl=${unified.meta.before.influencerWeight}`);
      console.log(`    after:  clusters=${JSON.stringify(unified.clusterWeights)} trend=${unified.trendingWeight} infl=${unified.influencerWeight}`);
      console.log(`    cross=${cross.applied ? `on (convergence=${cross.convergence}, corr=${cross.avgCorrelation})` : `off (${cross.reason})`} predictiveMult=${unified.predictiveMultiplier.toFixed(3)}`);

      const sources = samwellCrossLearning.applyCrossFeedSourceMultipliers(
        autotuneCandidateSources(feed, histories[feed.id]).priorities || [],
        cross
      );
      const shifted = (sources.priorities || []).filter((p) => p.crossMultiplier && p.crossMultiplier !== 1);
      console.log(`    source shifts: ${shifted.length ? shifted.map((p) => `${p.name} x${p.crossMultiplier.toFixed(3)}`).join(', ') : 'none'}`);
    });
    console.log('');
    console.log('Predictive vs cross-feed alignment:');
    console.log(`  model trained: ${model.trained ? `yes (${model.rows} rows)` : 'no'}`);
    profile.feedIds.forEach((id) => {
      const p = profile.perFeed[id];
      const predicted = p.averagePredictedEngagement;
      const actual = p.performanceScore / 100;
      const aligned = predicted === null ? 'n/a' : Math.abs(predicted - actual).toFixed(4);
      console.log(`  ${id.padEnd(18)} predicted=${predicted ?? 'n/a'} actual=${actual.toFixed(4)} |diff|=${aligned} boost=x${predictiveBoost(predicted ?? 0.5).toFixed(3)}`);
    });

    recordCrossFeedSnapshot(profile, { note: 'cli cross-feed-report' });
    return;
  }

  if (cmd === 'reset-cross-learning') {
    const result = clearCrossFeedSnapshots();
    console.log(result.removed ? `Cleared ${result.removed} cross-feed snapshots.` : 'No cross-feed snapshots to clear.');
    console.log(`  file: ${result.path}`);
    console.log('Unified weights revert to per-feed defaults (dynamic + autotune only).');
    return;
  }

  if (cmd === 'predict-report') {
    const feed = args[0] ? getFeedById(args[0]) : null;
    if (!feed) {
      console.error('Usage: node samwell.js predict-report <feedId>');
      console.error(`Available: ${listFeedIds().join(', ')}`);
      process.exitCode = 1;
      return;
    }

    const { predictiveBoost } = require('./samwellAutotune.js');
    const history = getHistoricalMetrics(feed.id);
    const { X, y } = samwellPredictor.extractTrainingFeatures(history.entries || []);
    const model = samwellPredictor.loadPredictiveModel({ force: true });

    console.log(`Predict report: ${feed.id} (${feed.displayName})`);
    console.log(`Model file: ${samwellPredictor.MODEL_PATH}`);
    console.log('');
    console.log(`Training rows available: ${X.length} (min ${samwellPredictor.MIN_TRAINING_ROWS})`);
    console.log(`Model trained: ${model.trained ? `yes (${model.rows} rows, ${model.trainedAt})` : `no — ${model.reason || 'none'}`}`);
    console.log('');
    console.log('Model coefficients:');
    samwellPredictor.FEATURE_NAMES.forEach((name, index) => {
      console.log(`  ${String(name).padEnd(18)} ${Number(model.coefficients[index] || 0).toFixed(4)}`);
    });
    console.log(`  ${'(intercept)'.padEnd(18)} ${Number(model.intercept || 0).toFixed(4)}`);
    console.log('');
    console.log('Top predictive features:');
    const top = samwellPredictor.topFeatures(model, 5);
    if (!top.length) {
      console.log('  none (model untrained)');
    } else {
      top.forEach((f, i) => console.log(`  ${i + 1}. ${f.name} (${f.coefficient})`));
    }
    console.log('');

    const predictions = X.map((row) => samwellPredictor.predictEngagement(row, model));
    const avgPredicted = predictions.length ? predictions.reduce((a, b) => a + b, 0) / predictions.length : null;
    const avgActual = y.length ? y.reduce((a, b) => a + b, 0) / y.length : null;

    console.log(`Average predicted engagement: ${avgPredicted === null ? 'n/a' : avgPredicted.toFixed(4)}`);
    console.log(`Average actual engagement:    ${avgActual === null ? 'n/a' : avgActual.toFixed(4)}`);
    if (avgPredicted !== null && avgActual !== null) {
      const mae = predictions.reduce((sum, p, i) => sum + Math.abs(p - y[i]), 0) / predictions.length;
      console.log(`Mean absolute error:          ${mae.toFixed(4)}`);
    }
    console.log(`Recorded avg predicted:       ${history.averagePredictedEngagement ?? 'n/a'}`);
    console.log('');
    console.log('predictiveBoost multipliers:');
    [0, 0.25, 0.5, 0.75, 1].forEach((p) => {
      console.log(`  predicted=${p.toFixed(2)} -> x${predictiveBoost(p).toFixed(3)}`);
    });
    if (avgPredicted !== null) {
      console.log(`  current avg  -> x${predictiveBoost(avgPredicted).toFixed(3)}`);
    }
    return;
  }

  if (cmd === 'reset-predictor') {
    const result = samwellPredictor.resetPredictiveModel();
    console.log(result.removed ? `Deleted ${result.path}` : `No model file at ${result.path}`);
    console.log('Predictions reset to neutral (0.5); predictiveBoost multiplier is now x1.000.');
    return;
  }

  if (cmd === 'autotune-report') {
    const feed = args[0] ? getFeedById(args[0]) : null;
    if (!feed) {
      console.error('Usage: node samwell.js autotune-report <feedId>');
      console.error(`Available: ${listFeedIds().join(', ')}`);
      process.exitCode = 1;
      return;
    }

    const signals = getAttieState() || await loadAttieSignals(agent).catch(() => null);
    const history = getHistoricalMetrics(feed.id);
    const staticConfig = feed.scorer?.staticConfig || {};
    const dynamic = dynamicAttieWeights(signals, feed, staticConfig);
    const tuned = autotuneWeights(feed, signals, history, staticConfig);
    const sources = autotuneCandidateSources(feed, history);

    console.log(`Autotune report: ${feed.id} (${feed.displayName})`);
    console.log(`Metrics file: ${METRICS_PATH}`);
    console.log('');
    console.log(`Historical metrics (${history.sampleCount} samples):`);
    if (!history.sampleCount) {
      console.log('  none recorded yet');
    } else {
      const t = history.totals;
      console.log(`  impressions=${t.impressions} clicks=${t.clicks} likes=${t.likes} reposts=${t.reposts} replies=${t.replies} dwellMs=${t.dwellMs}`);
      console.log(`  influence: clusters=${history.influence.clusterMatches} trending=${history.influence.trendingHits} influencers=${history.influence.influencerHits}`);
      console.log(`  last recorded: ${history.lastRecordedAt}`);
    }
    console.log('');
    console.log(`performanceScore: ${history.performanceScore} / 100`);
    console.log('');
    console.log('Weight comparison:');
    console.log(`  static:    clusters=${JSON.stringify(staticConfig.clusterWeights)} trend=${staticConfig.trendingWeight} infl=${staticConfig.influencerWeight}`);
    console.log(`  dynamic:   clusters=${JSON.stringify(dynamic.clusterWeights)} trend=${dynamic.trendingWeight} infl=${dynamic.influencerWeight}`);
    console.log(`  autotuned: clusters=${JSON.stringify(tuned.clusterWeights)} trend=${tuned.trendingWeight} infl=${tuned.influencerWeight}`);
    console.log('');
    if (tuned.autotune.applied) {
      console.log(`Autotune applied (max +/-${Math.round(0.2 * 100)}% per cycle):`);
      console.log(`  globalFactor=${tuned.autotune.globalFactor} clusterFactor=${tuned.autotune.clusterFactor} trendingFactor=${tuned.autotune.trendingFactor} influencerFactor=${tuned.autotune.influencerFactor}`);
    } else {
      console.log(`Autotune not applied: ${tuned.autotune.reason}`);
    }
    console.log('');
    console.log('Candidate source priorities:');
    if (!sources.applied) {
      console.log(`  ${sources.reason}`);
    } else {
      sources.priorities.forEach((p, index) => {
        console.log(`  ${index + 1}. ${p.name} priority=${p.priority} (ctr=${p.ctr} engagement=${p.engagement} freshness=${p.freshness})`);
      });
    }
    return;
  }

  if (cmd === 'reset-autotune') {
    const feed = args[0] ? getFeedById(args[0]) : null;
    if (!feed) {
      console.error('Usage: node samwell.js reset-autotune <feedId>');
      console.error(`Available: ${listFeedIds().join(', ')}`);
      process.exitCode = 1;
      return;
    }

    const result = clearFeedMetrics(feed.id);
    console.log(`Reset autotune for ${feed.id}.`);
    console.log(`  removed ${result.removed} metric entries (${result.remaining} remain for other feeds)`);
    console.log(`  weights revert to static: ${JSON.stringify(feed.scorer?.staticConfig?.clusterWeights)} trend=${feed.scorer?.staticConfig?.trendingWeight} infl=${feed.scorer?.staticConfig?.influencerWeight}`);
    return;
  }

  if (cmd === 'attie-report') {
    const feedId = args[0];
    const feed = feedId ? getFeedById(feedId) : null;
    if (!feed) {
      console.error('Usage: node samwell.js attie-report <feedId>');
      console.error(`Available: ${listFeedIds().join(', ')}`);
      process.exitCode = 1;
      return;
    }

    const limit = args[1] ? Number(args[1]) : 25;
    const signals = await loadAttieSignals(agent, { force: true, verbose: true });
    const weights = dynamicAttieWeights(signals, feed, feed.scorer?.staticConfig);
    const fetched = await feed.candidateSource(agent, { limit, attieSignals: signals, feedDefinition: feed });
    const ranked = buildHybridFeed(fetched.posts, signals, { scoreFn: feed.scorer });
    const influence = summarizeAttieInfluence(ranked, signals);

    console.log(`Attie report: ${feed.id} (${feed.displayName})`);
    console.log('');
    console.log(`Active clusters (${signals.clusters.length}): ${signals.clusters.map((c) => c.id).join(', ') || 'none'}`);
    console.log(`Trending topics (${signals.trending.length}): ${signals.trending.map((t) => t.topic).join(', ') || 'none'}`);
    console.log(`Influencers (${signals.influencers.length}): ${signals.influencers.map((i) => i.handle || i.did).join(', ') || 'none'}`);
    console.log(`Attie feeds (${signals.feeds.length}): ${signals.feeds.map((f) => f.displayName || f.uri).join(', ') || 'none'}`);
    console.log('');
    console.log('Dynamic weights applied:');
    console.log(`  clusterWeights: ${JSON.stringify(weights.clusterWeights)}`);
    console.log(`  trendingWeight: ${weights.trendingWeight} (x${weights.meta.trendingMultiplier})`);
    console.log(`  influencerWeight: ${weights.influencerWeight} (x${weights.meta.influencerMultiplier})`);
    console.log(`  focused clusters: ${weights.meta.focusedClusters.join(', ') || 'none'}`);
    console.log('');
    console.log('Candidate sources:');
    console.log(`  themed/shared: ${(fetched.sourcesUsed || []).join(', ') || fetched.source}`);
    console.log(`  attie-derived: ${(fetched.attieSourcesUsed || []).join(', ') || 'none'} (+${fetched.attieAdded || 0} posts)`);
    if (fetched.errors?.length) {
      console.log(`  errors: ${fetched.errors.length}`);
      fetched.errors.slice(0, 5).forEach((e) => console.log(`    - ${e}`));
    }
    console.log('');
    console.log(`Attie influence: clusters=${influence.clusterMatches} trending=${influence.trendingHits} influencers=${influence.influencerHits}`);
    console.log(`Matched clusters: ${influence.matchedClusters.join(', ') || 'none'}`);
    console.log('');
    console.log(`Final feed size: ${ranked.length}`);
    ranked.slice(0, 5).forEach((entry, index) => {
      const handle = entry.post?.author?.handle || 'unknown';
      console.log(`  ${index + 1}. score ${entry.score} @${handle} — ${formatPreview(entry.post?.record?.text || '', 70)}`);
    });
    return;
  }

  if (cmd === 'list-feeds') {
    console.log(`Available feeds (${samwellFeeds.length}):`);
    samwellFeeds.forEach((feed) => {
      console.log(`  ${feed.id}`);
      console.log(`    name: ${feed.displayName}`);
      console.log(`    desc: ${feed.description}`);
      console.log(`    uri:  at://${agent.session.did}/app.bsky.feed.generator/${feed.id}`);
    });
    return;
  }

  if (cmd === 'publish-all') {
    const dryRun = args.includes('--dry-run');
    const noServe = args.includes('--no-serve');
    const skipValidation = args.includes('--allow-local');
    const portArg = args[args.indexOf('--port') + 1];
    const port = args.includes('--port') && portArg ? Number(portArg) : feedGeneratorConfig.port;

    const host = validateHostname();
    if (!host.ok && !skipValidation) {
      console.error('Cannot publish: hostname is not publicly reachable over HTTPS.');
      host.problems.forEach((problem) => console.error(`  - ${problem}`));
      console.error('');
      printDeploymentInstructions();
      console.error('');
      console.error('Re-run with --allow-local to publish anyway (local testing only).');
      process.exitCode = 1;
      return;
    }

    await publishAllFeeds(agent, { dryRun });

    if (noServe) {
      printDeploymentInstructions();
      return;
    }

    await loadAttieSignals(agent, { verbose: true }).catch((err) => {
      console.warn(`Attie signals unavailable: ${err?.message || err}`);
    });

    await startFeedServer({ agent, port, getAttieSignals: getAttieState });
    console.log('Press Ctrl+C to stop the feed server.');
    return new Promise(() => {});
  }

  if (cmd === 'serve-feed') {
    const feedId = args[0];
    const feed = feedId ? getFeedById(feedId) : null;
    if (!feed) {
      console.error(`Usage: node samwell.js serve-feed <feedId>`);
      console.error(`Available: ${listFeedIds().join(', ')}`);
      process.exitCode = 1;
      return;
    }

    const portArg = args[args.indexOf('--port') + 1];
    const port = args.includes('--port') && portArg ? Number(portArg) : feedGeneratorConfig.port;

    await loadAttieSignals(agent, { verbose: true }).catch((err) => {
      console.warn(`Attie signals unavailable: ${err?.message || err}`);
    });

    await startFeedServer({ agent, port, getAttieSignals: getAttieState, onlyFeed: feed.id });
    console.log('Press Ctrl+C to stop the feed server.');
    return new Promise(() => {});
  }

  if (cmd === 'fastmail' || cmd === 'check_fastmail') {
    const limit = args[0] ? Number(args[0]) : 10;
    const result = await checkFastmailInbox(limit);
    printFastmailInbox(result);
    return;
  }

  if (cmd === 'fastmail-source' || cmd === 'fastmail_debug') {
    printFastmailSource();
    return;
  }

  if (cmd === 'trash-carsandbids' || cmd === 'trash_carsandbids') {
    const result = await trashCarsAndBids();
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printUsage();
  process.exit(1);
}

// Only run the CLI when executed directly, so the ranking functions can be imported for testing.
if (require.main === module) {
  main().catch((err) => {
    console.error('Samwell error:', err?.message || String(err));
    process.exit(1);
  });
}

module.exports = {
  applyAttieClusters,
  applyAttieInfluencers,
  applyAttieTrending,
  integrateAttieSignalsIntoRanking
};
