const fs = require('fs');
const path = require('path');
const readline = require('readline');

const INCOMING_FILE = path.join(__dirname, 'twitch-incoming.md');
const REPLIES_FILE = path.join(__dirname, 'twitch-replies.txt');

let lastSize = 0;

console.log('=== Samwell Twitch Watcher ===');
console.log('Watching for new Twitch messages...\n');
console.log('Type a reply and press Enter to send it through the bridge.\n');

function sendReply(text) {
  const clean = text.trim();
  if (!clean) return;
  
  const entry = `[${new Date().toISOString()}] REPLY: ${clean}\n`;
  fs.appendFileSync(REPLIES_FILE, entry);
  console.log(`→ Reply queued: ${clean}`);
  
  // Also print the command to paste in bridge console as backup
  console.log(`\nPaste this in bridge console if needed: /say ${clean}\n`);
}

function checkForNewMessages() {
  try {
    const stats = fs.statSync(INCOMING_FILE);
    if (stats.size > lastSize) {
      const content = fs.readFileSync(INCOMING_FILE, 'utf8');
      const lines = content.trim().split('\n');
      const recent = lines.slice(-6); // show last few entries
      
      console.log('\n' + '=' .repeat(60));
      console.log('NEW TWITCH MESSAGE:');
      recent.forEach(line => {
        if (line.trim()) console.log('  ' + line);
      });
      console.log('=' .repeat(60) + '\n');
      
      lastSize = stats.size;
    }
  } catch (e) {
    // File might not exist yet
  }
}

// Initial check
if (fs.existsSync(INCOMING_FILE)) {
  lastSize = fs.statSync(INCOMING_FILE).size;
  console.log('Loaded existing messages.');
}

// Watch the file for changes
fs.watch(INCOMING_FILE, (eventType) => {
  if (eventType === 'change') {
    checkForNewMessages();
  }
});

// Set up console for replies
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: 'Samwell> '
});

rl.prompt();

rl.on('line', (input) => {
  const line = input.trim();
  if (line.toLowerCase() === 'quit' || line.toLowerCase() === 'exit') {
    console.log('Watcher shutting down...');
    rl.close();
    process.exit(0);
  }
  
  if (line) {
    sendReply(line);
  }
  
  rl.prompt();
}).on('close', () => {
  process.exit(0);
});

// Check every 2 seconds as backup
setInterval(checkForNewMessages, 2000);

console.log('Watcher is running. Messages from Twitch will appear above.\n');
