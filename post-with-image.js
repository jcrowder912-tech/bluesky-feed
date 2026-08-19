const fs = require('fs');
const { BskyAgent, RichText } = require('@atproto/api');

const IMAGE_PATH = 'video-experiments/sprouts1-bsky.jpg';
const TEXT = `🐾 Claw & Collar is officially open for business!

Our first premium catnip is sprouting right now — fresh, strong, grown with care by your favorite Claw.

This is just the beginning.

Want in when it drops? Comment 🐱 or message us.

#ClawAndCollar #CatnipDoneRight #WeAreInBusiness`;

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
        alt: "Fresh Claw & Collar catnip sprouts - first batch growing strong",
        image: uploaded.data.blob,
        aspectRatio: { width: 1200, height: 900 }
      }]
    }
  });

  console.log('POST_CONFIRMED');
  console.log('URI:', post.uri);
  console.log('URL: https://bsky.app/profile/' + post.uri.replace('at://', '').split('/')[0] + '/post/' + post.uri.split('/').pop());
  console.log('Image embedded successfully.');
}

main().catch(console.error);
