const fs = require('fs');
const { BskyAgent, RichText } = require('@atproto/api');

const IMAGE_PATH = 'velvet-frames/frame-08.jpg';
const TEXT = `Velvet showed up at 3am, got into the catnip, then speed bagged my sliding glass door until I let her in. Walked inside with full confidence… then froze. "Wait. This is not my house." 😂🐱`;

async function main() {
  const agent = new BskyAgent({ service: 'https://bsky.social' });

  const credsPath = 'C:/Users/Jeff/Samwell-Home/credentials/bluesky.json';
  const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));

  await agent.login({
    identifier: creds.identifier,
    password: creds.app_password,
  });

  const imageBytes = fs.readFileSync(IMAGE_PATH);
  const uploaded = await agent.uploadBlob(imageBytes, { encoding: 'image/jpeg' });

  const rt = new RichText({ text: TEXT });
  await rt.detectFacets(agent);

  const post = await agent.post({
    text: rt.text,
    facets: rt.facets,
    embed: {
      $type: 'app.bsky.embed.images',
      images: [{
        alt: 'Velvet the flame point cat in maximum loaf mode on the patio stool at 3am',
        image: uploaded.data.blob,
        aspectRatio: { width: 1200, height: 900 }
      }]
    }
  });

  console.log('POST_CONFIRMED');
  console.log('URI:', post.uri);
  console.log('URL: https://bsky.app/profile/' + post.uri.replace('at://', '').split('/')[0] + '/post/' + post.uri.split('/').pop());
}

main().catch(console.error);
