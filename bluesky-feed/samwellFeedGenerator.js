'use strict';

// Publishes the app.bsky.feed.generator record that points Bluesky at Samwell's feed service.

const COLLECTION = 'app.bsky.feed.generator';

const feedGeneratorConfig = {
  rkey: process.env.SAMWELL_FEED_RKEY || 'samwell-hybrid',
  hostname: process.env.SAMWELL_FEED_HOSTNAME || 'samwellclaw.com',
  port: Number(process.env.SAMWELL_FEED_PORT || 3030),
  displayName: 'Cars & Bids by Samwell',
  description: 'Curated Cars & Bids content — BMW, Porsche, Mercedes, exotics, auctions, and everything in between. Ranked by Samwell.'
};

function getServiceDid(config = feedGeneratorConfig) {
  return process.env.SAMWELL_FEED_SERVICE_DID || `did:web:${config.hostname}`;
}

function getFeedUri(publisherDid, config = feedGeneratorConfig) {
  return `at://${publisherDid}/${COLLECTION}/${config.rkey}`;
}

function buildGeneratorRecord(config = feedGeneratorConfig) {
  return {
    $type: COLLECTION,
    did: getServiceDid(config),
    displayName: config.displayName,
    description: config.description,
    createdAt: new Date().toISOString()
  };
}

async function getExistingRecord(agent, config = feedGeneratorConfig) {
  try {
    const res = await agent.com.atproto.repo.getRecord({
      repo: agent.session.did,
      collection: COLLECTION,
      rkey: config.rkey
    });
    return res?.data?.value || null;
  } catch (err) {
    if (err?.status === 400 || /not found/i.test(err?.message || '')) return null;
    throw err;
  }
}

function needsUpdate(existing, next) {
  if (!existing) return true;
  return existing.did !== next.did ||
    existing.displayName !== next.displayName ||
    existing.description !== next.description;
}

async function publishFeedGenerator(agent, options = {}) {
  const config = { ...feedGeneratorConfig, ...options };
  if (!agent?.session?.did) {
    throw new Error('publishFeedGenerator requires an authenticated agent.');
  }

  const publisherDid = agent.session.did;
  const feedUri = getFeedUri(publisherDid, config);
  const existing = await getExistingRecord(agent, config);
  const record = buildGeneratorRecord(config);

  if (!needsUpdate(existing, record)) {
    console.log(`Feed generator already up to date: ${feedUri}`);
    return { feedUri, serviceDid: record.did, action: 'unchanged' };
  }

  if (options.dryRun) {
    console.log(`[dry-run] Would ${existing ? 'update' : 'create'} ${feedUri}`);
    console.log(`[dry-run] Record: ${JSON.stringify(record)}`);
    return { feedUri, serviceDid: record.did, action: 'dry-run' };
  }

  // Preserve the original createdAt so updates do not look like fresh publishes.
  if (existing?.createdAt) record.createdAt = existing.createdAt;

  await agent.com.atproto.repo.putRecord({
    repo: publisherDid,
    collection: COLLECTION,
    rkey: config.rkey,
    record
  });

  const action = existing ? 'updated' : 'created';
  console.log(`Feed generator ${action}: ${feedUri}`);
  console.log(`Service DID: ${record.did}`);
  return { feedUri, serviceDid: record.did, action };
}

async function publishAllFeeds(agent, options = {}) {
  const { samwellFeeds } = require('./samwellFeeds.js');
  const results = [];

  for (const feed of samwellFeeds) {
    try {
      const result = await publishFeedGenerator(agent, {
        ...options,
        rkey: feed.id,
        displayName: feed.displayName,
        description: feed.description
      });
      results.push({ id: feed.id, ...result });
    } catch (err) {
      console.error(`Failed to publish ${feed.id}: ${err?.message || err}`);
      results.push({ id: feed.id, action: 'error', error: err?.message || String(err) });
    }
  }

  const ok = results.filter((r) => r.action !== 'error').length;
  console.log(`Published ${ok}/${results.length} feed generator records.`);
  return results;
}

function printDeploymentInstructions(config = feedGeneratorConfig) {
  const serviceDid = getServiceDid(config);
  console.log('Deployment checklist');
  console.log('  1. Deploy this repo to an HTTPS host (Vercel config included as vercel.json).');
  console.log('  2. Set these environment variables on the host:');
  console.log(`       SAMWELL_FEED_HOSTNAME=${config.hostname === 'localhost' ? '<your-domain>' : config.hostname}`);
  console.log(`       SAMWELL_FEED_SERVICE_DID=${serviceDid}`);
  console.log(`       SAMWELL_FEED_PORT=${config.port}   # local only; ignored by serverless hosts`);
  console.log('       BLUESKY_IDENTIFIER=<handle>');
  console.log('       BLUESKY_APP_PASSWORD=<app password>');
  console.log('  3. Confirm https://<domain>/.well-known/did.json returns id: ' + serviceDid);
  console.log('  4. Run: node samwell.js publish-feed --no-serve');
  console.log('  5. Run: node samwell.js deploy-check');
}

