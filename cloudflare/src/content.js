// Pure functions for the Jekyll content format. No I/O here.
import YAML from 'yaml';
import { HttpError } from './errors.js';
import { sha256Hex } from './crypto.js';

export const LANGUAGES = ['ja', 'ko', 'zh-Hans', 'zh-Hant', 'de', 'fr', 'es', 'it', 'pt', 'ru', 'uk', 'pl', 'nl', 'tr', 'ar', 'hi', 'th', 'vi', 'id'];
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const bad = message => new HttpError(400, message, 'invalid');

export function splitDocument(text) {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text);
  return match ? { front: match[1], body: match[2] } : { front: '', body: text };
}

export function parseFront(front) {
  const doc = YAML.parseDocument(front || '{}');
  if (doc.errors.length) throw new HttpError(422, 'front matter を解析できません。', 'front_matter');
  return doc;
}

export const frontData = text => parseFront(splitDocument(text).front).toJS() || {};

/** Body as the editor shows it: LF newlines, no surrounding blank lines. */
export const editorBody = body => body.replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\n+$/, '');

// Mirrors digest_source() in scripts/build_translation.py.
export async function sourceDigest(text) {
  const match = /^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n'));
  if (!match) return '';
  const data = parseFront(match[1]).toJS() || {};
  const keys = ['description', 'image_alt', 'title', 'translation_version'].filter(k => k in data);
  const relevant = `{${keys.map(k => `${JSON.stringify(k)}: ${JSON.stringify(data[k])}`).join(', ')}}`;
  return sha256Hex(`${relevant}\n${match[2]}`);
}

// --- dates ------------------------------------------------------------------
// Same grammar as scripts/prepare-scheduled.mjs; no timezone means JST.
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;

export function parseDate(raw) {
  const m = DATE_RE.exec(String(raw || '').trim());
  if (!m) return null;
  const [, y, mo, d, hh = '00', mm = '00', ss = '00', tz] = m;
  const probe = new Date(Date.UTC(+y, +mo - 1, +d));
  if (probe.getUTCMonth() !== +mo - 1 || probe.getUTCDate() !== +d) return null;
  if (+hh > 23 || +mm > 59 || +ss > 59) return null;
  let offset = 540;
  if (tz === 'Z') offset = 0;
  else if (tz) {
    const digits = tz.slice(1).replace(':', '');
    offset = (tz[0] === '-' ? -1 : 1) * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2)));
  }
  return Date.UTC(+y, +mo - 1, +d, +hh, +mm, +ss) - offset * 60000;
}

/** epoch -> "YYYY-MM-DDTHH:MM" in JST, the editor's wire format. */
export const toJstInput = epoch => new Date(epoch + 540 * 60000).toISOString().slice(0, 16);

// --- validation -------------------------------------------------------------
function line(value, label, max, required = false) {
  const text = String(value ?? '').trim();
  if (required && !text) throw bad(`${label}を入力してください。`);
  if (text.length > max) throw bad(`${label}は${max}文字以内にしてください。`);
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(text)) throw bad(`${label}に改行や制御文字は使えません。`);
  return text;
}

export function normalizeImagePath(value) {
  let path = line(value, '画像パス', 300);
  if (!path) return '';
  path = path.replace(/^\/blog(?=\/assets\/)/, '');
  if (/^\/assets\/images\/[A-Za-z0-9._\/-]+$/.test(path) && !path.includes('..')) return path;
  throw bad('アイキャッチ画像は /assets/images/ 配下のパスを指定してください。');
}

export function validateArticle(input) {
  const fields = input || {};
  const state = fields.state;
  if (!['published', 'draft', 'scheduled'].includes(state)) throw bad('状態が不正です。');
  const id = String(fields.id || '').trim();
  if (!SLUG_RE.test(id) || id.length > 80) throw bad('記事IDは英小文字・数字・ハイフンで入力してください。');
  let permalink = String(fields.permalink || '').trim() || `/posts/${id}/`;
  if (!/^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)+$/.test(permalink) || permalink.length > 150) {
    throw bad('パーマリンクは /posts/example/ の形式（英小文字・数字・ハイフン、末尾は /）で入力してください。');
  }
  if (/^\/(admin|assets|about|articles)\//.test(permalink)) throw bad('そのパーマリンクはサイトで予約されています。');
  const epoch = parseDate(fields.date);
  if (epoch === null) throw bad('公開日時が不正です。');
  const lang = String(fields.lang || 'en');
  if (lang !== 'en' && !LANGUAGES.includes(lang)) throw bad('言語が不正です。');
  const tags = [...new Set((Array.isArray(fields.tags) ? fields.tags : []).map(t => line(t, 'タグ', 40)).filter(Boolean))];
  if (tags.length > 20) throw bad('タグは20個以内にしてください。');
  const categories = [...new Set((Array.isArray(fields.categories) ? fields.categories : []).map(String))];
  const body = String(fields.body ?? '').replace(/\r\n/g, '\n');
  if (new TextEncoder().encode(body).length > 400_000) throw bad('本文が大きすぎます。');
  if (state !== 'draft' && !body.trim()) throw bad('本文を入力してください。');
  return {
    state, id, permalink, epoch, lang, tags, categories, body,
    date: String(fields.date).trim(),
    title: line(fields.title, 'タイトル', 160, true),
    description: line(fields.description, '概要', 300),
    image: normalizeImagePath(fields.image),
    imageAlt: line(fields.imageAlt, '画像の代替テキスト', 200),
    imageWidth: positiveInt(fields.imageWidth),
    imageHeight: positiveInt(fields.imageHeight),
  };
}

