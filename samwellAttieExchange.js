'use strict';

// Bidirectional signal exchange between Samwell (ranking agent) and Attie (Bluesky's signal agent).
// Samwell's outbound insights are staged locally: Attie exposes no write API, so the "send" half of
// the exchange is a normalized bundle other consumers can read, not a live push.

const MAX_COOP_ADJUSTMENT = Number(process.env.SAMWELL_COOP_MAX_ADJUSTMENT || 0.1);
const EMPHASIS_THRESHOLD = Number(process.env.SAMWELL_COOP_EMPHASIS || 0.25);

function clampAdjustment(factor) {
  return Math.max(-MAX_COOP_ADJUSTMENT, Math.min(MAX_COOP_ADJUSTMENT, factor));
}

function clampUnit(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-1, Math.min(1, n));
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

// Scales a record of numbers into [-1,1] by its largest magnitude.
function normalizeRecord(record = {}) {
  const entries = Object.entries(record).filter(([, v]) => Number.isFinite(Number(v)));
  if (!entries.length) return {};

  const max = Math.max(...entries.map(([, v]) => Math.abs(Number(v))));
  if (!max) return Object.fromEntries(entries.map(([k]) => [k, 0]));

  return Object.fromEntries(entries.map(([k, v]) => [k, clampUnit(Number(v) / max)]));
}

function topN(record = {}, count = 5) {
  return Object.entries(record)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, count)
    .map(([name, strength]) => ({ name, strength: Number(Number(strength).toFixed(4)) }));
}

function extractSamwellInsights(feedId, unifiedWeights = {}, predictiveModel = null, crossFeedProfile = null) {
  const clusters = normalizeRecord(unifiedWeights.clusterWeights || {});

  // Trending and influencer are scalars; express them relative to the strongest cluster weight.
  const clusterMax = Math.max(1, ...Object.values(unifiedWeights.clusterWeights || {}).map((v) => Math.abs(num(v))));
  const trending = { overall: clampUnit(num(unifiedWeights.trendingWeight) / clusterMax) };
  const influencers = { overall: clampUnit(num(unifiedWeights.influencerWeight) / clusterMax) };

  const coefficients = {};
  if (predictiveModel?.trained && Array.isArray(predictiveModel.coefficients)) {
    const names = predictiveModel.featureNames || [];
    const raw = {};
    predictiveModel.coefficients.forEach((c, i) => { raw[names[i] || `f${i}`] = num(c); });
    Object.assign(coefficients, normalizeRecord(raw));
  }

  const shared = {};
  for (const item of crossFeedProfile?.sharedClusters || []) {
    shared[item.value] = num(item.averageScore);
  }

  const sourceRates = {};
  for (const [name, stats] of Object.entries(crossFeedProfile?.sourceRates || {})) {
    sourceRates[name] = num(stats);
  }

  return {
    agent: 'samwell',
    feedId: feedId || null,
    clusters,
    trending,
    influencers,
    predictiveCoefficients: topN(coefficients, 5),
    sharedSignals: normalizeRecord(shared),
    sourceSuccessRates: normalizeRecord(sourceRates),
    generatedAt: new Date().toISOString()
  };
}

// Attie omits weights/scores as null; treat those as "present but unranked" (1), not zero.
function strengthOr(value, fallback = 1) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function extractAttieInsights(attieSignals = null) {
  if (!attieSignals) {
    return {
      agent: 'attie',
      available: false,
      clusters: {},
      trending: {},
      influencers: {},
      influencerDensity: 0,
      feedPerformance: {}
    };
  }

  const clusterRaw = {};
  for (const cluster of attieSignals.clusters || []) {
    const id = cluster?.id || cluster?.label;
    if (id) clusterRaw[id] = strengthOr(cluster?.weight);
  }

  const trendingRaw = {};
  for (const topic of attieSignals.trending || []) {
    const key = topic?.topic || topic;
    if (key) trendingRaw[key] = strengthOr(topic?.score);
  }

  const influencerRaw = {};
  for (const person of attieSignals.influencers || []) {
    const key = person?.handle || person?.did;
    if (key) influencerRaw[key] = strengthOr(person?.score);
  }

  const feedPerformance = {};
  for (const feed of attieSignals.feeds || []) {
    if (feed?.uri) feedPerformance[feed.displayName || feed.uri] = num(feed.likeCount);
  }

  // Density saturates at 20 tracked influencers.
  const influencerDensity = clampUnit(Object.keys(influencerRaw).length / 20);

  return {
    agent: 'attie',
    available: true,
    clusters: normalizeRecord(clusterRaw),
    trending: normalizeRecord(trendingRaw),
    influencers: normalizeRecord(influencerRaw),
    influencerDensity,
    feedPerformance: normalizeRecord(feedPerformance)
  };
}

