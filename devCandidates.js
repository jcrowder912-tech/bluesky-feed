'use strict';

const { fetchThemedCandidates } = require('./themedCandidates.js');

const DEV_TERMS = ['atproto', 'typescript', 'open source'];
const DEV_ACCOUNTS = ['atproto.com', 'bsky.app'];

async function fetchDevCandidates(agent, options = {}) {
  return fetchThemedCandidates(agent, {
    ...options,
    label: 'dev',
    terms: options.terms || DEV_TERMS,
    accounts: options.accounts || DEV_ACCOUNTS
  });
}

module.exports = { fetchDevCandidates, DEV_TERMS };
