#!/usr/bin/env node
// Rewrites the "Recent writing" list in README.md from the jonimms.com feed.
// Only the lines between the recent-writing markers change. If the feed fails
// or has no posts, the README is left as it is.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const FEED_URL = process.env.FEED_URL || 'https://jonimms.com/feed/';
const COUNT = 6;
const START = '<!-- recent-writing:start -->';
const END = '<!-- recent-writing:end -->';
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

async function main() {
  let xml;
  try {
    xml = await fetchFeed(FEED_URL);
  } catch (err) {
    warn(`Feed unavailable (${err.message}), README left unchanged.`);
    return;
  }
  const posts = parseFeed(xml).slice(0, COUNT);
  if (posts.length === 0) {
    warn('Feed has no posts, README left unchanged.');
    return;
  }
  const readme = await readFile(README, 'utf8');
  const next = replaceBlock(readme, renderList(posts));
  if (next === readme) {
    console.log('Recent writing is already up to date.');
    return;
  }
  await writeFile(README, next);
  console.log(`Recent writing updated with ${posts.length} posts.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
