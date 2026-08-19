'use strict';

// Minimal HTTP service for the Samwell hybrid feed. No external framework; node:http only.

const http = require('node:http');
const { fetchTimelineWithFallback, buildHybridFeed } = require('./hybridFeedBuilder.js');
const { fetchSharedCandidates } = require('./sharedCandidateSource.js');
const { getFeedById, listFeedIds, resolveFeedId, samwellFeeds } = require('./samwellFeeds.js');
const { dynamicAttieWeights, summarizeAttieInfluence } = require('./attieCoGenerator.js');
const { recordFeedMetrics, getHistoricalMetrics, computePerformanceScore, recordCrossFeedSnapshot, recordCooperativeSnapshot, recordCoTrainingSnapshot } = require('./samwellMetrics.js');
const {
  deriveSharedLatentFactors,
  computeCrossAgentGradients,
  updateSamwellModel,
  updateAttieShadowModel,
  mergeShadowAttie,
  readShadow
} = require('./samwellAttieCoTraining.js');
const {
  recordTemporalSnapshot,
  aggregateTemporalMemory,
  deriveTemporalAdjustments,
  mergeTemporalIntelligence,
  applyTemporalSourceAdjustments
} = require('./samwellTemporalMemory.js');
const {
  recordMetaSnapshot,
  analyzeLearningSubsystems,
  deriveMetaAdjustments,
  mergeMetaIntelligence,
  coefficientSaturation,
  shadowSaturation,
  getMetaMemory
} = require('./samwellMetaLearning.js');
const {
  extractSamwellInsights,
  extractAttieInsights,
  mergeAgentInsights,
  applyCooperativeAdjustments,
  applyAttieCooperativeCandidates
} = require('./samwellAttieExchange.js');
const {
  aggregateCrossFeedMetrics,
  deriveCrossFeedAdjustments,
  mergeFeedIntelligence,
  applyCrossFeedSourceMultipliers
} = require('./samwellCrossLearning.js');
const { autotuneWeights, autotuneCandidateSources, predictiveSourcePrioritization } = require('./samwellAutotune.js');
const {
  extractTrainingFeatures,
  trainPredictiveModel,
  loadPredictiveModel,
  featurizeRanked,
  predictEngagement
} = require('./samwellPredictor.js');
const { feedGeneratorConfig, getServiceDid, getFeedUri } = require('./samwellFeedGenerator.js');

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 30;
const ACTOR_PATTERN = /^(did:[a-z0-9:._%-]+|[a-z0-9.-]+\.[a-z]{2,})$/i;

function parseLimit(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_LIMIT;
  return Math.min(Math.floor(value), MAX_LIMIT);
}

function parseActor(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  return ACTOR_PATTERN.test(value) ? value : null;
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store'
  });
  res.end(payload);
}

function describeReason(entry) {
  if (entry.reason?.$type === 'app.bsky.feed.defs#reasonRepost') return 'repost';
  return entry.attieDelta > 0 ? 'attie-boost' : 'timeline';
}

// Engagement presence on the served posts stands in for real telemetry until click tracking exists.
// Counts are per-impression (a post either engaged or it did not) so rates stay within 0..1.
function syntheticMetrics(ranked) {
  const totals = { impressions: ranked.length, clicks: 0, likes: 0, reposts: 0, replies: 0, dwellMs: 0 };
  for (const entry of ranked) {
    const post = entry.post || {};
    const likes = Number(post.likeCount) || 0;
    const reposts = Number(post.repostCount) || 0;
    const replies = Number(post.replyCount) || 0;

    if (likes > 0) totals.likes += 1;
    if (reposts > 0) totals.reposts += 1;
    if (replies > 0) totals.replies += 1;
    if (likes + reposts + replies > 0) totals.clicks += 1;

    // Dwell proxy: more engagement implies more attention, capped per impression.
    totals.dwellMs += Math.min(30000, (likes + reposts + replies) * 50);
  }
  return totals;
}

// Average predicted engagement per source, derived from recorded entries.
function sourcePredictionsFrom(history) {
  const sums = {};
  for (const entry of history?.entries || []) {
    if (!Number.isFinite(entry.predictedEngagement)) continue;
    for (const source of entry.sourcesUsed || []) {
      const bucket = sums[source] || { total: 0, count: 0 };
      bucket.total += entry.predictedEngagement;
      bucket.count += 1;
      sums[source] = bucket;
    }
  }
  const out = {};
  for (const [name, bucket] of Object.entries(sums)) {
    out[name] = bucket.count ? bucket.total / bucket.count : 0;
  }
  return out;
}

