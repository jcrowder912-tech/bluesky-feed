'use strict';

// Public candidate pool for the feed generator. Deliberately avoids the authenticated home timeline
// so the feed is identical for every subscriber.

const { BskyAgent } = require('@atproto/api');
const { isUpstreamDegraded, PUBLIC_APPVIEW } = require('./hybridFeedBuilder.js');
const { getCached, setCached } = require('./lib/candidateCache.js');
const { rateLimitedFetch } = require('./lib/rateLimitedFetch.js');

// Bluesky's long-standing "What's Hot" generator, used as the popular-post source.
const DEFAULT_PUBLIC_FEEDS = [
  'at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.generator/whats-hot'
];

const DEFAULT_SEED_ACCOUNTS = [
  'bsky.app',
  'atproto.com',
  'samwellclaw.bsky.social'
];

function parseListEnv(value, fallback) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

const candidateConfig = {
  publicFeeds: parseListEnv(process.env.SAMWELL_FEED_PUBLIC_FEEDS, DEFAULT_PUBLIC_FEEDS),
  seedAccounts: parseListEnv(process.env.SAMWELL_FEED_SEED_ACCOUNTS, DEFAULT_SEED_ACCOUNTS),
  perSourceLimit: Number(process.env.SAMWELL_FEED_PER_SOURCE_LIMIT || 30)
};

let publicAgent = null;
function getPublicAgent() {
  if (!publicAgent) publicAgent = new BskyAgent({ service: PUBLIC_APPVIEW });
  return publicAgent;
}

function clampLimit(value, fallback, max = 100) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(Math.floor(num), max);
}

async function fetchPublicFeed(agent, uri, limit) {
  const res = await agent.app.bsky.feed.getFeed({ feed: uri, limit });
  return res?.data?.feed || [];
}

async function fetchSeedAuthorFeed(agent, actor, limit) {
  const res = await agent.getAuthorFeed({ actor, limit });
  return res?.data?.feed || [];
}

// Removed from the lexicon on newer appviews; treated as best-effort.
async function fetchPopular(agent, limit) {
  if (typeof agent?.app?.bsky?.unspecced?.getPopular !== 'function') return [];
  const res = await agent.app.bsky.unspecced.getPopular({ limit });
  return res?.data?.feed || [];
}

function dedupeByUri(items) {
  const seen = new Set();
  const merged = [];
  for (const item of items) {
    const uri = item?.post?.uri || item?.uri;
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    merged.push(item);
  }
  return merged;
}

async function fetchSharedCandidates(agent, options = {}) {
  const cacheKey = 'shared:' + JSON.stringify(options);
  const cached = getCached('candidates', cacheKey);
  if (cached) return { ...cached, source: cached.source + ':cached' };

  const config = {
    publicFeeds: options.publicFeeds || candidateConfig.publicFeeds,
    seedAccounts: options.seedAccounts || candidateConfig.seedAccounts,
    perSourceLimit: clampLimit(options.perSourceLimit, candidateConfig.perSourceLimit)
  };

  // Prefer the authenticated agent for reads, but never its home timeline.
  const reader = agent || getPublicAgent();
  const perSource = config.perSourceLimit;

  const tasks = [
    ...config.publicFeeds.map((uri) => ({
      name: `getFeed:${uri}`,
      run: () => fetchPublicFeed(reader, uri, perSource)
    })),
    ...config.seedAccounts.map((actor) => ({
      name: `getAuthorFeed:${actor}`,
      run: () => fetchSeedAuthorFeed(reader, actor, perSource)
    })),
    { name: 'getPopular', run: () => fetchPopular(reader, perSource) }
  ];

  const settled = await Promise.allSettled(tasks.map((task) => task.run()));

  const posts = [];
  const sourcesUsed = [];
  const errors = [];
  let degraded = false;

  settled.forEach((result, index) => {
    const { name } = tasks[index];
    if (result.status === 'fulfilled') {
      if (result.value.length) {
        posts.push(...result.value);
        sourcesUsed.push(name);
      }
      return;
    }
    if (isUpstreamDegraded(result.reason)) degraded = true;
    errors.push(`${name}: ${result.reason?.message || result.reason}`);
  });

  let merged = dedupeByUri(posts);

  // Retry the whole pool against the public appview if an authenticated read was degraded.
  if (!merged.length && degraded && reader !== getPublicAgent()) {
    const retry = await fetchSharedCandidates(getPublicAgent(), { ...options, _isRetry: true });
    return { ...retry, usedFallback: true, errors: errors.concat(retry.errors) };
  }

  const limit = clampLimit(options.limit, merged.length || 0);
  if (limit && merged.length > limit) merged = merged.slice(0, limit);

  return {
    posts: merged,
    source: sourcesUsed.length ? `shared:${sourcesUsed.length} sources` : 'shared:none',
    sourcesUsed,
    usedFallback: Boolean(options._isRetry),
    degraded,
    errors
  };
}

module.exports = {
  fetchSharedCandidates,
  candidateConfig,
  DEFAULT_PUBLIC_FEEDS,
  DEFAULT_SEED_ACCOUNTS
};