const positiveInt = v => (Number.isInteger(Number(v)) && Number(v) > 0 && Number(v) <= 20000 ? Number(v) : 0);

/** Liquid tags would be executed by Jekyll and can break the whole build. */
export function assertNoLiquid(body, previousBody = '') {
  const strip = s => s.replace(/\{%-?\s*raw\s*-?%\}[\s\S]*?\{%-?\s*endraw\s*-?%\}/g, '');
  const tokens = s => strip(s).match(/\{\{[^\n]*|\{%[^\n]*/g) || [];
  const before = new Set(tokens(previousBody));
  if (tokens(body).some(t => !before.has(t))) {
    throw bad('本文の {{ や {% はJekyllが命令として解釈します。{% raw %} と {% endraw %} で囲んでください。');
  }
}

export function scheduleCheck(article, now = Date.now()) {
  if (article.state === 'published' && article.epoch > now + 60_000) throw bad('未来の日時は「予約公開」を選んでください。');
  if (article.state === 'scheduled' && article.epoch <= now) throw bad('予約公開には未来の日時を指定してください。');
}

// --- front matter writing ---------------------------------------------------
const quoted = (doc, value) => {
  if (Array.isArray(value)) {
    const seq = doc.createNode(value);
    seq.flow = true;
    for (const item of seq.items) item.type = 'QUOTE_DOUBLE';
    return seq;
  }
  const node = doc.createNode(value);
  node.type = 'QUOTE_DOUBLE';
  return node;
};

export const stringifyFront = doc => doc.toString({ lineWidth: 0, flowCollectionPadding: false }).replace(/\n$/, '');

/**
 * Merge the edited fields into the existing document. Keys the CMS does not
 * manage are kept, and keys whose value did not change keep their original
 * spelling, so an untouched article is written back byte for byte.
 */
export async function composeArticle(article, previous) {
  const old = previous ? splitDocument(previous) : null;
  const doc = old ? parseFront(old.front) : YAML.parseDocument('{}');
  if (!old) doc.contents.flow = false;
  const current = doc.toJS() || {};
  let changed = !old;
  const set = (key, value, { quote = false, remove = false } = {}) => {
    if (remove) {
      if (key in current) { doc.delete(key); changed = true; }
      return;
    }
    if (key in current && JSON.stringify(current[key]) === JSON.stringify(value)) return;
    doc.set(key, quote ? quoted(doc, value) : doc.createNode(value, { flow: Array.isArray(value) }));
    changed = true;
  };

  set('layout', 'post');
  set('article_id', article.id);
  set('permalink', article.permalink);
  set('title', article.title, { quote: true });
  if (parseDate(current.date) === null || toJstInput(parseDate(current.date)) !== toJstInput(article.epoch)) {
    set('date', `${toJstInput(article.epoch).replace('T', ' ')}:00 +0900`);
  }
  set('lang', article.lang);
  const list = v => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/\s+/).filter(Boolean) : []);
  if (JSON.stringify(list(current.categories)) !== JSON.stringify(article.categories)) set('categories', article.categories);
  if (JSON.stringify(list(current.tags)) !== JSON.stringify(article.tags)) {
    set('tags', article.tags, { quote: true, remove: !article.tags.length });
  }
  set('description', article.description, { quote: true, remove: !article.description });
  set('image', article.image, { remove: !article.image });
  set('image_alt', article.imageAlt, { quote: true, remove: !article.imageAlt });
  set('image_width', article.imageWidth, { remove: !article.image || !article.imageWidth });
  set('image_height', article.imageHeight, { remove: !article.image || !article.imageHeight });
  if (!('translation_version' in current)) set('translation_version', 1);

  const sameBody = old && editorBody(old.body) === editorBody(article.body);
  const body = sameBody ? old.body : `${editorBody(article.body)}\n`;
  if (!changed && sameBody) return previous;

  let text = `---\n${stringifyFront(doc)}\n---\n${body}`;
  // Translations are shown only while their hash matches the source. Refresh
  // the stored hash so that edited articles fall back to the new original.
  if ('translation_files' in current) {
    const digest = await sourceDigest(text);
    if (previous && digest !== await sourceDigest(previous)) {
      doc.set('translation_source_sha256', digest);
      text = `---\n${stringifyFront(doc)}\n---\n${body}`;
    }
  }
  return text;
}
