'use strict';

// Meta-learning layer. Watches how well the fast (per-request) and slow (multi-week) loops are
// behaving, then tunes their learning rates and caps. This layer never ranks posts directly.

const {
  recordMetaSnapshot: persistSnapshot,
  getMetaMemory,
  clearMetaMemory
} = require('./samwellMetrics.js');

const MAX_META_ADJUSTMENT = Number(process.env.SAMWELL_META_MAX_ADJUSTMENT || 0.1);
const MIN_META_SAMPLES = Number(process.env.SAMWELL_MIN_META_SAMPLES || 3);
const SATURATION_EPSILON = 1e-6;

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function clampUnit(value) {
  return Math.max(-1, Math.min(1, num(value)));
}

function clampAdjustment(value) {
  return Math.max(-MAX_META_ADJUSTMENT, Math.min(MAX_META_ADJUSTMENT, num(value)));
}

function mean(values) {
  const nums = values.map(num);
  if (!nums.length) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function variance(values) {
  const nums = values.map(num);
  if (nums.length < 2) return 0;
  const m = mean(nums);
  return mean(nums.map((v) => (v - m) ** 2));
}

// Pearson correlation with one series shifted by `lag`, used to measure slow-layer responsiveness.
function laggedCorrelation(a, b, lag = 1) {
  const x = a.slice(0, Math.max(0, a.length - lag));
  const y = b.slice(lag);
  const n = Math.min(x.length, y.length);
  if (n < 2) return 0;

  const mx = mean(x.slice(0, n));
  const my = mean(y.slice(0, n));
  let numerator = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i += 1) {
    const a1 = num(x[i]) - mx;
    const b1 = num(y[i]) - my;
    numerator += a1 * b1;
    dx += a1 * a1;
    dy += b1 * b1;
  }
  const denom = Math.sqrt(dx * dy);
  if (!denom) return 0;
  return clampUnit(numerator / denom);
}

function recordMetaSnapshot(feedId, fastStats = {}, slowStats = {}, cooperativeStats = {}, coTrainingStats = {}) {
  return persistSnapshot(feedId, {
    fast: {
      predictiveMae: num(fastStats.predictiveMae),
      predictiveDelta: num(fastStats.predictiveDelta),
      autotuneApplied: Boolean(fastStats.autotuneApplied),
      autotuneFactor: num(fastStats.autotuneFactor),
      performanceScore: num(fastStats.performanceScore)
    },
    slow: {
      driftCoherence: num(slowStats.driftCoherence),
      driftPerformance: num(slowStats.driftPerformance),
      weekendLift: num(slowStats.weekendLift),
      weeks: num(slowStats.weeks),
      persistentCount: num(slowStats.persistentCount)
    },
    cooperative: {
      agreement: num(cooperativeStats.agreement),
      divergence: num(cooperativeStats.divergence),
      consensus: num(cooperativeStats.consensus)
    },
    coTraining: {
      maxGradient: num(coTrainingStats.maxGradient),
      meanGradient: num(coTrainingStats.meanGradient),
      coefficientSaturation: num(coTrainingStats.coefficientSaturation),
      shadowSaturation: num(coTrainingStats.shadowSaturation)
    },
    crossFeedCoherence: num(coTrainingStats.crossFeedCoherence),
    note: coTrainingStats.note || null
  });
}

function analyzeLearningSubsystems(metaSnapshots) {
  const rows = Array.isArray(metaSnapshots) ? metaSnapshots : [];

  if (rows.length < MIN_META_SAMPLES) {
    return {
      applied: false,
      reason: `need ${MIN_META_SAMPLES} snapshots, have ${rows.length}`,
      samples: rows.length,
      fastVolatility: 0,
      slowInertia: 0,
      cooperativeStability: 0,
      coTrainingStability: 0
    };
  }

  const predictiveDeltas = rows.map((r) => num(r.fast?.predictiveDelta));
  const performances = rows.map((r) => num(r.fast?.performanceScore));
  const driftCoherence = rows.map((r) => num(r.slow?.driftCoherence));

  // Volatility: variance of per-request predictive movement, saturating at 0.25.
  const fastVolatility = clampUnit(variance(predictiveDeltas) / 0.25);

  // Inertia: how strongly last cycle's drift predicts this cycle's performance. Weak coupling
  // means the slow layer is lagging reality.
  const coupling = laggedCorrelation(driftCoherence, performances, 1);
  const slowInertia = clampUnit(1 - Math.abs(coupling));

  const agreement = rows.reduce((sum, r) => sum + num(r.cooperative?.agreement), 0);
  const divergence = rows.reduce((sum, r) => sum + num(r.cooperative?.divergence), 0);
  const cooperativeStability = agreement + divergence
    ? clampUnit((agreement - divergence) / (agreement + divergence))
    : 0;

  const coefSaturation = mean(rows.map((r) => num(r.coTraining?.coefficientSaturation)));
  const shadowSaturation = mean(rows.map((r) => num(r.coTraining?.shadowSaturation)));
  // Saturated gradients mean the loop has stopped learning, so stability trends negative.
  const coTrainingStability = clampUnit(1 - ((coefSaturation + shadowSaturation) / 2) * 2);

  return {
    applied: true,
    samples: rows.length,
    fastVolatility: Number(fastVolatility.toFixed(4)),
    slowInertia: Number(slowInertia.toFixed(4)),
    cooperativeStability: Number(cooperativeStability.toFixed(4)),
    coTrainingStability: Number(coTrainingStability.toFixed(4)),
    crossFeedCoherence: Number(mean(rows.map((r) => num(r.crossFeedCoherence))).toFixed(4)),
    detail: {
      predictiveVariance: Number(variance(predictiveDeltas).toFixed(6)),
      driftPerformanceCoupling: Number(coupling.toFixed(4)),
      agreement,
      divergence,
      coefficientSaturation: Number(coefSaturation.toFixed(4)),
      shadowSaturation: Number(shadowSaturation.toFixed(4))
    },
    generatedAt: new Date().toISOString()
  };
}

