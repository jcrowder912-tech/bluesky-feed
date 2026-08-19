'use strict';

// Explicit fallback keyword boosting for Josh's Feed when Attie clusters are silent.
// Uses the same high-signal vocabulary as joshCandidates.js.

const JOSH_FALLBACK_TERMS = {
  food: [
    'pasta', 'carbonara', 'homemade pasta', 'spaghetti', 'italian food',
    'ramen', 'fresh pasta', 'pasta recipe', 'carbonara sauce', 'homemade noodles',
    'nonna pasta', 'italian cooking', 'italian grandmother'
  ],
  animals: [
    'puppy', 'puppies', 'golden retriever', 'labrador', 'cute dog', 'doggo',
    'golden retriever puppy', 'labrador puppy', 'good boy', 'puppy pics',
    'dog treats', 'pet photos', 'puppy fever', 'fluffy puppy', 'rescue dog'
  ],
  fall: [
    'fall', 'autumn', 'cozy fall', 'pumpkin', 'sweater weather', 'fall leaves',
    'pumpkin spice', 'fall aesthetic', 'pumpkin spice latte', 'cozy autumn aesthetic',
    'fall foliage', 'autumn leaves', 'pumpkin patch', 'crisp air', 'flannel'
  ],
  music: [
    'synthwave', '80s music', 'retro 80s', '80s synth', 'synthwave retrowave',
    '80s pop music', 'retro neon aesthetic', 'vaporwave art', 'synthwave music',
    'retrowave', '80s cassette'
  ],
  nostalgia: [
    '80s nostalgia', '80s vibes', 'retro tech', '90s childhood', 'vintage aesthetic',
    'throwback vibes', 'classic 80s', 'madonna 80s', 'michael jackson 80s'
  ]
};

const FALLBACK_WEIGHTS = {
  food: 39,
  animals: 34,
  fall: 29,
  music: 29,
  nostalgia: 22
};

function getPostText(post) {
  return String(post?.record?.text || post?.text || '').toLowerCase();
}

function matchesAny(text, terms) {
  return terms.some(term => {
    const needle = String(term || '').trim().toLowerCase();
    if (!needle) return false;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|\\W)${escaped}(\\W|$)`, 'i').test(text);
  });
}

function applyJoshFallbackBoost(post) {
  if (!post) return 0;

  const text = getPostText(post);
  if (!text) return 0;

  let boost = 0;

  for (const [cluster, terms] of Object.entries(JOSH_FALLBACK_TERMS)) {
    if (matchesAny(text, terms)) {
      boost += FALLBACK_WEIGHTS[cluster] || 0;
    }
  }

  return boost;
}

module.exports = {
  applyJoshFallbackBoost,
  JOSH_FALLBACK_TERMS,
  FALLBACK_WEIGHTS
};
