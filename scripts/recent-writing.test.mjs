// Run with: node --test scripts/recent-writing.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchFeed, fetchMergedCount, formatDate, parseFeed, renderList, replaceCount } from './recent-writing.mjs';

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

const sentence = (span) => `Intro. <!-- merged-count:start -->${span}<!-- merged-count:end --> of its PRs in my public repos.\n`;
const dec28 = new Date('2026-12-28T06:17:00Z');

test('formatDate writes the day, month name and year', () => {
  assert.equal(formatDate(dec28), '28 December 2026');
  assert.equal(formatDate(new Date('2027-01-05T23:59:00Z')), '5 January 2027');
});

test('replaceCount rewrites the date and number when the count changed', () => {
  assert.equal(
    replaceCount(sentence("As of 24 December 2026 I've merged 324"), 340, dec28),
    sentence("As of 28 December 2026 I've merged 340"),
  );
});

test('replaceCount keeps the old date when the count is the same', () => {
  const readme = sentence("As of 24 December 2026 I've merged 340");
  assert.equal(replaceCount(readme, 340, dec28), readme);
});

test('replaceCount throws without its markers', () => {
  assert.throws(() => replaceCount('No markers here.', 340, dec28), /merged-count markers not found/);
});

const jsonResponse = (status, body) => ({ status, json: async () => body });

test('fetchMergedCount reads total_count and sends the token', async () => {
  let seen;
  const get = async (url, options) => ((seen = { url, options }), jsonResponse(200, { total_count: 340 }));
  assert.equal(await fetchMergedCount({ fetch: get, token: 't0k' }), 340);
  assert.match(seen.url, /^https:\/\/api\.github\.com\/search\/issues\?/);
  assert.equal(new URL(seen.url).searchParams.get('q'), 'is:pr is:merged label:agent-pr user:JonImmsWordpressDev is:public');
  assert.equal(seen.options.headers.authorization, 'Bearer t0k');
});

test('fetchMergedCount works without a token', async () => {
  let headers;
  const get = async (url, options) => ((headers = options.headers), jsonResponse(200, { total_count: 7 }));
  assert.equal(await fetchMergedCount({ fetch: get, token: '' }), 7);
  assert.equal(headers.authorization, undefined);
});

test('fetchMergedCount rejects an error status or a zero count', async () => {
  await assert.rejects(fetchMergedCount({ fetch: async () => jsonResponse(403, {}), token: '' }), { message: 'HTTP 403' });
  await assert.rejects(fetchMergedCount({ fetch: async () => jsonResponse(200, { total_count: 0 }), token: '' }), /unexpected count 0/);
});
