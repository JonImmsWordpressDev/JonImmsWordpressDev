// Run with: node --test scripts/recent-writing.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchFeed, parseFeed, renderList } from './recent-writing.mjs';

const feed = (...titles) =>
  `<rss><channel>${titles
    .map((t, i) => `<item><title>${t}</title><link>https://jonimms.com/blog/${i}/</link></item>`)
    .join('')}</channel></rss>`;

test('parseFeed decodes a title once', () => {
  const [plain, cdata] = parseFeed(feed('Escaping &amp;amp; in WordPress titles', '<![CDATA[Tom &amp; Jerry]]>'));
  assert.equal(plain.title, 'Escaping &amp; in WordPress titles');
  assert.equal(cdata.title, 'Tom & Jerry');
});

test('renderList keeps HTML in a title as text', () => {
  const posts = parseFeed(feed('Why &lt;!-- wp:html --&gt; blocks break', 'Fix the &lt;details&gt; tag', 'Escaping &amp;amp; in WordPress titles'));
  assert.equal(
    renderList(posts),
    [
      '- [Why &lt;!-- wp:html --&gt; blocks break](https://jonimms.com/blog/0/)',
      '- [Fix the &lt;details&gt; tag](https://jonimms.com/blog/1/)',
      '- [Escaping &amp;amp; in WordPress titles](https://jonimms.com/blog/2/)',
    ].join('\n'),
  );
});

test('renderList escapes Markdown punctuation', () => {
  const list = renderList([{ title: 'Use *_wpnonce* in `[shortcode]` \\ tips', link: 'https://jonimms.com/blog/x/' }]);
  assert.equal(list, '- [Use \\*\\_wpnonce\\* in \\`\\[shortcode\\]\\` \\\\ tips](https://jonimms.com/blog/x/)');
});

test('renderList escapes tildes so they do not become strikethrough', () => {
  const list = renderList([{ title: 'Moving ~/.claude to ~/.config: what broke', link: 'https://jonimms.com/blog/z/' }]);
  assert.equal(list, '- [Moving \\~/.claude to \\~/.config: what broke](https://jonimms.com/blog/z/)');
});

test('plain titles are unchanged', () => {
  const list = renderList([{ title: "Bare HTML comments in block patterns become Classic blocks", link: 'https://jonimms.com/blog/y/' }]);
  assert.equal(list, '- [Bare HTML comments in block patterns become Classic blocks](https://jonimms.com/blog/y/)');
});

const response = (status, body) => ({ status, text: async () => body });
const botCheck = () => response(202, '<html><script src="/.well-known/sgcaptcha/?r=x"></script></html>');

function fakeFetch(...answers) {
  const calls = [];
  const get = async (url) => {
    calls.push(url);
    const answer = answers[Math.min(calls.length, answers.length) - 1];
    if (answer instanceof Error) throw answer;
    return answer();
  };
  return { get, calls };
}

const quiet = { delays: [30_000, 90_000], wait: async () => {}, log: () => {} };

test('fetchFeed returns the feed after a bot check page', async () => {
  const { get, calls } = fakeFetch(botCheck, () => response(200, '<rss></rss>'));
  const waits = [];
  const logs = [];
  const xml = await fetchFeed('https://example.test/feed/', { ...quiet, fetch: get, wait: async (ms) => waits.push(ms), log: (m) => logs.push(m) });
  assert.equal(xml, '<rss></rss>');
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [30_000]);
  assert.deepEqual(logs, ['Feed attempt 1 failed (HTTP 202, bot check page), retrying in 30s.']);
});

test('fetchFeed gives up after three attempts with the last error', async () => {
  const { get, calls } = fakeFetch(botCheck);
  await assert.rejects(fetchFeed('https://example.test/feed/', { ...quiet, fetch: get }), { message: 'HTTP 202, bot check page' });
  assert.equal(calls.length, 3);
});

test('fetchFeed retries a network error', async () => {
  const { get, calls } = fakeFetch(new Error('fetch failed'), () => response(200, '<rss></rss>'));
  assert.equal(await fetchFeed('https://example.test/feed/', { ...quiet, fetch: get }), '<rss></rss>');
  assert.equal(calls.length, 2);
});

test('fetchFeed does not wait after a 200', async () => {
  const { get } = fakeFetch(() => response(200, '<rss></rss>'));
  let waited = false;
  await fetchFeed('https://example.test/feed/', { ...quiet, fetch: get, wait: async () => (waited = true) });
  assert.equal(waited, false);
});