// Cross-feed profile is shared by all feeds; refresh it when any feed's sample count moves.
let cachedCrossProfile = null;
let cachedCrossSignature = null;

function loadCrossFeedProfile() {
  const histories = {};
  for (const feed of samwellFeeds) {
    histories[feed.id] = getHistoricalMetrics(feed.id);
  }

  const signature = samwellFeeds.map((f) => `${f.id}:${histories[f.id].sampleCount}`).join('|');
  if (signature === cachedCrossSignature && cachedCrossProfile) {
    return { profile: cachedCrossProfile, histories, refreshed: false };
  }

  cachedCrossSignature = signature;
  cachedCrossProfile = aggregateCrossFeedMetrics(histories);

  if (cachedCrossProfile.applied) {
    recordCrossFeedSnapshot(cachedCrossProfile, { note: 'server refresh' });
  }

  return { profile: cachedCrossProfile, histories, refreshed: true };
}

// Retrain only when the sample count changes, so repeated requests stay cheap.
let lastTrainedSampleCount = -1;
let lastCoefficients = null;

function maybeTrain(history, feedId) {
  const model = loadPredictiveModel();
  if (history.sampleCount === lastTrainedSampleCount) return model;

  lastTrainedSampleCount = history.sampleCount;
  const { X, y } = extractTrainingFeatures(history.entries || []);
  const trained = trainPredictiveModel(X, y);

  if (!trained.trained) {
    console.log(`[${feedId}] predictor: not trained (${trained.reason})`);
    return model;
  }

  const deltas = lastCoefficients
    ? trained.coefficients.map((c, i) => Math.abs(c - (lastCoefficients[i] || 0)))
    : null;
  const maxDelta = deltas ? Math.max(...deltas) : null;
  lastCoefficients = trained.coefficients.slice();

  console.log(
    `[${feedId}] predictor: trained rows=${trained.rows} ` +
    `maxCoefDelta=${maxDelta === null ? 'n/a' : maxDelta.toFixed(4)} ` +
    `intercept=${Number(trained.intercept).toFixed(4)}`
  );
  return trained;
}

