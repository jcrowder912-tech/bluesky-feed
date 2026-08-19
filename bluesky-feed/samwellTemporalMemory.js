'use strict';

// Long-term memory. Where the fast loops react within a request, this layer moves on the scale of
// weeks: moving averages, seasonality, persistent signals, and directional drift.

const {
  recordTemporalSnapshot: persistSnapshot,
  getTemporalMemory,
  clearTemporalMemory,
  isoWeekKey
} = require('./samwellMetrics.js');

const MAX_TEMPORAL_ADJUSTMENT = Number(process.env.SAMWELL_TEMPORAL_MAX_ADJUSTMENT || 0.05);
const PERSISTENCE_WEEKS = Number(process.env.SAMWELL_PERSISTENCE_WEEKS || 3);
const PERSISTENCE_THRESHOLD = Number(process.env.SAMWELL_PERSISTENCE_THRESHOLD || 0.5);
const MIN_WEEKS_FOR_DRIFT = 2;

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function clampUnit(value) {
  return Math.max(-1, Math.min(1, num(value)));
}

function clampAdjustment(value) {
  return Math.max(-MAX_TEMPORAL_ADJUSTMENT, Math.min(MAX_TEMPORAL_ADJUSTMENT, num(value)));
}

function mean(values) {
  const nums = values.map(num).filter((v) => Number.isFinite(v));
  if (!nums.length) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

// Least-squares slope over evenly spaced points, normalized by magnitude into [-1,1].
function normalizedSlope(values) {
  const n = values.length;
  if (n < MIN_WEEKS_FOR_DRIFT) return 0;

  const xs = values.map((_, i) => i);
  const mx = mean(xs);
  const my = mean(values);

  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < n; i += 1) {
    numerator += (xs[i] - mx) * (num(values[i]) - my);
    denominator += (xs[i] - mx) ** 2;
  }
  if (!denominator) return 0;

  const slope = numerator / denominator;
  const scale = Math.max(Math.abs(my), 1e-6);
  return clampUnit(slope / scale);
}

function recordTemporalSnapshot(feedId, unifiedWeights = {}, attieShadowModel = null, latentFactors = {}, extra = {}) {
  return persistSnapshot(feedId, {
    weights: {
      clusterWeights: unifiedWeights.clusterWeights || {},
      trendingWeight: num(unifiedWeights.trendingWeight),
      influencerWeight: num(unifiedWeights.influencerWeight),
      predictiveMultiplier: num(unifiedWeights.predictiveMultiplier || 1)
    },
    shadowStrengths: attieShadowModel?.clusterStrengths || {},
    coherence: num(extra.coherence),
    latentFactors: latentFactors || {},
    coefficientSummary: extra.coefficientSummary || {},
    performanceScore: num(extra.performanceScore),
    sourcesUsed: extra.sourcesUsed || [],
    at: extra.at
  });
}

function groupByWeek(rows) {
  const weeks = new Map();
  for (const row of rows) {
    const key = row.week || isoWeekKey(new Date(row.recordedAt));
    if (!weeks.has(key)) weeks.set(key, []);
    weeks.get(key).push(row);
  }
  return Array.from(weeks.entries()).sort((a, b) => a[0].localeCompare(b[0]));
}

function averageWeek(rows) {
  const clusterKeys = new Set();
  rows.forEach((r) => Object.keys(r.weights?.clusterWeights || {}).forEach((k) => clusterKeys.add(k)));

  const clusterWeights = {};
  for (const key of clusterKeys) {
    clusterWeights[key] = mean(rows.map((r) => num(r.weights?.clusterWeights?.[key])));
  }

  const shadowKeys = new Set();
  rows.forEach((r) => Object.keys(r.shadowStrengths || {}).forEach((k) => shadowKeys.add(k)));
  const shadowStrengths = {};
  for (const key of shadowKeys) {
    shadowStrengths[key] = mean(rows.map((r) => num(r.shadowStrengths?.[key])));
  }

  const factorKeys = new Set();
  rows.forEach((r) => Object.keys(r.latentFactors || {}).forEach((k) => factorKeys.add(k)));
  const latentFactors = {};
  for (const key of factorKeys) {
    latentFactors[key] = mean(rows.map((r) => num(r.latentFactors?.[key])));
  }

  return {
    samples: rows.length,
    clusterWeights,
    shadowStrengths,
    latentFactors,
    trendingWeight: mean(rows.map((r) => num(r.weights?.trendingWeight))),
    influencerWeight: mean(rows.map((r) => num(r.weights?.influencerWeight))),
    coherence: mean(rows.map((r) => num(r.coherence))),
    performanceScore: mean(rows.map((r) => num(r.performanceScore)))
  };
}

