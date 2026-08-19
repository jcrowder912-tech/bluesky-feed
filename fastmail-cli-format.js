'use strict';

function printFastmailInbox(result) {
  if (!result?.success) {
    console.error(`Fastmail error: ${result?.error || 'Unknown Fastmail error.'}`);
    process.exit(1);
  }

  const account = result.account || 'fastmail';
  const messages = Array.isArray(result.messages) ? result.messages : [];
  console.log(`Fastmail inbox for ${account}`);
  console.log(`Messages returned: ${messages.length}`);

  if (messages.length === 0) {
    console.log('No messages found.');
    return;
  }

  messages.forEach((message, index) => {
    console.log('');
    console.log(`${index + 1}. ${message.subject || '(no subject)'}`);
    console.log(`   From: ${message.from || '(unknown sender)'}`);
    console.log(`   Date: ${message.date || '(unknown date)'}`);
    if (message.preview) {
      console.log(`   Preview: ${message.preview}`);
    }
  });
}

module.exports = { printFastmailInbox };