const adjustmentCache = new WeakMap();

function deriveMetaAdjustments(metaProfile, requestContext = null) {
  if (requestContext && adjustmentCache.has(requestContext)) {
    return adjustmentCache.get(requestContext);
  }

  if (!metaProfile?.applied) {
    const inert = {
      applied: false,
      reason: metaProfile?.reason || 'no meta memory',
      predictiveLearningRate: 1,
      autotuneCapMultiplier: 1,
      cooperativeCapMultiplier: 1,
      coTrainingGradientMultiplier: 1,
      temporalDriftMultiplier: 1,
      crossFeedBlendMultiplier: 1,
      cooperativeBlendMultiplier: 1
    };
    if (requestContext) adjustmentCache.set(requestContext, inert);
    return inert;
  }

  const { fastVolatility, slowInertia, cooperativeStability, coTrainingStability } = metaProfile;

  const result = {
    applied: true,
    samples: metaProfile.samples,
    // Volatile fast loop -> slow the learning rate and tighten autotune.
    predictiveLearningRate: 1 - clampAdjustment(fastVolatility * MAX_META_ADJUSTMENT),
    autotuneCapMultiplier: 1 - clampAdjustment(fastVolatility * MAX_META_ADJUSTMENT),
    // Stable cooperation earns a wider cap; persistent disagreement narrows it.
    cooperativeCapMultiplier: 1 + clampAdjustment(cooperativeStability * MAX_META_ADJUSTMENT),
    // Saturated co-training gets smaller gradients so it stops pushing against the ceiling.
    coTrainingGradientMultiplier: 1 + clampAdjustment(coTrainingStability * MAX_META_ADJUSTMENT),
    // A lagging slow layer is allowed to move faster.
    temporalDriftMultiplier: 1 + clampAdjustment(slowInertia * MAX_META_ADJUSTMENT),
    crossFeedBlendMultiplier: 1 + clampAdjustment(num(metaProfile.crossFeedCoherence) * MAX_META_ADJUSTMENT),
    cooperativeBlendMultiplier: 1 + clampAdjustment(cooperativeStability * MAX_META_ADJUSTMENT)
  };

  if (requestContext) adjustmentCache.set(requestContext, result);
  return result;
}

function mergeMetaIntelligence(unifiedWeights = {}, metaAdjustments = {}) {
  if (!metaAdjustments.applied) {
    return { ...unifiedWeights, meta: { applied: false, reason: metaAdjustments.reason || 'inert' } };
  }

  const blend = num(metaAdjustments.cooperativeBlendMultiplier) || 1;
  const crossBlend = num(metaAdjustments.crossFeedBlendMultiplier) || 1;

  const clusterWeights = {};
  for (const [key, value] of Object.entries(unifiedWeights.clusterWeights || {})) {
    clusterWeights[key] = Math.max(0, Math.round(num(value) * crossBlend));
  }

  return {
    ...unifiedWeights,
    clusterWeights,
    trendingWeight: Math.max(0, Math.round(num(unifiedWeights.trendingWeight) * blend)),
    influencerWeight: Math.max(0, Math.round(num(unifiedWeights.influencerWeight) * blend)),
    predictiveMultiplier: num(unifiedWeights.predictiveMultiplier || 1) * num(metaAdjustments.predictiveLearningRate || 1),
    meta: {
      applied: true,
      samples: metaAdjustments.samples,
      predictiveLearningRate: metaAdjustments.predictiveLearningRate,
      autotuneCapMultiplier: metaAdjustments.autotuneCapMultiplier,
      cooperativeCapMultiplier: metaAdjustments.cooperativeCapMultiplier,
      temporalDriftMultiplier: metaAdjustments.temporalDriftMultiplier,
      before: {
        clusterWeights: unifiedWeights.clusterWeights || {},
        trendingWeight: num(unifiedWeights.trendingWeight),
        influencerWeight: num(unifiedWeights.influencerWeight)
      }
    }
  };
}

// Fraction of coefficients sitting at the cap; 1 means the model can no longer move.
function coefficientSaturation(model, cap) {
  const coefficients = model?.coefficients || [];
  if (!coefficients.length || !Number.isFinite(cap) || !cap) return 0;
  const atCap = coefficients.filter((c) => Math.abs(Math.abs(num(c)) - cap) < SATURATION_EPSILON).length;
  return atCap / coefficients.length;
}

function shadowSaturation(shadow) {
  const values = Object.values(shadow?.clusterStrengths || {});
  if (!values.length) return 0;
  const atEdge = values.filter((v) => Math.abs(Math.abs(num(v)) - 1) < SATURATION_EPSILON).length;
  return atEdge / values.length;
}

module.exports = {
  MAX_META_ADJUSTMENT,
  MIN_META_SAMPLES,
  recordMetaSnapshot,
  analyzeLearningSubsystems,
  deriveMetaAdjustments,
  mergeMetaIntelligence,
  coefficientSaturation,
  shadowSaturation,
  getMetaMemory,
  clearMetaMemory,
  laggedCorrelation
};