function compareDomain(samwellDomain = {}, attieDomain = {}, domainName) {
  const keys = new Set([...Object.keys(samwellDomain), ...Object.keys(attieDomain)]);
  const agreement = [];
  const divergence = [];
  const reinforcement = {};
  const correction = {};

  for (const key of keys) {
    const s = clampUnit(samwellDomain[key] ?? 0);
    const a = clampUnit(attieDomain[key] ?? 0);
    const sEmphasis = Math.abs(s) >= EMPHASIS_THRESHOLD;
    const aEmphasis = Math.abs(a) >= EMPHASIS_THRESHOLD;

    if (sEmphasis && aEmphasis) {
      const strength = Math.min(Math.abs(s), Math.abs(a));
      agreement.push({ domain: domainName, key, samwell: s, attie: a, strength: Number(strength.toFixed(4)) });
      reinforcement[key] = 1 + clampAdjustment(strength * MAX_COOP_ADJUSTMENT * 10);
    } else if (sEmphasis !== aEmphasis) {
      const gap = Math.abs(s - a);
      divergence.push({
        domain: domainName,
        key,
        samwell: s,
        attie: a,
        onlyIn: sEmphasis ? 'samwell' : 'attie',
        gap: Number(gap.toFixed(4))
      });
      // Attie-only signals get pulled up; Samwell-only signals get damped toward consensus.
      correction[key] = 1 + clampAdjustment((aEmphasis ? gap : -gap) * MAX_COOP_ADJUSTMENT * 5);
    }
  }

  return { agreement, divergence, reinforcement, correction };
}

const mergeCache = new WeakMap();

// Scales a multiplier's distance from 1, so blend=1 is an exact no-op.
function scaleMultipliers(record = {}, blend = 1) {
  if (blend === 1) return record;
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, 1 + ((num(value) - 1) * blend)])
  );
}

function mergeAgentInsights(samwellInsights, attieInsights, requestContext = null, metaOptions = {}) {
  if (requestContext && mergeCache.has(requestContext)) {
    return mergeCache.get(requestContext);
  }

  // Meta layer may scale how strongly reinforcement/correction are applied.
  const blend = Number.isFinite(metaOptions.blendMultiplier) ? metaOptions.blendMultiplier : 1;

  if (!samwellInsights || !attieInsights?.available) {
    const inert = {
      applied: false,
      reason: attieInsights?.available ? 'no samwell insights' : 'no attie signals',
      agreementZones: [],
      divergenceZones: [],
      reinforcement: { clusters: {}, trending: {}, influencers: {} },
      correction: { clusters: {}, trending: {}, influencers: {} },
      predictiveMultiplier: 1
    };
    if (requestContext) mergeCache.set(requestContext, inert);
    return inert;
  }

  const clusters = compareDomain(samwellInsights.clusters, attieInsights.clusters, 'clusters');
  const trending = compareDomain(samwellInsights.trending, attieInsights.trending, 'trending');
  const influencers = compareDomain(samwellInsights.influencers, attieInsights.influencers, 'influencers');

  const agreementZones = [...clusters.agreement, ...trending.agreement, ...influencers.agreement];
  const divergenceZones = [...clusters.divergence, ...trending.divergence, ...influencers.divergence];

  // More agreement than divergence means the agents corroborate each other, so trust predictions more.
  const total = agreementZones.length + divergenceZones.length;
  const consensus = total ? (agreementZones.length - divergenceZones.length) / total : 0;

  const profile = {
    applied: true,
    agreementZones,
    divergenceZones,
    consensus: Number(consensus.toFixed(4)),
    blendMultiplier: blend,
    reinforcement: {
      clusters: scaleMultipliers(clusters.reinforcement, blend),
      trending: scaleMultipliers(trending.reinforcement, blend),
      influencers: scaleMultipliers(influencers.reinforcement, blend)
    },
    correction: {
      clusters: scaleMultipliers(clusters.correction, blend),
      trending: scaleMultipliers(trending.correction, blend),
      influencers: scaleMultipliers(influencers.correction, blend)
    },
    predictiveMultiplier: 1 + clampAdjustment(consensus * MAX_COOP_ADJUSTMENT),
    influencerDensity: attieInsights.influencerDensity,
    generatedAt: new Date().toISOString()
  };

  if (requestContext) mergeCache.set(requestContext, profile);
  return profile;
}

