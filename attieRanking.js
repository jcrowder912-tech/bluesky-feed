'use strict';

// Per-post Attie score adjustments, extracted from samwell.js so the feed server can rank without
// pulling in the CLI (and its credential/log file paths, which Vercel's tracer would bundle).
// Weights come from attieConfig.js; keep tuning there, not here.

const attieConfig = require('./attieConfig.js');

// samwell.js registers its runtime state here so the CLI keeps its implicit-signals behaviour.
let fallbackSignalsProvider = null;

function setFallbackSignalsProvider(fn) {
  fallbackSignalsProvider = typeof fn === 'function' ? fn : null;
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

function applyAttieClusters(post, attieSignals, config = attieConfig) {
  const clusters = attieSignals?.clusters || [];
  if (!post || !clusters.length) return 0;

  const text = getPostText(post);
  if (!text) return 0;

  const weights = config?.clusterWeights || {};
  let score = 0;

  for (const cluster of clusters) {
    const id = cluster?.id || cluster?.label;
    const weight = Number(weights[id]);
    if (!id || !Number.isFinite(weight)) continue;
    if (matchesTerm(text, id) || matchesTerm(text, cluster?.label)) {
      score += weight;
    }
  }

  return score;
}

function applyAttieInfluencers(post, attieSignals, config = attieConfig) {
  const influencers = attieSignals?.influencers || [];
  if (!post || !influencers.length) return 0;

  const authorDid = post?.author?.did || null;
  const authorHandle = post?.author?.handle || null;
  if (!authorDid && !authorHandle) return 0;

  const isInfluencer = influencers.some((entry) => (
    (entry?.did && entry.did === authorDid) ||
    (entry?.handle && authorHandle && entry.handle.toLowerCase() === authorHandle.toLowerCase())
  ));

  if (!isInfluencer) return 0;

  const weight = Number(config?.influencerWeight);
  return Number.isFinite(weight) ? weight : 0;
}

function applyAttieTrending(post, attieSignals, config = attieConfig) {
  const trending = attieSignals?.trending || [];
  if (!post || !trending.length) return 0;

  const text = getPostText(post);
  if (!text) return 0;

  const matched = trending.some((entry) => matchesTerm(text, entry?.topic || entry));
  if (!matched) return 0;

  const weight = Number(config?.trendingWeight);
  return Number.isFinite(weight) ? weight : 0;
}

function integrateAttieSignalsIntoRanking(post, baseScore, attieSignals, config = attieConfig, fallbackBoostFn = null) {
  const signals = attieSignals || (fallbackSignalsProvider ? fallbackSignalsProvider() : null);
  const start = Number.isFinite(baseScore) ? baseScore : 0;

  const adjustments = [
    applyAttieClusters(post, signals, config),
    applyAttieInfluencers(post, signals, config),
    applyAttieTrending(post, signals, config)
  ];

  let score = adjustments.reduce(
    (total, delta) => total + (Number.isFinite(delta) ? delta : 0),
    start
  );

  // Explicit fallback keyword boost when Attie clusters are silent
  if (fallbackBoostFn && (!signals || !signals.clusters || signals.clusters.length === 0 || signals.clusters.every(c => c.id === 'comedy' || c.id === 'dev'))) {
    score += fallbackBoostFn(post);
  }

  return score;
}

module.exports = {
  setFallbackSignalsProvider,
  getPostText,
  matchesTerm,
  applyAttieClusters,
  applyAttieInfluencers,
  applyAttieTrending,
  integrateAttieSignalsIntoRanking
};