async function buildRankedFeed(agent, getAttieSignals, query, options = {}) {
  const limit = parseLimit(query.get('limit'));
  const actor = parseActor(query.get('actor'));

  const requested = query.get('feed');
  const feed = options.feed || getFeedById(requested);
  if (!feed) {
    const err = new Error(`Unknown feed "${resolveFeedId(requested)}". Available: ${listFeedIds().join(', ')}`);
    err.code = 'UNKNOWN_FEED';
    throw err;
  }

  // Load signals once per request so candidate expansion and scoring share the same snapshot.
  const rawAttieSignals = getAttieSignals();
  const requestContext = {};
  // Shadow-adjusted signals from the previous co-training cycle feed this request.
  const attieSignals = mergeShadowAttie(rawAttieSignals, readShadow(), requestContext);
  const { profile: crossProfile, histories, refreshed } = loadCrossFeedProfile();
  const history = histories[feed.id] || getHistoricalMetrics(feed.id);
  const model = maybeTrain(history, feed.id);

  const dynamic = dynamicAttieWeights(attieSignals, feed, feed.scorer?.staticConfig);

  // Meta layer is derived first so it can tune every downstream loop's rate and caps.
  const metaProfile = analyzeLearningSubsystems(getMetaMemory(feed.id));
  const metaAdjustments = deriveMetaAdjustments(metaProfile, requestContext);

  const weights = autotuneWeights(feed, attieSignals, history, feed.scorer?.staticConfig, {
    capMultiplier: metaAdjustments.autotuneCapMultiplier
  });
  const crossAdjustments = deriveCrossFeedAdjustments(crossProfile, feed);
  const unified = mergeFeedIntelligence(dynamic, weights, model, crossAdjustments, requestContext);

  const historicalSources = autotuneCandidateSources(feed, history);
  const predictiveSources = predictiveSourcePrioritization(
    sourcePredictionsFrom(history),
    historicalSources
  );
  const crossSources = crossAdjustments.applied
    ? applyCrossFeedSourceMultipliers(predictiveSources.priorities, crossAdjustments)
    : predictiveSources;

  // Cooperative layer: exchange insights with Attie, then adjust weights and source priority.
  const samwellInsights = extractSamwellInsights(feed.id, unified, model, crossProfile);
  const attieInsights = extractAttieInsights(attieSignals);
  const cooperative = mergeAgentInsights(samwellInsights, attieInsights, requestContext, {
    blendMultiplier: metaAdjustments.cooperativeBlendMultiplier
  });
  const cooperativeWeights = applyCooperativeAdjustments(unified, cooperative);
  const sourceTuning = cooperative.applied
    ? applyAttieCooperativeCandidates(crossSources.priorities || [], cooperative)
    : crossSources;

  // Co-training: derive shared latent factors, then nudge both models by capped gradients.
  const latent = deriveSharedLatentFactors(samwellInsights, attieInsights);
  const gradients = computeCrossAgentGradients(latent, requestContext, {
    gradientMultiplier: metaAdjustments.coTrainingGradientMultiplier
  });
  const samwellUpdate = updateSamwellModel(model, gradients, {
    learningRate: metaAdjustments.predictiveLearningRate
  });
  const shadowUpdate = updateAttieShadowModel(rawAttieSignals, gradients);

  // Long-term memory informs this request; the snapshot for this cycle is appended after ranking.
  const temporalProfile = aggregateTemporalMemory(feed.id);
  const temporalAdjustments = deriveTemporalAdjustments(temporalProfile, feed, requestContext, {
    driftMultiplier: metaAdjustments.temporalDriftMultiplier
  });
  const temporalWeights = mergeTemporalIntelligence(cooperativeWeights, temporalAdjustments);
  const metaWeights = mergeMetaIntelligence(temporalWeights, metaAdjustments);
  const finalSourceTuning = temporalAdjustments.applied
    ? applyTemporalSourceAdjustments(sourceTuning.priorities || [], temporalAdjustments)
    : sourceTuning;

  // ?actor= narrows to one author feed; otherwise use this feed's candidate source.
  const fetched = actor
    ? await fetchTimelineWithFallback(agent, { limit, actor })
    : await feed.candidateSource(agent, {
      limit,
      attieSignals,
      feedDefinition: feed,
      sourcePriority: finalSourceTuning.order || null
    });

  let scorer = weights.autotune?.applied && feed.scorer?.withOverrides
    ? feed.scorer.withOverrides(weights)
    : feed.scorer;

  const authorCounts = new Map();
  for (const item of fetched.posts) {
    const did = (item?.post || item)?.author?.did;
    if (did) authorCounts.set(did, (authorCounts.get(did) || 0) + 1);
  }

  if (model?.trained && scorer?.withPredictions) {
    scorer = scorer.withPredictions({
      enabled: true,
      scorer,
      model,
      attieSignals,
      authorCounts,
      totalPosts: fetched.posts.length || 1,
      sourceId: fetched.source
    });
  }

  if (crossAdjustments.applied && scorer?.withUnifiedWeights) {
    scorer = scorer.withUnifiedWeights(unified, { scorer });
  }

  if (cooperative.applied && scorer?.withUnifiedWeights) {
    scorer = scorer.withUnifiedWeights(cooperativeWeights, { scorer });
  }

  if (temporalAdjustments.applied && scorer?.withUnifiedWeights) {
    scorer = scorer.withUnifiedWeights(temporalWeights, { scorer });
  }

  if (metaAdjustments.applied && scorer?.withUnifiedWeights) {
    scorer = scorer.withUnifiedWeights(metaWeights, { scorer });
  }

  const ranked = buildHybridFeed(fetched.posts, attieSignals, { scoreFn: scorer });
  const influence = summarizeAttieInfluence(ranked, attieSignals);

  const postFeatures = featurizeRanked(ranked, { attieSignals, sourceId: fetched.source });
  const predictions = postFeatures.map((row) => predictEngagement(row, model));
  const predictedEngagement = predictions.length
    ? predictions.reduce((a, b) => a + b, 0) / predictions.length
    : null;

  const metrics = syntheticMetrics(ranked);
  const performanceScore = computePerformanceScore(metrics);

  recordFeedMetrics(feed.id, metrics, {
    profile: feed.scorer?.attieMeta ? JSON.stringify(feed.scorer.attieMeta) : 'default',
    sourcesUsed: (fetched.sourcesUsed || []).concat(fetched.attieSourcesUsed || []),
    influence,
    sharedTrending: influence.matchedTrending || [],
    sharedInfluencers: influence.matchedInfluencers || [],
    postFeatures,
    predictedEngagement
  });

  console.log(
    `[${feed.id}] candidates=${fetched.posts.length} attieAdded=${fetched.attieAdded || 0} ` +
    `clusters=${influence.clusterMatches} trending=${influence.trendingHits} influencers=${influence.influencerHits} ` +
    `weights(trend=${weights.trendingWeight}, infl=${weights.influencerWeight}, focus=[${weights.meta.focusedClusters.join(',')}])`
  );
  console.log(
    `[${feed.id}] autotune=${weights.autotune.applied ? 'on' : `off (${weights.autotune.reason})`} ` +
    `perf=${performanceScore} history=${history.sampleCount} samples, historicalPerf=${history.performanceScore} ` +
    `predicted=${predictedEngagement === null ? 'n/a' : predictedEngagement.toFixed(4)} ` +
    `sourceOrder=[${(sourceTuning.order || []).slice(0, 3).join(',')}]`
  );
  console.log(
    `[${feed.id}] crossfeed=${crossAdjustments.applied ? 'on' : `off (${crossAdjustments.reason})`} ` +
    `globalAvg=${crossProfile.globalAverage} delta=${crossProfile.perFeed?.[feed.id]?.deltaVsGlobal ?? 'n/a'} ` +
    `convergence=${crossAdjustments.convergence ?? 0} corr=${crossAdjustments.avgCorrelation ?? 0} ` +
    `sharedClusters=${crossProfile.sharedClusters?.length || 0} sharedTrending=${crossProfile.sharedTrending?.length || 0} ` +
    `predictiveMult=${(crossAdjustments.predictiveMultiplier ?? 1).toFixed(3)}` +
    `${refreshed ? ' [profile refreshed]' : ''}`
  );

  console.log(
    `[${feed.id}] cooperative=${cooperative.applied ? 'on' : `off (${cooperative.reason})`} ` +
    `agreement=${cooperative.agreementZones?.length || 0} divergence=${cooperative.divergenceZones?.length || 0} ` +
    `consensus=${cooperative.consensus ?? 0} predictiveMult=${(cooperative.predictiveMultiplier ?? 1).toFixed(3)} ` +
    `attieDensity=${(cooperative.influencerDensity ?? 0).toFixed(3)}`
  );

  if (cooperative.applied) {
    recordCooperativeSnapshot(feed.id, cooperative, {
      deltas: cooperativeWeights.cooperative?.before || null,
      note: 'server request'
    });
  }

  console.log(
    `[${feed.id}] cotraining=${gradients.applied ? 'on' : `off (${gradients.reason})`} ` +
    `coherence=${latent.coherence ?? 0} ` +
    `samwellDelta=${samwellUpdate.updated ? Object.entries(samwellUpdate.deltas).map(([k, v]) => `${k}${v >= 0 ? '+' : ''}${v.toFixed(4)}`).join(' ') || 'none' : `skipped (${samwellUpdate.reason})`} ` +
    `attieDelta=${shadowUpdate.updated ? `v${shadowUpdate.shadow.version} density${shadowUpdate.deltas.influencerDensity >= 0 ? '+' : ''}${shadowUpdate.deltas.influencerDensity}` : `skipped (${shadowUpdate.reason})`}`
  );

  if (gradients.applied) {
    recordCoTrainingSnapshot(feed.id, {
      latentFactors: latent.factors,
      coherence: latent.coherence,
      gradients: gradients.gradients,
      predictiveDeltas: samwellUpdate.deltas || {},
      shadowDeltas: shadowUpdate.deltas || {},
      shadowVersion: shadowUpdate.shadow?.version || 0,
      note: 'server request'
    });
  }

  recordTemporalSnapshot(feed.id, temporalWeights, shadowUpdate.shadow, latent.factors, {
    coherence: latent.coherence,
    coefficientSummary: model?.trained
      ? Object.fromEntries((model.featureNames || []).map((n, i) => [n, Number(Number(model.coefficients[i]).toFixed(4))]))
      : {},
    performanceScore,
    sourcesUsed: (fetched.sourcesUsed || []).concat(fetched.attieSourcesUsed || [])
  });

  console.log(
    `[${feed.id}] temporal=${temporalAdjustments.applied ? 'on' : `off (${temporalAdjustments.reason})`} ` +
    `weeks=${temporalProfile.weeks || 0} snapshots=${temporalProfile.snapshots || 0} ` +
    `drift(clusters=${JSON.stringify(temporalProfile.drift?.clusters || {})}, coherence=${temporalProfile.drift?.coherence ?? 0}) ` +
    `persistent=[${(temporalAdjustments.persistentFactors || []).map((f) => f.name).join(',')}] ` +
    `weekendLift=${temporalAdjustments.seasonalLift ?? 0}`
  );

  recordMetaSnapshot(
    feed.id,
    {
      predictiveMae: null,
      predictiveDelta: Object.values(samwellUpdate.deltas || {}).reduce((a, b) => a + Math.abs(Number(b) || 0), 0),
      autotuneApplied: weights.autotune?.applied,
      autotuneFactor: weights.autotune?.globalFactor,
      performanceScore
    },
    {
      driftCoherence: temporalProfile.drift?.coherence,
      driftPerformance: temporalProfile.drift?.performance,
      weekendLift: temporalProfile.seasonal?.weekendLift,
      weeks: temporalProfile.weeks,
      persistentCount: (temporalProfile.persistentFactors || []).length
    },
    {
      agreement: (cooperative.agreementZones || []).length,
      divergence: (cooperative.divergenceZones || []).length,
      consensus: cooperative.consensus
    },
    {
      maxGradient: Math.max(0, ...Object.values(gradients.gradients || {}).map((v) => Math.abs(Number(v) || 0))),
      meanGradient: Object.values(gradients.gradients || {}).reduce((a, b) => a + Math.abs(Number(b) || 0), 0) /
        Math.max(1, Object.keys(gradients.gradients || {}).length),
      coefficientSaturation: coefficientSaturation(samwellUpdate.model || model, 2),
      shadowSaturation: shadowSaturation(shadowUpdate.shadow),
      crossFeedCoherence: crossProfile.globalAverage / 100,
      note: 'server request'
    }
  );

  console.log(
    `[${feed.id}] meta=${metaAdjustments.applied ? 'on' : `off (${metaAdjustments.reason})`} ` +
    `volatility=${metaProfile.fastVolatility ?? 0} inertia=${metaProfile.slowInertia ?? 0} ` +
    `coopStability=${metaProfile.cooperativeStability ?? 0} cotrainStability=${metaProfile.coTrainingStability ?? 0} ` +
    `lr=x${(metaAdjustments.predictiveLearningRate ?? 1).toFixed(3)} ` +
    `autotuneCap=x${(metaAdjustments.autotuneCapMultiplier ?? 1).toFixed(3)} ` +
    `drift=x${(metaAdjustments.temporalDriftMultiplier ?? 1).toFixed(3)} ` +
    `blend=x${(metaAdjustments.cooperativeBlendMultiplier ?? 1).toFixed(3)}`
  );

  return {
    fetched, ranked, limit, feed, weights, influence, history,
    sourceTuning: finalSourceTuning, metrics, performanceScore, model, predictedEngagement,
    crossProfile, crossAdjustments, unified,
    samwellInsights, attieInsights, cooperative, cooperativeWeights,
    latent, gradients, samwellUpdate, shadowUpdate,
    temporalProfile, temporalAdjustments, temporalWeights,
    metaProfile, metaAdjustments, metaWeights
  };
}