function movingAverage(weeklySeries, windowSize, selector) {
  const window = weeklySeries.slice(-windowSize);
  if (!window.length) return 0;
  return Number(mean(window.map(selector)).toFixed(4));
}

function detectSeasonal(rows) {
  const weekday = rows.filter((r) => !r.isWeekend);
  const weekend = rows.filter((r) => r.isWeekend);

  const byMonth = {};
  for (const row of rows) {
    const key = String(row.month || new Date(row.recordedAt).getMonth() + 1);
    if (!byMonth[key]) byMonth[key] = [];
    byMonth[key].push(num(row.performanceScore));
  }

  const monthAverages = Object.fromEntries(
    Object.entries(byMonth).map(([month, values]) => [month, Number(mean(values).toFixed(2))])
  );

  const weekdayAvg = Number(mean(weekday.map((r) => num(r.performanceScore))).toFixed(2));
  const weekendAvg = Number(mean(weekend.map((r) => num(r.performanceScore))).toFixed(2));

  return {
    weekdayAverage: weekdayAvg,
    weekendAverage: weekendAvg,
    weekdaySamples: weekday.length,
    weekendSamples: weekend.length,
    // Positive means weekends outperform weekdays.
    weekendLift: weekday.length && weekend.length
      ? Number(((weekendAvg - weekdayAvg) / Math.max(weekdayAvg, 1)).toFixed(4))
      : 0,
    monthAverages
  };
}

function findPersistentFactors(weeklySeries) {
  const counts = new Map();

  for (const [, week] of weeklySeries) {
    for (const [name, value] of Object.entries(week.latentFactors || {})) {
      if (Math.abs(num(value)) < PERSISTENCE_THRESHOLD) continue;
      const record = counts.get(name) || { name, weeks: 0, total: 0 };
      record.weeks += 1;
      record.total += num(value);
      counts.set(name, record);
    }
  }

  return Array.from(counts.values())
    .filter((r) => r.weeks >= PERSISTENCE_WEEKS)
    .map((r) => ({ name: r.name, weeks: r.weeks, averageStrength: Number((r.total / r.weeks).toFixed(4)) }))
    .sort((a, b) => Math.abs(b.averageStrength) - Math.abs(a.averageStrength));
}

