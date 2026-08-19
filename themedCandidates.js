'use strict';

// Shared search-based candidate fetching for themed feeds. Falls back to the shared public pool.

const { BskyAgent } = require('@atproto/api');
const { PUBLIC_APPVIEW, isUpstreamDegraded } = require('./hybridFeedBuilder.js');
const { fetchSharedCandidates } = require('./sharedCandidateSource.js');
const { enrichCandidatesWithAttie } = require('./attieCoGenerator.js');

let publicAgent = null;
function getPublicAgent() {
  if (!publicAgent) publicAgent = new BskyAgent({ service: PUBLIC_APPVIEW });
  return publicAgent;
}

function clampLimit(value, fallback = 30, max = 100) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(Math.floor(num), max);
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

// searchPosts returns bare post views; wrap them to match feed-item shape.
function toFeedItems(posts) {
  return (posts || []).map((post) => ({ post, reason: null }));
}

async function searchTerm(agent, term, limit) {
  const res = await agent.app.bsky.feed.searchPosts({ q: term, limit, sort: 'latest' });
  return toFeedItems(res?.data?.posts);
}

async function fetchThemedCandidates(agent, options = {}) {
  const { terms = [], accounts = [], label = 'themed' } = options;
  const limit = clampLimit(options.limit);
  const perSource = clampLimit(options.perSourceLimit, Math.max(10, Math.ceil(limit / 2)));
  const reader = agent || getPublicAgent();

  const tasks = [
    ...terms.map((term) => ({ name: `search:${term}`, run: () => searchTerm(reader, term, perSource) })),
    ...accounts.map((actor) => ({
      name: `author:${actor}`,
      run: async () => (await reader.getAuthorFeed({ actor, limit: perSource }))?.data?.feed || []
    }))
  ];

  // Autotuned priority ordering; unranked sources keep their declared order at the end.
  const priority = Array.isArray(options.sourcePriority) ? options.sourcePriority : null;
  if (priority?.length) {
    tasks.sort((a, b) => {
      const ai = priority.indexOf(a.name);
      const bi = priority.indexOf(b.name);
      return (ai === -1 ? Number.MAX_SAFE_INTEGER : ai) - (bi === -1 ? Number.MAX_SAFE_INTEGER : bi);
    });
  }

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

  // Attie-derived candidates are added even when themed sources are sparse.
  const enriched = await enrichCandidatesWithAttie(merged, options.attieSignals, options.feedDefinition || {}, {
    agent: reader,
    perSourceLimit: perSource
  });
  merged = enriched.posts;
  const attieSourcesUsed = enriched.attieSourcesUsed;
  errors.push(...enriched.errors);

  if (!merged.length) {
    const shared = await fetchSharedCandidates(reader, { limit });
    return {
      ...shared,
      source: `${label}:fallback->${shared.source}`,
      usedFallback: true,
      attieSourcesUsed,
      attieAdded: 0,
      errors: errors.concat(shared.errors || [])
    };
  }

  if (merged.length > limit) merged = merged.slice(0, limit);

  return {
    posts: merged,
    source: `${label}:${sourcesUsed.length} sources`,
    sourcesUsed,
    attieSourcesUsed,
    attieAdded: enriched.added,
    usedFallback: false,
    degraded,
    errors
  };
}

module.exports = { fetchThemedCandidates };
