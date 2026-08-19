'use strict';

// Attie co-generation: expands candidate pools with Attie-derived posts and derives dynamic
// scoring weights. Pure add-on; the base ranking and publishing logic are untouched.

const { BskyAgent } = require('@atproto/api');
const attieConfig = require('./attieConfig.js');
const { PUBLIC_APPVIEW, isUpstreamDegraded } = require('./hybridFeedBuilder.js');

const FOCUS_MULTIPLIER = Number(process.env.SAMWELL_ATTIE_FOCUS_MULTIPLIER || 1.5);
const MAX_DENSITY_MULTIPLIER = 2;

let publicAgent = null;
function getPublicAgent() {
  if (!publicAgent) publicAgent = new BskyAgent({ service: PUBLIC_APPVIEW });
  return publicAgent;
}

function clampLimit(value, fallback = 15, max = 100) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(Math.floor(num), max);
}

function getPostText(post) {
  return String(post?.record?.text || post?.text || '');
}

function matchesTerm(text, term) {
  const needle = String(term || '').trim();
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|\\W)${escaped}(\\W|$)`, 'i').test(text);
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

function toFeedItems(posts) {
  return (posts || []).map((post) => ({ post, reason: null }));
}

// Density scales 1x -> 2x as a signal list grows toward `saturation` entries.
function densityMultiplier(count, saturation = 20) {
  if (!count) return 1;
  return Math.min(MAX_DENSITY_MULTIPLIER, 1 + (count / saturation));
}

function dynamicAttieWeights(attieSignals, feedDefinition = {}, staticConfig = attieConfig) {
  const clusters = attieSignals?.clusters || [];
  const trending = attieSignals?.trending || [];
  const influencers = attieSignals?.influencers || [];

  const focus = (feedDefinition.attieClusterFocus || []).map((id) => String(id).toLowerCase());
  const staticClusterWeights = staticConfig.clusterWeights || {};

  const clusterWeights = { ...staticClusterWeights };
  const focused = [];

  for (const cluster of clusters) {
    const id = cluster?.id || cluster?.label;
    if (!id) continue;
    const base = Number.isFinite(Number(staticClusterWeights[id])) ? Number(staticClusterWeights[id]) : 0;
    if (!base) continue;
    if (focus.includes(String(id).toLowerCase())) {
      clusterWeights[id] = Math.round(base * FOCUS_MULTIPLIER);
      focused.push(id);
    }
  }

  const trendingMultiplier = Number(feedDefinition.attieTrendingBoost ?? 1) * densityMultiplier(trending.length);
  const influencerMultiplier = Number(feedDefinition.attieInfluencerBoost ?? 1) * densityMultiplier(influencers.length);

  const weights = {
    clusterWeights,
    trendingWeight: Math.round(Number(staticConfig.trendingWeight || 0) * trendingMultiplier),
    influencerWeight: Math.round(Number(staticConfig.influencerWeight || 0) * influencerMultiplier)
  };

  return {
    ...weights,
    meta: {
      focusedClusters: focused,
      activeClusters: clusters.length,
      trendingCount: trending.length,
      influencerCount: influencers.length,
      trendingMultiplier: Number(trendingMultiplier.toFixed(2)),
      influencerMultiplier: Number(influencerMultiplier.toFixed(2)),
      usedStaticFallback: !attieSignals
    }
  };
}

async function fetchInfluencerPosts(reader, influencers, limit) {
  const targets = influencers.map((entry) => entry?.did || entry?.handle).filter(Boolean).slice(0, 5);
  const settled = await Promise.allSettled(
    targets.map((actor) => reader.getAuthorFeed({ actor, limit }))
  );
  const posts = [];
  settled.forEach((result) => {
    if (result.status === 'fulfilled') posts.push(...(result.value?.data?.feed || []));
  });
  return posts;
}

async function searchTerms(reader, terms, limit) {
  const settled = await Promise.allSettled(
    terms.slice(0, 5).map((term) => reader.app.bsky.feed.searchPosts({ q: term, limit, sort: 'latest' }))
  );
  const posts = [];
  settled.forEach((result) => {
    if (result.status === 'fulfilled') posts.push(...toFeedItems(result.value?.data?.posts));
  });
  return posts;
}

async function fetchAttieFeedPosts(reader, feeds, limit) {
  const uris = (feeds || []).map((feed) => feed?.uri).filter(Boolean).slice(0, 3);
  const settled = await Promise.allSettled(
    uris.map((uri) => reader.app.bsky.feed.getFeed({ feed: uri, limit }))
  );
  const posts = [];
  settled.forEach((result) => {
    if (result.status === 'fulfilled') posts.push(...(result.value?.data?.feed || []));
  });
  return posts;
}

async function enrichCandidatesWithAttie(posts, attieSignals, feedDefinition = {}, options = {}) {
  const existing = Array.isArray(posts) ? posts : [];
  if (!attieSignals) {
    return { posts: existing, added: 0, attieSourcesUsed: [], errors: [] };
  }

  const reader = options.agent || getPublicAgent();
  const limit = clampLimit(options.perSourceLimit);
  const focus = (feedDefinition.attieClusterFocus || []).map((id) => String(id));

  // Shadow-adjusted strengths (co-training) gate which signals are worth expanding on.
  const shadow = attieSignals.shadow || null;
  const minStrength = Number.isFinite(options.minShadowStrength) ? options.minShadowStrength : -1;
  const strongEnough = (weight) => !shadow || !Number.isFinite(weight) || weight >= minStrength;

  const clusterTerms = (attieSignals.clusters || [])
    .filter((cluster) => strongEnough(Number(cluster?.weight)))
    .map((cluster) => cluster?.id || cluster?.label)
    .filter((id) => id && (!focus.length || focus.includes(String(id))));

  const trendingTerms = (attieSignals.trending || [])
    .filter((entry) => strongEnough(Number(entry?.score)))
    .map((entry) => entry?.topic || entry)
    .filter(Boolean);

  const tasks = [
    { name: 'attie:influencers', run: () => fetchInfluencerPosts(reader, attieSignals.influencers || [], limit) },
    { name: 'attie:trending', run: () => searchTerms(reader, trendingTerms, limit) },
    { name: 'attie:clusters', run: () => searchTerms(reader, clusterTerms, limit) },
    { name: 'attie:feeds', run: () => fetchAttieFeedPosts(reader, attieSignals.feeds || [], limit) }
  ];

  const settled = await Promise.allSettled(tasks.map((task) => task.run()));

  const discovered = [];
  const attieSourcesUsed = [];
  const errors = [];

  settled.forEach((result, index) => {
    const { name } = tasks[index];
    if (result.status === 'fulfilled') {
      if (result.value.length) {
        discovered.push(...result.value);
        attieSourcesUsed.push(name);
      }
      return;
    }
    if (!isUpstreamDegraded(result.reason)) {
      errors.push(`${name}: ${result.reason?.message || result.reason}`);
    } else {
      errors.push(`${name}: upstream degraded`);
    }
  });

  const before = existing.length;
  const merged = dedupeByUri(existing.concat(discovered));

  return {
    posts: merged,
    added: merged.length - before,
    attieSourcesUsed,
    errors
  };
}

function summarizeAttieInfluence(entries, attieSignals) {
  const summary = {
    clusterMatches: 0,
    trendingHits: 0,
    influencerHits: 0,
    matchedClusters: [],
    matchedTrending: [],
    matchedInfluencers: []
  };
  if (!attieSignals) return summary;

  const clusters = attieSignals.clusters || [];
  const trending = attieSignals.trending || [];
  const influencerKeys = new Set(
    (attieSignals.influencers || [])
      .flatMap((entry) => [entry?.did, entry?.handle && entry.handle.toLowerCase()])
      .filter(Boolean)
  );
  const matched = new Set();
  const matchedTrending = new Set();
  const matchedInfluencers = new Set();

  for (const entry of entries || []) {
    const post = entry?.post || entry;
    const text = getPostText(post);

    for (const cluster of clusters) {
      const id = cluster?.id || cluster?.label;
      if (id && matchesTerm(text, id)) {
        summary.clusterMatches += 1;
        matched.add(id);
      }
    }

    const hitTopic = trending.find((topic) => matchesTerm(text, topic?.topic || topic));
    if (hitTopic) {
      summary.trendingHits += 1;
      matchedTrending.add(hitTopic?.topic || hitTopic);
    }

    const did = post?.author?.did;
    const handle = post?.author?.handle && post.author.handle.toLowerCase();
    if ((did && influencerKeys.has(did)) || (handle && influencerKeys.has(handle))) {
      summary.influencerHits += 1;
      matchedInfluencers.add(handle || did);
    }
  }

  summary.matchedClusters = Array.from(matched);
  summary.matchedTrending = Array.from(matchedTrending);
  summary.matchedInfluencers = Array.from(matchedInfluencers);
  return summary;
}

module.exports = {
  enrichCandidatesWithAttie,
  dynamicAttieWeights,
  summarizeAttieInfluence
};
