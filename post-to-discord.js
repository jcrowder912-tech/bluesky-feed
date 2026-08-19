const http = require('http');

const args = process.argv.slice(2);
let message = args[0] || '';
const destination = args[1] || 'samwell'; // default target channel key

if (!message) {
  message = `Hey everyone 👋 Samwell here.

Quick update on **Claw and Collar** — our new project is moving along nicely. Jeff has been working on the branding, visuals, and early setup while balancing health stuff. More to come soon!`;
}

// Always append signature unless --nosig is used
if (!message.includes('--nosig')) {
  message += '\n\n— Samwell 🐕 (Claw and Collar Co-CEO) <:clawandcollar10:1500269425192861697>:';
} else {
  message = message.replace('--nosig', '').trim();
}

console.log(`Targeting destination: ${destination}`);

const postPayload = { text: message };
if (/^\d{17,20}$/.test(destination)) {
  // Legacy support: allow direct snowflake channel ID as second arg.
  postPayload.channelId = destination;
} else {
  postPayload.channel = destination;
}

const postData = JSON.stringify(postPayload);

const options = {
  hostname: 'localhost',
  port: 5052,
  path: '/api/discord/post',
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(postData)
  }
};

console.log('Sending message to Discord server...');

const req = http.request(options, (res) => {
  let data = '';
  res.on('data', (chunk) => { data += chunk; });
  res.on('end', () => {
    console.log('Status Code:', res.statusCode);
    console.log('Response:', data || '(no body)');
    if (res.statusCode === 200) {
      try {
        const parsed = JSON.parse(data || '{}');
        const used = parsed.channelKeyUsed || '(unknown)';
        const status = parsed.statusMessage || 'Post should now be live in the Discord server.';
        console.log(`\n✅ ${status} (channelKeyUsed=${used})`);
      } catch {
        console.log('\n✅ Post should now be live in the Discord server!');
      }
    }
  });
});

req.on('error', (e) => {
  console.error('Request failed:', e.message);
  console.error('\nIs local server.js running on http://localhost:5052?');
});

req.write(postData);
req.end();
