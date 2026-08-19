#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { postToPage } = require('./linkedin-post');
const samwell = require('./samwell');

const TEMP_TEXT_FILE = path.join(__dirname, 'temp-post.txt');

async function postToBoth(text) {
  if (!text || text.trim() === '') {
    console.error('Error: No text provided');
    process.exit(1);
  }

  const cleanText = text.trim();
  console.log('\nPosting to both Bluesky and LinkedIn...\n');

  try {
    console.log('→ Bluesky...');
    await samwell.postWithAudit(cleanText);

    console.log('→ LinkedIn...');
    await postToPage(cleanText);

    console.log('\n✅ Successfully posted to both Bluesky and LinkedIn!');
  } catch (err) {
    console.error('\n❌ Error posting to one or both platforms:', err.message);
  }
}

const [,, ...args] = process.argv;
const text = args.join(' ');

if (text) {
  postToBoth(text);
} else {
  console.log('Usage:');
  console.log('  node post-both.js "Your post text here"');
  process.exit(1);
}
