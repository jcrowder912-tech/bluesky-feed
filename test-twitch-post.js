const tls = require('tls');

const creds = {
  botUsername: 'clawandcollar',
  channel: 'clawandcollar',
  chatOauthToken: 'oauth:mg3q7sf1yv1zqdmx44ceoybwjt5a0x'
};

const oauth = creds.chatOauthToken.startsWith('oauth:') 
  ? creds.chatOauthToken 
  : `oauth:${creds.chatOauthToken}`;

console.log('Testing Twitch post with current token...');
console.log(`Bot: ${creds.botUsername}`);
console.log(`Channel: #${creds.channel}\n`);

const socket = tls.connect(6697, 'irc.chat.twitch.tv', () => {
  console.log('Connected to IRC');
  socket.write(`PASS ${oauth}\r\n`);
  socket.write(`NICK ${creds.botUsername}\r\n`);
  socket.write('CAP REQ :twitch.tv/tags twitch.tv/commands twitch.tv/membership\r\n');
  socket.write(`JOIN #${creds.channel}\r\n`);
  
  setTimeout(() => {
    const testMessage = "Test from Samwell - The Velvet Claw Patio is now testing replies. This is a manual test.";
    console.log(`Sending: ${testMessage}`);
    socket.write(`PRIVMSG #${creds.channel} :${testMessage}\r\n`);
    console.log('Message sent. Closing in 3 seconds...');
    
    setTimeout(() => {
      socket.write('QUIT :Test complete\r\n');
      socket.end();
    }, 3000);
  }, 2000);
});

socket.setEncoding('utf8');

socket.on('data', (chunk) => {
  console.log('IRC:', chunk.trim());
});

socket.on('error', (err) => {
  console.error('Socket error:', err.message);
});

socket.on('close', () => {
  console.log('\nConnection closed.');
});
