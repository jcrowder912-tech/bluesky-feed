'use strict';

// Merges Attie signals with network-fetched posts. Fetch + rank only; no CLI concerns here.

const PUBLIC_APPVIEW = 'https://public.api.bsky.app';

function isUpstreamDegraded(err) {
  const status = Number(err?.status || 0);
  const label = String(err?.error || '');
  return status === 502 || status === 503 || status === 504 ||
    label === 'UpstreamFailure' || label === 'UpstreamTimeout';
}

// Timeline responses wrap posts as { post, reason }; author feeds and raw posts vary.
function unwrapPost(item) {
  return item?.post || item;
}

function baseScoreFor(post) {
  return Number.isFinite(post?.score) ? post.score : 0;
}

function defaultScorer(post, baseScore, attieSignals) {
  const { integrateAttieSignalsIntoRanking } = require('./attieRanking.js');
  return integrateAttieSignalsIntoRanking(post, baseScore, attieSignals);
}

function buildHybridFeed(posts, attieSignals, options = {}) {
  const scoreFn = options.scoreFn || defaultScorer;
  const items = Array.isArray(posts) ? posts : [];

  return items
    .map((item, index) => {
      const post = unwrapPost(item);
      const baseScore = baseScoreFor(post);
      const score = scoreFn(post, baseScore, attieSignals);
      return {
        post,
        reason: item?.reason || null,
        baseScore,
        attieDelta: (Number.isFinite(score) ? score : baseScore) - baseScore,
        score: Number.isFinite(score) ? score : baseScore,
        originalIndex: index
      };
    })
    // Stable sort: equal scores keep the order the network returned them in.
    .sort((a, b) => (b.score - a.score) || (a.originalIndex - b.originalIndex));
}

async function fetchTimelineWithFallback(agent, options = {}) {
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? Math.min(options.limit, 100) : 30;
  const actor = options.actor || agent?.session?.did || null;
  const primary = options.actor ? 'getAuthorFeed' : 'getTimeline';

  try {
    const res = options.actor
      ? await agent.getAuthorFeed({ actor, limit })
      : await agent.getTimeline({ limit });
    return { posts: res?.data?.feed || [], source: `bsky.social:${primary}`, usedFallback: false };
  } catch (err) {
    if (!isUpstreamDegraded(err)) throw err;
    if (!actor) throw err;

    const { BskyAgent } = require('@atproto/api');
    const publicAgent = new BskyAgent({ service: PUBLIC_APPVIEW });

    let res;
    try {
      res = await publicAgent.getAuthorFeed({ actor, limit });
    } catch (fallbackErr) {
      const combined = new Error(
        `Both feed sources are degraded. ${primary}: ${err?.message || err}. ` +
        `${PUBLIC_APPVIEW}: ${fallbackErr?.message || fallbackErr}`
      );
      combined.primaryError = err;
      combined.fallbackError = fallbackErr;
      throw combined;
    }

    return {
      posts: res?.data?.feed || [],
      source: `${PUBLIC_APPVIEW}:getAuthorFeed`,
      usedFallback: true,
      fallbackReason: err?.message || String(err)
    };
  }
}

module.exports = {
  buildHybridFeed,
  fetchTimelineWithFallback,
  isUpstreamDegraded,
  PUBLIC_APPVIEW
};
