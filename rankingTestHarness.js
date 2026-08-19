'use strict';

// Standalone harness for the Attie ranking functions. Run: node rankingTestHarness.js

const {
  applyAttieClusters,
  applyAttieInfluencers,
  applyAttieTrending,
  integrateAttieSignalsIntoRanking
} = require('./samwell.js');

const attieConfig = require('./attieConfig.js');

const mockAttieSignals = {
  feeds: [],
  clusters: [
    { id: 'comedy', label: 'comedy', weight: null },
    { id: 'dev', label: 'dev', weight: null }
  ],
  trending: [
    { topic: 'atproto', link: null, score: null },
    { topic: 'bluesky', link: null, score: null }
  ],
  influencers: [
    { did: 'did:plc:influencer1', handle: 'bigvoice.bsky.social', score: null },
    { did: null, handle: 'trendsetter.bsky.social', score: null }
  ],
  fetchedAt: new Date().toISOString(),
  errors: []
};

const samplePosts = [
  {
    label: 'no signals matched',
    baseScore: 100,
    post: {
      uri: 'at://did:plc:someone/app.bsky.feed.post/1',
      author: { did: 'did:plc:someone', handle: 'someone.bsky.social' },
      record: { text: 'Just watering the tomato plants this morning.' }
    }
  },
  {
    label: 'cluster only (comedy)',
    baseScore: 100,
    post: {
      uri: 'at://did:plc:someone/app.bsky.feed.post/2',
      author: { did: 'did:plc:someone', handle: 'someone.bsky.social' },
      record: { text: 'Open mic comedy set went great last night.' }
    }
  },
  {
    label: 'influencer only',
    baseScore: 100,
    post: {
      uri: 'at://did:plc:influencer1/app.bsky.feed.post/3',
      author: { did: 'did:plc:influencer1', handle: 'bigvoice.bsky.social' },
      record: { text: 'Thoughts on the weather today.' }
    }
  },
  {
    label: 'influencer matched by handle only',
    baseScore: 100,
    post: {
      uri: 'at://did:plc:other/app.bsky.feed.post/4',
      author: { did: 'did:plc:other', handle: 'TrendSetter.bsky.social' },
      record: { text: 'Morning everyone.' }
    }
  },
  {
    label: 'trending only',
    baseScore: 100,
    post: {
      uri: 'at://did:plc:someone/app.bsky.feed.post/5',
      author: { did: 'did:plc:someone', handle: 'someone.bsky.social' },
      record: { text: 'Reading the atproto spec again.' }
    }
  },
  {
    label: 'all three matched',
    baseScore: 100,
    post: {
      uri: 'at://did:plc:influencer1/app.bsky.feed.post/6',
      author: { did: 'did:plc:influencer1', handle: 'bigvoice.bsky.social' },
      record: { text: 'A comedy dev talk about atproto.' }
    }
  },
  {
    label: 'substring guard (device/developer)',
    baseScore: 100,
    post: {
      uri: 'at://did:plc:someone/app.bsky.feed.post/7',
      author: { did: 'did:plc:someone', handle: 'someone.bsky.social' },
      record: { text: 'My device needs a developer mode toggle.' }
    }
  }
];

function pad(value, width) {
  return String(value).padEnd(width);
}

function padStart(value, width) {
  return String(value).padStart(width);
}

function run() {
  console.log('Attie ranking harness');
  console.log(`Config: ${JSON.stringify(attieConfig)}`);
  console.log('');
  console.log(
    `${pad('sample', 34)}${padStart('base', 6)}${padStart('clust', 7)}${padStart('infl', 6)}${padStart('trend', 7)}${padStart('total', 7)}`
  );
  console.log('-'.repeat(67));

  for (const sample of samplePosts) {
    const clusters = applyAttieClusters(sample.post, mockAttieSignals);
    const influencers = applyAttieInfluencers(sample.post, mockAttieSignals);
    const trending = applyAttieTrending(sample.post, mockAttieSignals);
    const total = integrateAttieSignalsIntoRanking(sample.post, sample.baseScore, mockAttieSignals);

    console.log(
      `${pad(sample.label, 34)}${padStart(sample.baseScore, 6)}${padStart(clusters, 7)}${padStart(influencers, 6)}${padStart(trending, 7)}${padStart(total, 7)}`
    );
  }

  console.log('');
  console.log('Edge cases');
  console.log(`  null signals        -> ${integrateAttieSignalsIntoRanking(samplePosts[1].post, 100, null)}`);
  console.log(`  empty signals       -> ${integrateAttieSignalsIntoRanking(samplePosts[1].post, 100, { clusters: [], influencers: [], trending: [] })}`);
  console.log(`  missing baseScore   -> ${integrateAttieSignalsIntoRanking(samplePosts[0].post, undefined, mockAttieSignals)}`);
  console.log(`  weight override x10 -> ${integrateAttieSignalsIntoRanking(samplePosts[2].post, 100, mockAttieSignals, { ...attieConfig, influencerWeight: 100 })}`);

  console.log('');
  console.log('Ranked by total score:');
  samplePosts
    .map((sample) => ({
      label: sample.label,
      total: integrateAttieSignalsIntoRanking(sample.post, sample.baseScore, mockAttieSignals)
    }))
    .sort((a, b) => b.total - a.total)
    .forEach((row, index) => console.log(`  ${index + 1}. ${pad(row.label, 34)} ${row.total}`));
}

run();
