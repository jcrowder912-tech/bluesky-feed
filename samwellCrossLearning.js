'use strict';

// Cross-feed learning: lets each feed benefit from what the others have learned.
// All propagated adjustments are capped so one feed cannot destabilise the ecosystem.

const MAX_CROSS_ADJUSTMENT = Number(process.env.SAMWELL_CROSS_MAX_ADJUSTMENT || 0.1);

function clampAdjustment(factor) {
  return Math.max(-MAX_CROSS_ADJUSTMENT, Math.min(MAX_CROSS_ADJUSTMENT, factor));
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function mean(values) {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function pearson(a, b) {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;

  const x = a.slice(0, n);
  const y = b.slice(0, n);
  const mx = mean(x);
  const my = mean(y);

  let num1 = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i += 1) {
    const a1 = x[i] - mx;
    const b1 = y[i] - my;
    num1 += a1 * b1;
    dx += a1 * a1;
    dy += b1 * b1;
  }

  const denom = Math.sqrt(dx * dy);
  if (!denom) return 0;
  return Math.max(-1, Math.min(1, num1 / denom));
}

function signalRates(history) {
  const impressions = num(history?.totals?.impressions) || 1;
  const influence = history?.influence || {};
  return [
    num(influence.clusterMatches) / impressions,
    num(influence.trendingHits) / impressions,
    num(influence.influencerHits) / impressions
  ];
}

function performanceSeries(history) {
  return (history?.entries || [])
    .map((entry) => num(entry.performanceScore))
    .filter((v) => Number.isFinite(v));
}

function collectShared(histories, extractor, minFeeds = 2) {
  const counts = new Map();

  for (const [feedId, history] of Object.entries(histories)) {
    const seen = new Set();
    for (const entry of history?.entries || []) {
      if (num(entry.performanceScore) <= 0) continue;
      for (const value of extractor(entry) || []) {
        if (!value || seen.has(value)) continue;
        seen.add(value);
        const record = counts.get(value) || { value, feeds: new Set(), scoreSum: 0, samples: 0 };
        record.feeds.add(feedId);
        record.scoreSum += num(entry.performanceScore);
        record.samples += 1;
        counts.set(value, record);
      }
    }
  }

  return Array.from(counts.values())
    .filter((r) => r.feeds.size >= minFeeds)
    .map((r) => ({
      value: r.value,
      feeds: Array.from(r.feeds),
      averageScore: r.samples ? Number((r.scoreSum / r.samples).toFixed(2)) : 0
    }))
    .sort((a, b) => b.averageScore - a.averageScore);
}

function aggregateCrossFeedMetrics(allHistoricalMetrics = {}) {
  // Feeds with no history would otherwise score 0 and drag the ecosystem baseline down.
  const feedIds = Object.keys(allHistoricalMetrics)
    .filter((id) => allHistoricalMetrics[id] && num(allHistoricalMetrics[id].sampleCount) > 0);

  if (!feedIds.length) {
    return {
      feedIds: [],
      globalAverage: 0,
      perFeed: {},
      correlations: [],
      sharedClusters: [],
      sharedTrending: [],
      sharedInfluencers: [],
      generatedAt: new Date().toISOString(),
      applied: false,
      reason: 'no feed history'
    };
  }
  const perFeed = {};
  const scores = [];

  for (const feedId of feedIds) {
    const history = allHistoricalMetrics[feedId];
    const score = num(history?.performanceScore);
    scores.push(score);
    perFeed[feedId] = {
      performanceScore: score,
      samples: num(history?.sampleCount),
      signalRates: signalRates(history),
      averagePredictedEngagement: history?.averagePredictedEngagement ?? null
    };
  }

  const globalAverage = Number(mean(scores).toFixed(2));

  for (const feedId of feedIds) {
    perFeed[feedId].deltaVsGlobal = Number((perFeed[feedId].performanceScore - globalAverage).toFixed(2));
  }

  const correlations = [];
  for (let i = 0; i < feedIds.length; i += 1) {
    for (let j = i + 1; j < feedIds.length; j += 1) {
      const a = feedIds[i];
      const b = feedIds[j];
      correlations.push({
        feeds: [a, b],
        performance: Number(pearson(
          performanceSeries(allHistoricalMetrics[a]),
          performanceSeries(allHistoricalMetrics[b])
        ).toFixed(4)),
        signals: Number(pearson(perFeed[a].signalRates, perFeed[b].signalRates).toFixed(4))
      });
    }
  }

  return {
    feedIds,
    globalAverage,
    perFeed,
    correlations,
    sharedClusters: collectShared(allHistoricalMetrics, (e) => e?.influence?.matchedClusters),
    sharedTrending: collectShared(allHistoricalMetrics, (e) => e?.sharedTrending),
    sharedInfluencers: collectShared(allHistoricalMetrics, (e) => e?.sharedInfluencers),
    generatedAt: new Date().toISOString(),
    applied: true
  };
}

function deriveCrossFeedAdjustments(crossFeedProfile = {}, feedDefinition = {}) {
  const feedId = feedDefinition.id;
  const self = crossFeedProfile.perFeed?.[feedId];

  if (!crossFeedProfile.applied || !self || crossFeedProfile.feedIds.length < 2) {
    return {
      applied: false,
      reason: crossFeedProfile.reason || 'need at least 2 feeds with history',
      clusterMultipliers: {},
      trendingMultiplier: 1,
      influencerMultiplier: 1,
      predictiveMultiplier: 1,
      sourceMultipliers: {}
    };
  }

  // Feeds below the ecosystem baseline lean on what is working elsewhere; feeds above hold course.
  const gap = (crossFeedProfile.globalAverage - self.performanceScore) / 100;
  const convergence = clampAdjustment(gap * MAX_CROSS_ADJUSTMENT * 10);

  const focus = (feedDefinition.attieClusterFocus || []).map((c) => String(c).toLowerCase());
  const clusterMultipliers = {};
  for (const shared of crossFeedProfile.sharedClusters) {
    const boost = focus.includes(String(shared.value).toLowerCase())
      ? convergence
      : convergence * 0.5;
    clusterMultipliers[shared.value] = 1 + clampAdjustment(boost);
  }

  const peers = crossFeedProfile.correlations.filter((c) => c.feeds.includes(feedId));
  const avgCorrelation = mean(peers.map((c) => c.performance));

  const sourceMultipliers = {};
  for (const shared of crossFeedProfile.sharedTrending) {
    sourceMultipliers[shared.value] = 1 + clampAdjustment(convergence);
  }

  return {
    applied: true,
    feedId,
    convergence: Number(convergence.toFixed(4)),
    avgCorrelation: Number(avgCorrelation.toFixed(4)),
    clusterMultipliers,
    trendingMultiplier: 1 + clampAdjustment(convergence * (crossFeedProfile.sharedTrending.length ? 1 : 0.5)),
    influencerMultiplier: 1 + clampAdjustment(convergence * (crossFeedProfile.sharedInfluencers.length ? 1 : 0.5)),
    // Well-correlated peers make predictions more trustworthy, so allow slightly more influence.
    predictiveMultiplier: 1 + clampAdjustment(avgCorrelation * MAX_CROSS_ADJUSTMENT),
    sourceMultipliers
  };
}

const mergeCache = new WeakMap();

function mergeFeedIntelligence(dynamicWeights, autotunedWeights, predictiveWeights, crossFeedAdjustments, requestContext = null) {
  if (requestContext && mergeCache.has(requestContext)) {
    return mergeCache.get(requestContext);
  }

  // Autotuned weights already incorporate dynamic weights when applied.
  const source = autotunedWeights?.autotune?.applied ? autotunedWeights : (dynamicWeights || {});
  const baseClusters = source.clusterWeights || {};
  const cross = crossFeedAdjustments || {};

  const clusterWeights = {};
  for (const [key, value] of Object.entries(baseClusters)) {
    const multiplier = cross.applied ? (cross.clusterMultipliers?.[key] ?? 1) : 1;
    clusterWeights[key] = Math.max(0, Math.round(num(value) * multiplier));
  }

  const trendingWeight = Math.max(0, Math.round(
    num(source.trendingWeight) * (cross.applied ? cross.trendingMultiplier : 1)
  ));
  const influencerWeight = Math.max(0, Math.round(
    num(source.influencerWeight) * (cross.applied ? cross.influencerMultiplier : 1)
  ));

  const predictiveMultiplier = (predictiveWeights?.enabled === false ? 1 : 1) *
    (cross.applied ? cross.predictiveMultiplier : 1);

  const unified = {
    clusterWeights,
    trendingWeight,
    influencerWeight,
    predictiveMultiplier,
    meta: {
      autotuneApplied: Boolean(autotunedWeights?.autotune?.applied),
      crossApplied: Boolean(cross.applied),
      predictiveTrained: Boolean(predictiveWeights?.trained),
      convergence: cross.convergence ?? 0,
      avgCorrelation: cross.avgCorrelation ?? 0,
      before: {
        clusterWeights: baseClusters,
        trendingWeight: num(source.trendingWeight),
        influencerWeight: num(source.influencerWeight)
      }
    }
  };

  if (requestContext) mergeCache.set(requestContext, unified);
  return unified;
}

function applyCrossFeedSourceMultipliers(priorities = [], crossFeedAdjustments = {}) {
  if (!crossFeedAdjustments.applied) return { priorities, applied: false };

  const adjusted = priorities.map((p) => {
    const multiplier = crossFeedAdjustments.sourceMultipliers?.[p.name] ?? 1;
    return { ...p, priority: Number((num(p.priority) * multiplier).toFixed(4)), crossMultiplier: multiplier };
  }).sort((a, b) => b.priority - a.priority);

  return { priorities: adjusted, applied: true, order: adjusted.map((p) => p.name) };
}

module.exports = {
  MAX_CROSS_ADJUSTMENT,
  aggregateCrossFeedMetrics,
  deriveCrossFeedAdjustments,
  mergeFeedIntelligence,
  applyCrossFeedSourceMultipliers,
  pearson
};
