'use strict';

// Bridge layer for Bluesky's Attie signals. Fetch + normalize only — no ranking logic here.

const PUBLIC_APPVIEW = 'https://public.api.bsky.app';

const ATTIE_PREF_TYPES = {
  clusters: ['app.bsky.actor.defs#interestsPref', 'app.bsky.actor.defs#attieClustersPref'],
  trending: ['app.bsky.actor.defs#trendingTopicsPref', 'app.bsky.actor.defs#attieTrendingPref'],
  influencers: ['app.bsky.actor.defs#attieInfluencersPref']
};

function prefType(pref) {
  return String(pref?.$type || '');
}

function toArray(value) {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null || value === '') return [];
  return [value];
}

function dedupeBy(items, keyFn) {
  const seen = new Set();
  return items.filter((item) => {
    const key = keyFn(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function isUpstreamFailure(err) {
  const status = Number(err?.status || 0);
  const label = String(err?.error || '');
  return status === 502 || status === 503 || status === 504 ||
    label === 'UpstreamFailure' || label === 'UpstreamTimeout';
}

// bsky.social's appview proxy intermittently 502s; retry, then read from the public appview.
async function appviewCall(agent, invoke, options = {}) {
  const attempts = options.attempts || 3;
  const delayMs = options.delayMs || 1000;
  let lastErr = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await invoke(agent);
    } catch (err) {
      lastErr = err;
      if (!isUpstreamFailure(err)) throw err;
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
      }
    }
  }

  if (options.allowPublicFallback !== false && typeof agent?.withProxy !== 'function') {
    throw lastErr;
  }

  if (options.allowPublicFallback !== false) {
    try {
      const { BskyAgent } = require('@atproto/api');
      return await invoke(new BskyAgent({ service: PUBLIC_APPVIEW }));
    } catch {
      // Fall through to the original upstream error.
    }
  }

  throw lastErr;
}

function normalizeFeedGenerator(view) {
  if (!view) return null;
  return {
    uri: view.uri || null,
    cid: view.cid || null,
    did: view.did || null,
    displayName: view.displayName || null,
    description: view.description || null,
    creatorDid: view.creator?.did || null,
    creatorHandle: view.creator?.handle || null,
    avatar: view.avatar || null,
    likeCount: Number.isFinite(view.likeCount) ? view.likeCount : 0,
    acceptsInteractions: Boolean(view.acceptsInteractions),
    indexedAt: view.indexedAt || null
  };
}

/**
 * Fetch Attie-generated feed modules published by `did`.
 * getFeedGenerators takes feed URIs, so actor-owned feeds are listed first via getActorFeeds.
 */
async function fetchAttieFeeds(agent, did) {
  const actor = String(did || agent?.session?.did || '').trim();
  if (!actor) throw new Error('attieBridge: a DID or authenticated agent is required.');

  const listed = await appviewCall(agent, (a) => a.app.bsky.feed.getActorFeeds({ actor, limit: 100 }));
  const uris = (listed?.data?.feeds || []).map((feed) => feed.uri).filter(Boolean);
  if (!uris.length) return [];

  const hydrated = await appviewCall(agent, (a) => a.app.bsky.feed.getFeedGenerators({ feeds: uris }));
  const views = hydrated?.data?.feeds?.length ? hydrated.data.feeds : listed.data.feeds;

  return dedupeBy(views.map(normalizeFeedGenerator).filter(Boolean), (feed) => feed.uri);
}

function extractClusters(prefs) {
  const clusters = [];
  for (const pref of prefs) {
    if (!ATTIE_PREF_TYPES.clusters.includes(prefType(pref))) continue;
    for (const tag of toArray(pref.tags).concat(toArray(pref.clusters))) {
      if (typeof tag === 'string') {
        clusters.push({ id: tag, label: tag, weight: null });
      } else if (tag && typeof tag === 'object') {
        clusters.push({
          id: tag.id || tag.tag || tag.label || null,
          label: tag.label || tag.tag || tag.id || null,
          weight: Number.isFinite(tag.weight) ? tag.weight : null
        });
      }
    }
  }
  return dedupeBy(clusters, (cluster) => cluster.id);
}

function extractTrending(prefs) {
  const trending = [];
  for (const pref of prefs) {
    if (!ATTIE_PREF_TYPES.trending.includes(prefType(pref))) continue;
    for (const topic of toArray(pref.topics).concat(toArray(pref.trending))) {
      if (typeof topic === 'string') {
        trending.push({ topic, link: null, score: null });
      } else if (topic && typeof topic === 'object') {
        trending.push({
          topic: topic.topic || topic.displayName || topic.label || null,
          link: topic.link || topic.uri || null,
          score: Number.isFinite(topic.score) ? topic.score : null
        });
      }
    }
  }
  return dedupeBy(trending, (item) => item.topic);
}

function extractInfluencers(prefs) {
  const influencers = [];
  for (const pref of prefs) {
    if (!ATTIE_PREF_TYPES.influencers.includes(prefType(pref))) continue;
    for (const actor of toArray(pref.actors).concat(toArray(pref.influencers))) {
      if (typeof actor === 'string') {
        influencers.push({ did: actor.startsWith('did:') ? actor : null, handle: actor, score: null });
      } else if (actor && typeof actor === 'object') {
        influencers.push({
          did: actor.did || null,
          handle: actor.handle || null,
          score: Number.isFinite(actor.score) ? actor.score : null
        });
      }
    }
  }
  return dedupeBy(influencers, (item) => item.did || item.handle);
}

/**
 * Read Attie Quest data out of actor preferences (clusters, trending topics, influential accounts).
 * Preferences are private to the session, so this never falls back to the public appview.
 */
async function fetchAttieQuest(agent) {
  if (!agent?.session?.did) throw new Error('attieBridge: an authenticated agent is required for Attie Quest data.');

  const res = await appviewCall(
    agent,
    (a) => a.app.bsky.actor.getPreferences(),
    { allowPublicFallback: false }
  );
  const prefs = res?.data?.preferences || [];

  return {
    clusters: extractClusters(prefs),
    trending: extractTrending(prefs),
    influencers: extractInfluencers(prefs),
    rawPreferenceTypes: dedupeBy(prefs.map((p) => ({ type: prefType(p) })), (p) => p.type).map((p) => p.type)
  };
}

/**
 * Combined entry point. Never throws: a failed source resolves empty so callers stay usable offline.
 */
async function getAttieSignals(agent, did) {
  const [feedsResult, questResult] = await Promise.allSettled([
    fetchAttieFeeds(agent, did),
    fetchAttieQuest(agent)
  ]);

  const quest = questResult.status === 'fulfilled'
    ? questResult.value
    : { clusters: [], trending: [], influencers: [] };

  return {
    feeds: feedsResult.status === 'fulfilled' ? feedsResult.value : [],
    clusters: quest.clusters,
    trending: quest.trending,
    influencers: quest.influencers,
    fetchedAt: new Date().toISOString(),
    errors: [
      feedsResult.status === 'rejected' ? `feeds: ${feedsResult.reason?.message || feedsResult.reason}` : null,
      questResult.status === 'rejected' ? `quest: ${questResult.reason?.message || questResult.reason}` : null
    ].filter(Boolean)
  };
}

module.exports = {
  fetchAttieFeeds,
  fetchAttieQuest,
  getAttieSignals
};
