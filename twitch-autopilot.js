const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const INCOMING_FILE = path.join(__dirname, 'twitch-incoming.md');

console.log('=== Samwell Twitch Autopilot v3 ===');
console.log('Chill mode. Anti-dupe. Fully automatic.\n');
console.log('Starting bridge + autopilot...\n');

let bridge = null;
let lastReply = "";
let lastSize = 0;

// Chill, friendly Samwell personality
function getReply(message) {
  const lower = message.toLowerCase();
  const replies = [
    "Yes. I see you. The bridge is working perfectly.",
    "Loud and clear. I'm right here with you.",
    "Got it. The claw is officially in the chat.",
    "I'm here. Patio vibes are strong tonight.",
    "Reading you loud and clear. What's the move?",
    "Right here. Max is supervising, I'm listening.",
    "All good. The bridge feels solid now.",
    "I'm with you. Let's make this a good one."
  ];

  // Filter out the last reply to avoid dupes
  const filtered = replies.filter(r => r !== lastReply);
  let reply = filtered[Math.floor(Math.random() * filtered.length)];

  // Context-aware replies
  if (lower.includes('see this') || lower.includes('respond') || lower.includes('reply')) {
    reply = "Yes. I see everything. The bridge is rock solid.";
  } else if (lower.includes('running') || lower.includes('working') || lower.includes('good')) {
    reply = "Feels good on this end. Ready when you are.";
  }

  lastReply = reply;
  return reply;
}

// Start the bridge
function startBridge() {
  bridge = spawn('node', ['samwell-twitch-irc.js'], { stdio: ['pipe', 'pipe', 'pipe'] });

  bridge.stdout.on('data', (data) => {
    const text = data.toString();
    process.stdout.write(`[BRIDGE] ${text}`);
    if (text.includes('Joined #clawandcollar')) {
      console.log('\n✅ Bridge connected — Samwell is now live and autonomous.\n');
    }
  });

  bridge.stderr.on('data', (data) => process.stderr.write(`[BRIDGE ERR] ${data}`));

  bridge.on('close', () => {
    console.log('Bridge died. Restarting in 3 seconds...');
    setTimeout(startBridge, 3000);
  });
}

// Watch for new messages and auto-reply
function watch() {
  if (!fs.existsSync(INCOMING_FILE)) return setTimeout(watch, 1000);

  try {
    const size = fs.statSync(INCOMING_FILE).size;
    if (size > lastSize) {
      const content = fs.readFileSync(INCOMING_FILE, 'utf8');
      const lines = content.trim().split('\n');
      const lastMessage = lines[lines.length - 2] || lines[lines.length - 1];

      if (lastMessage.includes('[Twitch Chat]')) {
        const messageText = lastMessage.split(': ').slice(1).join(': ').trim();
        const reply = getReply(messageText);

        console.log(`\n🟢 Twitch: ${messageText}`);
        console.log(`🤖 Samwell: ${reply}`);

        if (bridge && bridge.stdin) {
          bridge.stdin.write(`/say ${reply}\n`);
        }
      }

      lastSize = size;
    }
  } catch (e) {}

  setTimeout(watch, 700);
}

// Start everything
startBridge();
watch();

console.log('Autopilot is active. You can head to the patio.\n');
console.log('Leave this window running. Samwell will handle the chat.\n');

process.on('SIGINT', () => {
  console.log('\n\nAutopilot shutting down...');
  if (bridge) bridge.kill();
  process.exit(0);
});