function aggregateTemporalMemory(feedId = null) {
  const rows = getTemporalMemory(feedId);

  if (!rows.length) {
    return {
      applied: false,
      reason: 'no temporal memory',
      weeks: 0,
      movingAverages: {},
      seasonal: {},
      persistentFactors: [],
      drift: {}
    };
  }

  const grouped = groupByWeek(rows);
  const weekly = grouped.map(([week, weekRows]) => [week, averageWeek(weekRows)]);
  const series = weekly.map(([, w]) => w);

  const clusterKeys = new Set();
  series.forEach((w) => Object.keys(w.clusterWeights).forEach((k) => clusterKeys.add(k)));

  const clusterDrift = {};
  const clusterAverages4 = {};
  const clusterAverages12 = {};
  for (const key of clusterKeys) {
    const values = series.map((w) => num(w.clusterWeights[key]));
    clusterDrift[key] = Number(normalizedSlope(values).toFixed(4));
    clusterAverages4[key] = movingAverage(series, 4, (w) => num(w.clusterWeights[key]));
    clusterAverages12[key] = movingAverage(series, 12, (w) => num(w.clusterWeights[key]));
  }

  return {
    applied: true,
    feedId,
    weeks: weekly.length,
    snapshots: rows.length,
    weekKeys: weekly.map(([week]) => week),
    movingAverages: {
      fourWeek: {
        clusterWeights: clusterAverages4,
        trendingWeight: movingAverage(series, 4, (w) => w.trendingWeight),
        influencerWeight: movingAverage(series, 4, (w) => w.influencerWeight),
        coherence: movingAverage(series, 4, (w) => w.coherence),
        performanceScore: movingAverage(series, 4, (w) => w.performanceScore)
      },
      twelveWeek: {
        clusterWeights: clusterAverages12,
        trendingWeight: movingAverage(series, 12, (w) => w.trendingWeight),
        influencerWeight: movingAverage(series, 12, (w) => w.influencerWeight),
        coherence: movingAverage(series, 12, (w) => w.coherence),
        performanceScore: movingAverage(series, 12, (w) => w.performanceScore)
      }
    },
    seasonal: detectSeasonal(rows),
    persistentFactors: findPersistentFactors(weekly),
    drift: {
      clusters: clusterDrift,
      trending: Number(normalizedSlope(series.map((w) => w.trendingWeight)).toFixed(4)),
      influencer: Number(normalizedSlope(series.map((w) => w.influencerWeight)).toFixed(4)),
      coherence: Number(normalizedSlope(series.map((w) => w.coherence)).toFixed(4)),
      performance: Number(normalizedSlope(series.map((w) => w.performanceScore)).toFixed(4))
    },
    generatedAt: new Date().toISOString()
  };
}

const adjustmentCache = new WeakMap();

function deriveTemporalAdjustments(temporalProfile, feedDefinition = {}, requestContext = null, metaOptions = {}) {
  if (requestContext && adjustmentCache.has(requestContext)) {
    return adjustmentCache.get(requestContext);
  }

  // Meta layer may widen the drift cap when the slow loop is lagging.
  const driftMultiplier = Number.isFinite(metaOptions.driftMultiplier) ? metaOptions.driftMultiplier : 1;
  const effectiveCap = MAX_TEMPORAL_ADJUSTMENT * driftMultiplier;
  const cappedDrift = (value) => Math.max(-effectiveCap, Math.min(effectiveCap, num(value)));

  if (!temporalProfile?.applied || temporalProfile.weeks < MIN_WEEKS_FOR_DRIFT) {
    const inert = {
      applied: false,
      reason: temporalProfile?.applied
        ? `need ${MIN_WEEKS_FOR_DRIFT} weeks, have ${temporalProfile.weeks}`
        : (temporalProfile?.reason || 'no temporal memory'),
      clusterMultipliers: {},
      trendingMultiplier: 1,
      influencerMultiplier: 1,
      predictiveMultiplier: 1,
      sourceMultipliers: {}
    };
    if (requestContext) adjustmentCache.set(requestContext, inert);
    return inert;
  }

  const drift = temporalProfile.drift;
  const persistentNames = new Set(temporalProfile.persistentFactors.map((f) => f.name));

  const clusterMultipliers = {};
  for (const [key, value] of Object.entries(drift.clusters || {})) {
    clusterMultipliers[key] = 1 + cappedDrift(num(value) * MAX_TEMPORAL_ADJUSTMENT);
  }

  // Persistent coherence earns the predictive layer a little more room.
  const persistenceBonus = persistentNames.size ? MAX_TEMPORAL_ADJUSTMENT * 0.5 : 0;

  const result = {
    applied: true,
    weeks: temporalProfile.weeks,
    effectiveCap: Number(effectiveCap.toFixed(4)),
    driftMultiplier,
    clusterMultipliers,
    trendingMultiplier: 1 + cappedDrift(num(drift.trending) * MAX_TEMPORAL_ADJUSTMENT),
    influencerMultiplier: 1 + cappedDrift(num(drift.influencer) * MAX_TEMPORAL_ADJUSTMENT),
    predictiveMultiplier: 1 + cappedDrift((num(drift.coherence) * MAX_TEMPORAL_ADJUSTMENT) + persistenceBonus),
    sourceMultipliers: buildSourceMultipliers(temporalProfile),
    persistentFactors: temporalProfile.persistentFactors,
    seasonalLift: temporalProfile.seasonal?.weekendLift ?? 0
  };

  if (requestContext) adjustmentCache.set(requestContext, result);
  return result;
}