function multiplierFor(profile, domain, key) {
  const reinforce = profile.reinforcement?.[domain]?.[key];
  if (Number.isFinite(reinforce)) return reinforce;
  const correct = profile.correction?.[domain]?.[key];
  if (Number.isFinite(correct)) return correct;
  return 1;
}

function applyCooperativeAdjustments(unifiedWeights = {}, cooperativeInsightProfile = {}) {
  if (!cooperativeInsightProfile.applied) {
    return { ...unifiedWeights, cooperative: { applied: false, reason: cooperativeInsightProfile.reason || 'inert' } };
  }

  const clusterWeights = {};
  for (const [key, value] of Object.entries(unifiedWeights.clusterWeights || {})) {
    clusterWeights[key] = Math.max(0, Math.round(num(value) * multiplierFor(cooperativeInsightProfile, 'clusters', key)));
  }

  const trendingWeight = Math.max(0, Math.round(
    num(unifiedWeights.trendingWeight) * multiplierFor(cooperativeInsightProfile, 'trending', 'overall')
  ));
  const influencerWeight = Math.max(0, Math.round(
    num(unifiedWeights.influencerWeight) * multiplierFor(cooperativeInsightProfile, 'influencers', 'overall')
  ));

  return {
    ...unifiedWeights,
    clusterWeights,
    trendingWeight,
    influencerWeight,
    predictiveMultiplier: num(unifiedWeights.predictiveMultiplier || 1) * cooperativeInsightProfile.predictiveMultiplier,
    cooperative: {
      applied: true,
      consensus: cooperativeInsightProfile.consensus,
      agreementCount: cooperativeInsightProfile.agreementZones.length,
      divergenceCount: cooperativeInsightProfile.divergenceZones.length,
      predictiveMultiplier: cooperativeInsightProfile.predictiveMultiplier,
      before: {
        clusterWeights: unifiedWeights.clusterWeights || {},
        trendingWeight: num(unifiedWeights.trendingWeight),
        influencerWeight: num(unifiedWeights.influencerWeight)
      }
    }
  };
}

function applyAttieCooperativeCandidates(candidateSources = [], cooperativeInsightProfile = {}) {
  if (!cooperativeInsightProfile.applied || !candidateSources.length) {
    return { priorities: candidateSources, applied: false, order: candidateSources.map((p) => p.name) };
  }

  const strong = new Set(cooperativeInsightProfile.agreementZones.map((z) => String(z.key).toLowerCase()));
  const weak = new Set(
    cooperativeInsightProfile.divergenceZones
      .filter((z) => z.onlyIn === 'samwell')
      .map((z) => String(z.key).toLowerCase())
  );

  const adjusted = candidateSources.map((source) => {
    const name = String(source.name || '').toLowerCase();
    let multiplier = 1;

    if ([...strong].some((key) => key && name.includes(key))) {
      multiplier = 1 + MAX_COOP_ADJUSTMENT;
    } else if ([...weak].some((key) => key && name.includes(key))) {
      multiplier = 1 - MAX_COOP_ADJUSTMENT;
    }

    return {
      ...source,
      priority: Number((num(source.priority) * multiplier).toFixed(4)),
      cooperativeMultiplier: multiplier
    };
  }).sort((a, b) => b.priority - a.priority);

  return { priorities: adjusted, applied: true, order: adjusted.map((p) => p.name) };
}

module.exports = {
  MAX_COOP_ADJUSTMENT,
  EMPHASIS_THRESHOLD,
  extractSamwellInsights,
  extractAttieInsights,
  mergeAgentInsights,
  applyCooperativeAdjustments,
  applyAttieCooperativeCandidates
};