function createFeedServer(options = {}) {
  const handler = createFeedHandler(options);
  return http.createServer(handler);
}

function createFeedHandler(options = {}) {
  const { agent, getAttieSignals = () => null, config = feedGeneratorConfig, onlyFeed = null } = options;
  if (!agent) throw new Error('createFeedHandler requires an authenticated agent.');

  const serviceDid = getServiceDid(config);
  const pinnedFeed = onlyFeed ? getFeedById(onlyFeed) : null;
  if (onlyFeed && !pinnedFeed) {
    throw new Error(`Unknown feed "${onlyFeed}". Available: ${listFeedIds().join(', ')}`);
  }

  return async (req, res) => {
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || config.hostname}`);
    } catch {
      sendJson(res, 400, { error: 'BadRequest', message: 'Malformed URL.' });
      return;
    }

    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'MethodNotAllowed' });
      return;
    }

    try {
      if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/api/index.html') {
        const fs = require('node:fs');
        const path = require('node:path');
        const htmlPath = path.join(__dirname, 'api', 'index.html');
        if (fs.existsSync(htmlPath)) {
          const html = fs.readFileSync(htmlPath, 'utf8');
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(html);
          return;
        }
        // fallback
        sendJson(res, 200, { message: 'Samwell Bluesky Feed Server', feeds: listFeedIds() });
        return;
      }

      if (url.pathname === '/health') {
        sendJson(res, 200, {
          status: 'ok',
          serviceDid,
          feeds: (pinnedFeed ? [pinnedFeed] : samwellFeeds).map((feed) => ({
            id: feed.id,
            displayName: feed.displayName,
            uri: getFeedUri(agent.session.did, { ...config, rkey: feed.id })
          }))
        });
        return;
      }

      if (url.pathname === '/.well-known/did.json') {
        sendJson(res, 200, {
          '@context': ['https://www.w3.org/ns/did/v1'],
          id: serviceDid,
          service: [
            {
              id: '#bsky_fg',
              type: 'BskyFeedGenerator',
              serviceEndpoint: `https://${config.hostname}`
            },
            // Informational aliases; Bluesky resolves every feed through #bsky_fg.
            ...samwellFeeds.map((feed) => ({
              id: `#${feed.id}`,
              type: 'BskyFeedGenerator',
              serviceEndpoint: `https://${config.hostname}`
            }))
          ]
        });
        return;
      }

      if (url.pathname === '/feeds') {
        sendJson(res, 200, {
          feeds: samwellFeeds.map((feed) => ({
            id: feed.id,
            displayName: feed.displayName,
            description: feed.description
          }))
        });
        return;
      }

      if (url.pathname === '/samwell-feed') {
        const { fetched, ranked, feed, weights, influence, history, sourceTuning, performanceScore, model, predictedEngagement, crossProfile, crossAdjustments, unified, cooperative, cooperativeWeights, latent, gradients, samwellUpdate, shadowUpdate, temporalProfile, temporalAdjustments, temporalWeights, metaProfile, metaAdjustments, metaWeights } = await buildRankedFeed(agent, getAttieSignals, url.searchParams, { feed: pinnedFeed });
        sendJson(res, 200, {
          feed: feed.id,
          displayName: feed.displayName,
          source: fetched.source,
          usedFallback: fetched.usedFallback,
          degraded: Boolean(fetched.degraded),
          attie: {
            sourcesUsed: fetched.attieSourcesUsed || [],
            added: fetched.attieAdded || 0,
            influence,
            weights: {
              clusterWeights: weights.clusterWeights,
              trendingWeight: weights.trendingWeight,
              influencerWeight: weights.influencerWeight,
              meta: weights.meta
            }
          },
          autotune: {
            ...weights.autotune,
            currentPerformanceScore: performanceScore,
            historySamples: history.sampleCount,
            historicalPerformanceScore: history.performanceScore,
            sourcePriority: sourceTuning.order || []
          },
          predictor: {
            trained: Boolean(model?.trained),
            rows: model?.rows || 0,
            averagePredictedEngagement: predictedEngagement,
            historicalPredicted: history.averagePredictedEngagement,
            actualEngagement: history.actualEngagement
          },
          crossFeed: {
            applied: crossAdjustments.applied,
            reason: crossAdjustments.reason || null,
            globalAverage: crossProfile.globalAverage,
            deltaVsGlobal: crossProfile.perFeed?.[feed.id]?.deltaVsGlobal ?? null,
            convergence: crossAdjustments.convergence ?? 0,
            avgCorrelation: crossAdjustments.avgCorrelation ?? 0,
            sharedClusters: (crossProfile.sharedClusters || []).map((c) => c.value),
            unifiedWeights: {
              clusterWeights: unified.clusterWeights,
              trendingWeight: unified.trendingWeight,
              influencerWeight: unified.influencerWeight,
              predictiveMultiplier: unified.predictiveMultiplier
            }
          },
          cooperative: {
            applied: cooperative.applied,
            reason: cooperative.reason || null,
            consensus: cooperative.consensus ?? 0,
            agreementZones: (cooperative.agreementZones || []).map((z) => `${z.domain}:${z.key}`),
            divergenceZones: (cooperative.divergenceZones || []).map((z) => `${z.domain}:${z.key}(${z.onlyIn})`),
            predictiveMultiplier: cooperative.predictiveMultiplier ?? 1,
            weights: cooperative.applied ? {
              clusterWeights: cooperativeWeights.clusterWeights,
              trendingWeight: cooperativeWeights.trendingWeight,
              influencerWeight: cooperativeWeights.influencerWeight
            } : null
          },
          coTraining: {
            applied: gradients.applied,
            reason: gradients.reason || null,
            coherence: latent.coherence ?? 0,
            latentFactors: latent.factors || {},
            gradients: gradients.gradients || {},
            samwellDeltas: samwellUpdate.deltas || {},
            shadowVersion: shadowUpdate.shadow?.version || 0,
            shadowDeltas: shadowUpdate.deltas || {}
          },
          temporal: {
            applied: temporalAdjustments.applied,
            reason: temporalAdjustments.reason || null,
            weeks: temporalProfile.weeks || 0,
            snapshots: temporalProfile.snapshots || 0,
            movingAverages: temporalProfile.movingAverages || {},
            seasonal: temporalProfile.seasonal || {},
            persistentFactors: (temporalAdjustments.persistentFactors || []).map((f) => f.name),
            drift: temporalProfile.drift || {},
            weights: temporalAdjustments.applied ? {
              clusterWeights: temporalWeights.clusterWeights,
              trendingWeight: temporalWeights.trendingWeight,
              influencerWeight: temporalWeights.influencerWeight
            } : null
          },
          metaLearning: {
            applied: metaAdjustments.applied,
            reason: metaAdjustments.reason || null,
            samples: metaProfile.samples || 0,
            fastVolatility: metaProfile.fastVolatility ?? 0,
            slowInertia: metaProfile.slowInertia ?? 0,
            cooperativeStability: metaProfile.cooperativeStability ?? 0,
            coTrainingStability: metaProfile.coTrainingStability ?? 0,
            adjustments: {
              predictiveLearningRate: metaAdjustments.predictiveLearningRate,
              autotuneCapMultiplier: metaAdjustments.autotuneCapMultiplier,
              cooperativeCapMultiplier: metaAdjustments.cooperativeCapMultiplier,
              temporalDriftMultiplier: metaAdjustments.temporalDriftMultiplier,
              crossFeedBlendMultiplier: metaAdjustments.crossFeedBlendMultiplier
            },
            weights: metaAdjustments.applied ? {
              clusterWeights: metaWeights.clusterWeights,
              trendingWeight: metaWeights.trendingWeight,
              influencerWeight: metaWeights.influencerWeight
            } : null
          },
          posts: ranked.map((entry) => ({
            post: entry.post?.uri || null,
            score: entry.score,
            reason: describeReason(entry)
          }))
        });
        return;
      }

      // Lexicon-compliant endpoint Bluesky itself calls; skeleton entries carry only post URIs.
      if (url.pathname === '/xrpc/app.bsky.feed.getFeedSkeleton') {
        const { ranked } = await buildRankedFeed(agent, getAttieSignals, url.searchParams, { feed: pinnedFeed });
        sendJson(res, 200, {
          feed: ranked
            .map((entry) => entry.post?.uri)
            .filter(Boolean)
            .map((uri) => ({ post: uri }))
        });
        return;
      }

      sendJson(res, 404, { error: 'NotFound', message: `No handler for ${url.pathname}` });
    } catch (err) {
      if (err?.code === 'UNKNOWN_FEED') {
        sendJson(res, 404, { error: 'UnknownFeed', message: err.message });
        return;
      }
      console.error('Feed server error:', err?.message || String(err));
      sendJson(res, 502, { error: 'UpstreamFailure', message: err?.message || 'Feed generation failed.' });
    }
  };
}

function startFeedServer(options = {}) {
  const config = { ...feedGeneratorConfig, ...options.config };
  const port = Number(options.port || config.port);
  const server = createFeedServer({ ...options, config });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      console.log(`Samwell feed server listening on http://localhost:${port}`);
      if (options.onlyFeed) console.log(`  Pinned to feed: ${options.onlyFeed}`);
      console.log(`  GET http://localhost:${port}/feeds`);
      console.log(`  GET http://localhost:${port}/samwell-feed?feed=samwell-comedy&limit=30`);
      console.log(`  GET http://localhost:${port}/xrpc/app.bsky.feed.getFeedSkeleton?feed=samwell-comedy`);
      console.log(`  GET http://localhost:${port}/.well-known/did.json`);
      resolve(server);
    });
  });
}

module.exports = {
  createFeedServer,
  createFeedHandler,
  startFeedServer
};
