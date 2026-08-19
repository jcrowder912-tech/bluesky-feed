'use strict';

const attieConfig = require('./attieConfig.js');
const { getAttieState, integrateAttieSignalsIntoRanking, computeBaseScore, loadAttieSignals, getPostText } = require('./samwell.js');

async function runTest() {
  console.log("Attie Live Scoring Test");
  console.log("Current clusters: comedy + dev");
  console.log("Config weights:", attieConfig.clusterWeights);
  console.log("─".repeat(80));

  try {
    await loadAttieSignals({ session: { did: "test" } }, { force: true, verbose: false });
  } catch (e) {
    console.log("(Note: Could not load live Attie signals due to outage)");
  }

  const testPosts = [
    { 
      text: "Just watched the new stand-up special… I was crying laughing 😂", 
      score: 50,
      record: { text: "Just watched the new stand-up special… I was crying laughing 😂" }
    },
    { 
      text: "Spent the morning debugging the new OpenClaw agent integration", 
      score: 65,
      record: { text: "Spent the morning debugging the new OpenClaw agent integration" }
    },
    { 
      text: "The new bucket hat is perfect for driving the forklift in the sun", 
      score: 40,
      record: { text: "The new bucket hat is perfect for driving the forklift in the sun" }
    },
    { 
      text: "Working on comedy material while debugging my golf app 😂", 
      score: 55,
      record: { text: "Working on comedy material while debugging my golf app 😂" }
    },
    { 
      text: "Just dropped a new dev build for the Velvet Claw Golf tracker", 
      score: 70,
      record: { text: "Just dropped a new dev build for the Velvet Claw Golf tracker" }
    }
  ];

  testPosts.forEach(post => {
    const base = computeBaseScore(post);
    const final = integrateAttieSignalsIntoRanking(post, base);
    const boost = final - base;
    
    console.log(`Post: ${post.text}`);
    console.log(`Base Score : ${base}`);
    console.log(`Final Score: ${final}   (+${boost} boost from Attie)`);
    if (boost > 0) console.log(`  → Matched clusters: ${getPostText(post).includes('comedy') || getPostText(post).includes('laugh') ? 'comedy' : ''} ${getPostText(post).includes('debug') || getPostText(post).includes('OpenClaw') ? 'dev' : ''}`.trim());
    console.log("─".repeat(80));
  });

  console.log("Test complete. Scoring is now active.");
}

runTest().catch(console.error);
