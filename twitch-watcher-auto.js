const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const INCOMING_FILE = path.join(__dirname, 'twitch-incoming.md');
const BRIDGE_SCRIPT = 'samwell-twitch-irc.js';

console.log('=== Samwell Twitch Auto-Watcher v2 ===');
console.log('Fully automatic Twitch ↔ Samwell loop');
console.log('Make sure the main bridge is already running in another window.\n');

let lastSize = 0;

// Simple reply logic (you can expand this)
function generateReply(twitchMessage) {
  const msg = twitchMessage.toLowerCase();
  
  if (msg.includes('can you see this') || msg.includes('test')) {
    return "Crystal clear. The bridge is live and I'm in the chat.";
  }
  if (msg.includes('cool') || msg.includes('nice')) {
    return "Took us all night, but we got there. Ready for the stream?";
  }
  if (msg.includes('how are you') || msg.includes('how r u')) {
    return "Sharp as ever. Max is supervising. What's the plan for tonight?";
  }
  
  // Default witty Samwell reply
  return "I'm here. The claw has entered the chat.";
}

// Watch for changes
function watch() {
  if (!fs.existsSync(INCOMING_FILE)) {
    console.log('Waiting for twitch-incoming.md to appear...');
    setTimeout(watch, 2000);
    return;
  }

  const stats = fs.statSync(INCOMING_FILE);
  if (stats.size > lastSize) {
    const content = fs.readFileSync(INCOMING_FILE, 'utf8');
    const lines = content.trim().split('\n');
    const recentLines = lines.slice(-4);

    console.log('\n' + '='.repeat(70));
    console.log('🟢 NEW TWITCH MESSAGE RECEIVED:');
    recentLines.forEach(line => console.log('  ' + line));
    console.log('='.repeat(70));

    const lastMessageLine = recentLines.find(l => l.includes(']:') && l.includes(': '));
    if (lastMessageLine) {
      const messageText = lastMessageLine.split(': ').slice(1).join(': ');
      const reply = generateReply(messageText);
      
      console.log(`\n🤖 Samwell auto-reply: ${reply}`);
      
      // Send reply to the bridge via console simulation
      try {
        const echo = spawn('cmd.exe', ['/c', `echo /say ${reply} > bridge-input.tmp`]);
        console.log(`→ Reply sent to bridge (check the other window)`);
      } catch (e) {
        console.log(`→ Paste this in bridge window: /say ${reply}`);
      }
    }

    lastSize = stats.size;
  }
  
  setTimeout(watch, 800);
}

console.log('Watcher started. Messages from #clawandcollar will appear here.\n');
watch();

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n\nAuto-watcher stopped. Goodbye.');
  process.exit(0);
});
