#!/usr/bin/env node
// Rewrites the "Recent writing" list in README.md from the jonimms.com feed, and
// the merged agent PR count from GitHub search. Only the text between each pair
// of markers changes. If a source fails, its part of the README is left as it is.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const FEED_URL = process.env.FEED_URL || 'https://jonimms.com/feed/';
const COUNT = 6;
const START = '<!-- recent-writing:start -->';
const END = '<!-- recent-writing:end -->';
const COUNT_START = '<!-- merged-count:start -->';
const COUNT_END = '<!-- merged-count:end -->';
const COUNT_QUERY = 'is:pr is:merged label:agent-pr user:JonImmsWordpressDev is:public';
const README = fileURLToPath(new URL('../README.md', import.meta.url));

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : match;
    }
    return NAMED[code.toLowerCase()] ?? match;
  });
}

function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  if (!m) return '';
  const raw = m[1].trim();
  const cdata = raw.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
  // Decode exactly once: a second pass would turn a literal "&amp;" into "&".
  return decodeEntities(cdata ? cdata[1] : raw).trim();
}

export function parseFeed(xml) {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  return items
    .map((item) => ({ title: tag(item, 'title'), link: tag(item, 'link') }))
    .filter((post) => post.title && /^https:\/\//.test(post.link));
}

// The title is plain text, but README.md is Markdown with inline HTML: re-encode
// &, < and > so tags and comments show as written, and escape Markdown
// punctuation so brackets, emphasis, strikethrough and code spans stay literal.
const HTML = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
export const escapeTitle = (title) =>
  title.replace(/[&<>]/g, (c) => HTML[c]).replace(/([\\`*_[\]~])/g, '\\$1');

export function renderList(posts) {
  return posts.map((post) => `- [${escapeTitle(post.title)}](${post.link})`).join('\n');
}

export function replaceBlock(readme, list) {
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  if (start === -1 || end === -1 || end < start) throw new Error('recent-writing markers not found in README.md');
  return `${readme.slice(0, start + START.length)}\n${list}\n${readme.slice(end)}`;
}

// "28 December 2026", the style the sentence was written in.
export const formatDate = (date) =>
  date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// Rewrites the merged-count span. The date only moves when the number does, so
// the daily run commits nothing on days without a newly merged PR.
export function replaceCount(readme, count, date) {
  const start = readme.indexOf(COUNT_START);
  const end = readme.indexOf(COUNT_END);
  if (start === -1 || end === -1 || end < start) throw new Error('merged-count markers not found in README.md');
  const current = readme.slice(start + COUNT_START.length, end);
  if (current.match(/(\d+)\s*$/)?.[1] === String(count)) return readme;
  const span = `As of ${formatDate(date)} I've merged ${count}`;
  return `${readme.slice(0, start + COUNT_START.length)}${span}${readme.slice(end)}`;
}

// Resolves to the number of merged agent PRs in public repos.
export async function fetchMergedCount({ fetch: get = fetch, token = process.env.GITHUB_TOKEN } = {}) {
  const url = `https://api.github.com/search/issues?per_page=1&q=${encodeURIComponent(COUNT_QUERY)}`;
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'recent-writing-sync' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await get(url, { headers });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  const count = (await res.json()).total_count;
  if (!Number.isInteger(count) || count <= 0) throw new Error(`unexpected count ${count}`);
  return count;
}

// Shows up as an annotation on the workflow run, so a silent no-op is still visible.
function warn(message) {
  console.log(process.env.GITHUB_ACTIONS ? `::warning::${message}` : message);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The host's bot check is intermittent, so a failed request is tried again after each delay.
// Resolves to the feed text, or rejects with the last attempt's error.
export async function fetchFeed(url, { fetch: get = fetch, delays = [30_000, 90_000], log = console.log, wait = sleep } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await get(url, { headers: { 'user-agent': 'recent-writing-sync' } });
      const text = await res.text();
      // The host answers some clients with a 202 bot-check page instead of the feed.
      if (res.status !== 200) throw new Error(`HTTP ${res.status}${text.includes('sgcaptcha') ? ', bot check page' : ''}`);
      return text;
    } catch (err) {
      const delay = delays[attempt - 1];
      if (delay === undefined) throw err;
      log(`Feed attempt ${attempt} failed (${err.message}), retrying in ${Math.round(delay / 1000)}s.`);
      await wait(delay);
    }
  }
}

async function recentWriting(readme) {
  let xml;
  try {
    xml = await fetchFeed(FEED_URL);
  } catch (err) {
    warn(`Feed unavailable (${err.message}), Recent writing left unchanged.`);
    return readme;
  }
  const posts = parseFeed(xml).slice(0, COUNT);
  if (posts.length === 0) {
    warn('Feed has no posts, Recent writing left unchanged.');
    return readme;
  }
  const next = replaceBlock(readme, renderList(posts));
  console.log(next === readme ? 'Recent writing is already up to date.' : `Recent writing updated with ${posts.length} posts.`);
  return next;
}

async function mergedCount(readme) {
  let count;
  try {
    count = await fetchMergedCount();
  } catch (err) {
    warn(`Merged PR count unavailable (${err.message}), count left unchanged.`);
    return readme;
  }
  const next = replaceCount(readme, count, new Date());
  console.log(next === readme ? `Merged PR count is already ${count}.` : `Merged PR count updated to ${count}.`);
  return next;
}

async function main() {
  const readme = await readFile(README, 'utf8');
  const next = await mergedCount(await recentWriting(readme));
  if (next !== readme) await writeFile(README, next);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
