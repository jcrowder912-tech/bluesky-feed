'use strict';

// Self-optimizing layer. Adjusts Attie weights and candidate source priority from historical
// performance. All adjustments are bounded and reversible via samwellMetrics.clearFeedMetrics().

const { dynamicAttieWeights } = require('./attieCoGenerator.js');
const { computePerformanceScore } = require('./samwellMetrics.js');

const MAX_ADJUSTMENT = Number(process.env.SAMWELL_AUTOTUNE_MAX_ADJUSTMENT || 0.2);
const MIN_SAMPLES = Number(process.env.SAMWELL_AUTOTUNE_MIN_SAMPLES || 3);
const NEUTRAL_SCORE = 50;
const FRESHNESS_HALFLIFE_MS = 24 * 60 * 60 * 1000;

function clampAdjustment(factor) {
  return Math.max(-MAX_ADJUSTMENT, Math.min(MAX_ADJUSTMENT, factor));
}

function scale(value, factor) {
  const base = Number(value);
  if (!Number.isFinite(base)) return 0;
  return Math.max(0, Math.round(base * (1 + factor)));
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

// Converts a 0-100 performance score into a bounded -MAX..+MAX multiplier delta.
function performanceFactor(score) {
  return clampAdjustment(((num(score) - NEUTRAL_SCORE) / NEUTRAL_SCORE) * MAX_ADJUSTMENT);
}

// Signal-specific factor: how much this signal contributed relative to total influence.
function signalFactor(hits, totalHits, globalFactor) {
  if (!totalHits) return globalFactor;
  const share = num(hits) / totalHits;
  // Reward signals carrying more than an even share, penalise those carrying less.
  const evenShare = 1 / 3;
  return clampAdjustment(globalFactor + ((share - evenShare) * MAX_ADJUSTMENT));
}

function autotuneWeights(feedDefinition = {}, attieSignals = null, historicalMetrics = null, staticConfig = undefined, metaOptions = {}) {
  // Meta layer may widen or narrow the cap; defaults to the configured MAX_ADJUSTMENT.
  const capMultiplier = Number.isFinite(metaOptions.capMultiplier) ? metaOptions.capMultiplier : 1;
  const effectiveCap = MAX_ADJUSTMENT * capMultiplier;
  const capped = (factor) => Math.max(-effectiveCap, Math.min(effectiveCap, Number(factor) || 0));

  const base = dynamicAttieWeights(attieSignals, feedDefinition, staticConfig || feedDefinition.scorer?.staticConfig);

  const samples = num(historicalMetrics?.sampleCount);
  if (!historicalMetrics || samples < MIN_SAMPLES) {
    return {
      ...base,
      autotune: {
        applied: false,
        reason: samples ? `need ${MIN_SAMPLES} samples, have ${samples}` : 'no history',
        performanceScore: num(historicalMetrics?.performanceScore),
        samples
      }
    };
  }

  const performanceScore = Number.isFinite(historicalMetrics.performanceScore)
    ? historicalMetrics.performanceScore
    : computePerformanceScore(historicalMetrics.totals);

  const globalFactor = performanceFactor(performanceScore);
  const influence = historicalMetrics.influence || {};
  const totalHits = num(influence.clusterMatches) + num(influence.trendingHits) + num(influence.influencerHits);

  const clusterFactor = signalFactor(influence.clusterMatches, totalHits, globalFactor);
  const trendingFactor = signalFactor(influence.trendingHits, totalHits, globalFactor);
  const influencerFactor = signalFactor(influence.influencerHits, totalHits, globalFactor);

  const clusterWeights = {};
  for (const [key, value] of Object.entries(base.clusterWeights || {})) {
    clusterWeights[key] = scale(value, capped(clusterFactor));
  }

  return {
    clusterWeights,
    trendingWeight: scale(base.trendingWeight, capped(trendingFactor)),
    influencerWeight: scale(base.influencerWeight, capped(influencerFactor)),
    meta: base.meta,
    autotune: {
      applied: true,
      performanceScore,
      samples,
      effectiveCap: Number(effectiveCap.toFixed(4)),
      capMultiplier,
      globalFactor: Number(globalFactor.toFixed(3)),
      clusterFactor: Number(clusterFactor.toFixed(3)),
      trendingFactor: Number(trendingFactor.toFixed(3)),
      influencerFactor: Number(influencerFactor.toFixed(3)),
      before: {
        clusterWeights: base.clusterWeights,
        trendingWeight: base.trendingWeight,
        influencerWeight: base.influencerWeight
      }
    }
  };
}

function freshnessScore(lastSeenAt) {
  if (!lastSeenAt) return 0;
  const age = Date.now() - new Date(lastSeenAt).getTime();
  if (!Number.isFinite(age) || age < 0) return 1;
  return Math.max(0, Math.min(1, Math.exp(-age / FRESHNESS_HALFLIFE_MS)));
}

function rate(numerator, denominator) {
  const d = num(denominator);
  if (!d) return 0;
  return Math.max(0, Math.min(1, num(numerator) / d));
}

function autotuneCandidateSources(feedDefinition = {}, historicalMetrics = null) {
  const bySource = historicalMetrics?.bySource || {};
  const names = Object.keys(bySource);

  if (!names.length) {
    return { priorities: [], applied: false, reason: 'no source history' };
  }

  const priorities = names.map((name) => {
    const stats = bySource[name];
    const impressions = num(stats.impressions);
    const ctr = rate(stats.clicks, impressions);
    const engagement = rate(num(stats.likes) + num(stats.reposts) + num(stats.replies), impressions * 3);
    const freshness = freshnessScore(stats.lastSeenAt);

    // Engagement dominates, click-through supports it, freshness breaks ties.
    const priority = (engagement * 0.5) + (ctr * 0.3) + (freshness * 0.2);

    return {
      name,
      priority: Number(priority.toFixed(4)),
      ctr: Number(ctr.toFixed(4)),
      engagement: Number(engagement.toFixed(4)),
      freshness: Number(freshness.toFixed(4)),
      samples: num(stats.samples)
    };
  }).sort((a, b) => b.priority - a.priority);

  return { priorities, applied: true, order: priorities.map((p) => p.name) };
}

// Maps predicted engagement (0..1) onto a bounded multiplier centred on 1.
function predictiveBoost(predictedEngagement) {
  const p = Math.max(0, Math.min(1, Number(predictedEngagement)));
  if (!Number.isFinite(p)) return 1;
  return 1 + clampAdjustment((p - 0.5) * 2 * MAX_ADJUSTMENT);
}

function predictiveSourcePrioritization(sourcePredictions = {}, autotuned = null, options = {}) {
  const blend = Number.isFinite(options.blend) ? options.blend : 0.5;
  const autoMap = new Map((autotuned?.priorities || []).map((p) => [p.name, p.priority]));
  const names = new Set([...Object.keys(sourcePredictions), ...autoMap.keys()]);

  if (!names.size) {
    return { priorities: [], applied: false, reason: 'no source signals' };
  }

  const priorities = Array.from(names).map((name) => {
    const predicted = Math.max(0, Math.min(1, Number(sourcePredictions[name]) || 0));
    const historical = Math.max(0, Math.min(1, Number(autoMap.get(name)) || 0));
    const combined = (predicted * blend) + (historical * (1 - blend));
    return {
      name,
      priority: Number(combined.toFixed(4)),
      predicted: Number(predicted.toFixed(4)),
      historical: Number(historical.toFixed(4))
    };
  }).sort((a, b) => b.priority - a.priority);

  return { priorities, applied: true, order: priorities.map((p) => p.name), blend };
}

module.exports = {
  MAX_ADJUSTMENT,
  MIN_SAMPLES,
  autotuneWeights,
  autotuneCandidateSources,
  predictiveBoost,
  predictiveSourcePrioritization,
  performanceFactor
};
