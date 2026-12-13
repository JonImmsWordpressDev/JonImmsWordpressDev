// Run with: node --test scripts/recent-writing.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, renderList } from './recent-writing.mjs';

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

test('plain titles are unchanged', () => {
  const list = renderList([{ title: "Bare HTML comments in block patterns become Classic blocks", link: 'https://jonimms.com/blog/y/' }]);
  assert.equal(list, '- [Bare HTML comments in block patterns become Classic blocks](https://jonimms.com/blog/y/)');
});