function buildSourceMultipliers(temporalProfile) {
  const rows = getTemporalMemory(temporalProfile.feedId);
  const bySource = new Map();

  for (const row of rows) {
    for (const source of row.sourcesUsed || []) {
      const record = bySource.get(source) || { total: 0, count: 0, weekendTotal: 0, weekendCount: 0 };
      record.total += num(row.performanceScore);
      record.count += 1;
      if (row.isWeekend) {
        record.weekendTotal += num(row.performanceScore);
        record.weekendCount += 1;
      }
      bySource.set(source, record);
    }
  }

  if (!bySource.size) return {};

  const overall = mean(Array.from(bySource.values()).map((r) => (r.count ? r.total / r.count : 0)));
  const multipliers = {};

  for (const [name, record] of bySource) {
    const avg = record.count ? record.total / record.count : 0;
    const relative = overall ? (avg - overall) / Math.max(overall, 1) : 0;
    multipliers[name] = 1 + clampAdjustment(relative * MAX_TEMPORAL_ADJUSTMENT);
  }

  return multipliers;
}

function mergeTemporalIntelligence(unifiedWeights = {}, temporalAdjustments = {}) {
  if (!temporalAdjustments.applied) {
    return {
      ...unifiedWeights,
      temporal: { applied: false, reason: temporalAdjustments.reason || 'inert' }
    };
  }

  const clusterWeights = {};
  for (const [key, value] of Object.entries(unifiedWeights.clusterWeights || {})) {
    const multiplier = temporalAdjustments.clusterMultipliers?.[key] ?? 1;
    clusterWeights[key] = Math.max(0, Math.round(num(value) * multiplier));
  }

  return {
    ...unifiedWeights,
    clusterWeights,
    trendingWeight: Math.max(0, Math.round(num(unifiedWeights.trendingWeight) * temporalAdjustments.trendingMultiplier)),
    influencerWeight: Math.max(0, Math.round(num(unifiedWeights.influencerWeight) * temporalAdjustments.influencerMultiplier)),
    predictiveMultiplier: num(unifiedWeights.predictiveMultiplier || 1) * temporalAdjustments.predictiveMultiplier,
    temporal: {
      applied: true,
      weeks: temporalAdjustments.weeks,
      persistentFactors: temporalAdjustments.persistentFactors?.map((f) => f.name) || [],
      seasonalLift: temporalAdjustments.seasonalLift,
      before: {
        clusterWeights: unifiedWeights.clusterWeights || {},
        trendingWeight: num(unifiedWeights.trendingWeight),
        influencerWeight: num(unifiedWeights.influencerWeight)
      }
    }
  };
}

function applyTemporalSourceAdjustments(priorities = [], temporalAdjustments = {}) {
  if (!temporalAdjustments.applied || !priorities.length) {
    return { priorities, applied: false, order: priorities.map((p) => p.name) };
  }

  const adjusted = priorities.map((p) => {
    const multiplier = temporalAdjustments.sourceMultipliers?.[p.name] ?? 1;
    return { ...p, priority: Number((num(p.priority) * multiplier).toFixed(4)), temporalMultiplier: multiplier };
  }).sort((a, b) => b.priority - a.priority);

  return { priorities: adjusted, applied: true, order: adjusted.map((p) => p.name) };
}

module.exports = {
  MAX_TEMPORAL_ADJUSTMENT,
  PERSISTENCE_WEEKS,
  PERSISTENCE_THRESHOLD,
  recordTemporalSnapshot,
  aggregateTemporalMemory,
  deriveTemporalAdjustments,
  mergeTemporalIntelligence,
  applyTemporalSourceAdjustments,
  getTemporalMemory,
  clearTemporalMemory,
  normalizedSlope
};