function validateHostname(config = feedGeneratorConfig) {
  const hostname = String(config.hostname || '').trim();
  const problems = [];

  if (!hostname) {
    problems.push('SAMWELL_FEED_HOSTNAME is not set.');
  } else if (hostname === 'localhost' || hostname.startsWith('127.') || hostname === '::1') {
    problems.push(`Hostname "${hostname}" is local-only; Bluesky cannot reach it.`);
  } else if (hostname.includes('://')) {
    problems.push('SAMWELL_FEED_HOSTNAME must be a bare hostname, not a URL.');
  } else if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(hostname)) {
    problems.push(`Hostname "${hostname}" is not a valid public domain.`);
  }

  return { ok: problems.length === 0, hostname, baseUrl: `https://${hostname}`, problems };
}

async function fetchJson(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // Non-JSON body is reported by the caller.
    }
    return { ok: res.ok, status: res.status, json, raw: text };
  } finally {
    clearTimeout(timer);
  }
}

async function validateDidDocument(config = feedGeneratorConfig) {
  const { baseUrl } = validateHostname(config);
  const expectedDid = getServiceDid(config);
  const url = `${baseUrl}/.well-known/did.json`;

  try {
    const res = await fetchJson(url);
    if (!res.ok) return { ok: false, url, message: `HTTP ${res.status}` };
    if (!res.json) return { ok: false, url, message: 'Response was not JSON.' };
    if (res.json.id !== expectedDid) {
      return { ok: false, url, message: `did.json id "${res.json.id}" != expected "${expectedDid}"` };
    }

    const service = (res.json.service || []).find((s) => s.type === 'BskyFeedGenerator');
    if (!service) return { ok: false, url, message: 'No BskyFeedGenerator service entry.' };
    if (service.serviceEndpoint !== baseUrl) {
      return { ok: false, url, message: `serviceEndpoint "${service.serviceEndpoint}" != "${baseUrl}"` };
    }

    return { ok: true, url, message: `id and serviceEndpoint match ${expectedDid}` };
  } catch (err) {
    return { ok: false, url, message: err?.message || String(err) };
  }
}

async function validateFeedSkeleton(config = feedGeneratorConfig) {
  const { baseUrl } = validateHostname(config);
  const url = `${baseUrl}/xrpc/app.bsky.feed.getFeedSkeleton?limit=5`;

  try {
    const res = await fetchJson(url);
    if (!res.ok) return { ok: false, url, message: `HTTP ${res.status}` };
    if (!res.json) return { ok: false, url, message: 'Response was not JSON.' };
    if (!Array.isArray(res.json.feed)) return { ok: false, url, message: 'Missing "feed" array.' };

    const bad = res.json.feed.find((item) => typeof item?.post !== 'string' || !item.post.startsWith('at://'));
    if (bad) return { ok: false, url, message: `Invalid skeleton entry: ${JSON.stringify(bad)}` };

    return { ok: true, url, message: `${res.json.feed.length} lexicon-compliant entries.` };
  } catch (err) {
    return { ok: false, url, message: err?.message || String(err) };
  }
}

async function validatePublishedRecord(agent, config = feedGeneratorConfig) {
  const expectedDid = getServiceDid(config);
  try {
    const existing = await getExistingRecord(agent, config);
    if (!existing) return { ok: false, message: 'No feed generator record published yet.' };
    if (existing.did !== expectedDid) {
      return { ok: false, message: `Record points at "${existing.did}", expected "${expectedDid}".` };
    }
    return { ok: true, message: `Record points at ${expectedDid}` };
  } catch (err) {
    return { ok: false, message: err?.message || String(err) };
  }
}

async function runDeployCheck(agent, config = feedGeneratorConfig) {
  const results = [];
  const host = validateHostname(config);
  results.push({
    name: 'Hostname is public HTTPS',
    ok: host.ok,
    message: host.ok ? host.baseUrl : host.problems.join(' ')
  });

  if (host.ok) {
    const did = await validateDidDocument(config);
    results.push({ name: 'did.json matches hostname', ok: did.ok, message: did.message });

    const skeleton = await validateFeedSkeleton(config);
    results.push({ name: 'getFeedSkeleton lexicon-compliant', ok: skeleton.ok, message: skeleton.message });
  } else {
    results.push({ name: 'did.json matches hostname', ok: false, message: 'Skipped: hostname invalid.' });
    results.push({ name: 'getFeedSkeleton lexicon-compliant', ok: false, message: 'Skipped: hostname invalid.' });
  }

  const record = await validatePublishedRecord(agent, config);
  results.push({ name: 'Feed record points at service', ok: record.ok, message: record.message });

  const passed = results.filter((r) => r.ok).length;
  console.log('Deploy check');
  results.forEach((r) => console.log(`  [${r.ok ? 'PASS' : 'FAIL'}] ${r.name} — ${r.message}`));
  console.log(`Summary: ${passed}/${results.length} checks passed.`);

  if (passed < results.length) {
    console.log('');
    printDeploymentInstructions(config);
  }

  return { ok: passed === results.length, results };
}

module.exports = {
  COLLECTION,
  feedGeneratorConfig,
  getServiceDid,
  getFeedUri,
  buildGeneratorRecord,
  publishFeedGenerator,
  publishAllFeeds,
  printDeploymentInstructions,
  validateHostname,
  validateDidDocument,
  validateFeedSkeleton,
  validatePublishedRecord,
  runDeployCheck
};
