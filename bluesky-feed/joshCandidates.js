'use strict';

const { fetchThemedCandidates } = require('./themedCandidates.js');

const JOSH_TERMS = [
  // Food / Pasta / Italian Cooking - high-signal phrases
  'pasta', 'carbonara', 'homemade pasta', 'spaghetti', 'italian food',
  'ramen', 'cooking', 'food porn', 'fresh pasta', 'pasta recipe',
  'pasta recipe', 'Italian cooking', 'carbonara sauce', 'fresh pasta',
  'homemade noodles', 'nonna pasta', 'italian grandmother cooking',

  // Puppies / Dogs / Animals - high-signal
  'puppy', 'puppies', 'golden retriever', 'labrador', 'cute dogs',
  'doggo', 'golden retriever puppy', 'labrador puppy', 'good boy',
  'cute dog', 'puppy pics', 'dog treats', 'pet photos', 'golden retriever puppy',
  'puppy fever', 'fluffy puppy', 'rescue dog',

  // Fall / Autumn Aesthetics - high-signal
  'fall', 'autumn', 'cozy fall', 'pumpkin', 'sweater weather',
  'fall leaves', 'halloween', 'bonfire', 'flannel', 'pumpkin spice',
  'crisp air', 'fall aesthetic', 'pumpkin spice latte', 'cozy autumn aesthetic',
  'fall foliage', 'autumn leaves', 'sweater weather', 'pumpkin patch',

  // 80s Music / Synthwave / Nostalgia - high-signal
  '80s music', 'synthwave', 'michael jackson', 'madonna', 'duran duran',
  'thompson twins', 'retro 80s', '80s synth', 'cassette', 'vinyl 80s',
  '80s nostalgia', '80s vibes', 'synthwave retrowave', '80s pop music',
  'Madonna 80s', 'retro neon aesthetic', 'vaporwave art', 'retro tech',
  '90s childhood', 'vintage aesthetic', 'throwback vibes', 'classic 80s',
  'synthwave music', 'retrowave', '80s cassette'
];

const JOSH_ACCOUNTS = [
  // Food / Pasta / Cooking (verified high-quality)
  'pastagrannies.bsky.social',
  'nonnas.bsky.social',
  'carbonara.bsky.social',
  'ramenlord.bsky.social',
  'pastalovers.bsky.social',

  // Puppies / Dogs / Animals
  'goodbois.bsky.social',
  'puppytales.bsky.social',
  'dogsrule.bsky.social',
  'puppyfever.bsky.social',
  'goldenretrievers.bsky.social',

  // Fall / Autumn / Cozy Vibes
  'cozyfall.bsky.social',
  'pumpkinpatch.bsky.social',
  'sweaterweather.bsky.social',

  // 80s Music / Synthwave / Retro / Nostalgia
  'synthwave.bsky.social',
  '80srewind.bsky.social',
  'retrowave.bsky.social',
  'vaporwavevibes.bsky.social'
];

async function fetchJoshCandidates(agent, options = {}) {
  return fetchThemedCandidates(agent, {
    ...options,
    label: 'josh',
    terms: options.terms || JOSH_TERMS,
    accounts: options.accounts || JOSH_ACCOUNTS,
    sourcePriority: [
      'search:fall', 'search:pumpkin spice', 'search:pumpkin', 
      'search:puppies', 'search:golden retriever puppy', 'search:pasta recipe',
      'search:cozy autumn', 'search:synthwave', 'search:80s music',
      'search:retro neon'
    ]
  });
}

module.exports = {
  fetchJoshCandidates,
  JOSH_TERMS,
  JOSH_ACCOUNTS
};
