// Content operations. Every write is planned against one commit and applied
// atomically with that commit as the expected head, so concurrent edits are
// detected instead of overwritten.
import YAML from 'yaml';
import { Marked } from 'marked';
import { HttpError } from './errors.js';
import { fromBase64, sha256Hex } from './crypto.js';
import { blobText, treeEntries } from './github.js';
import {
  LANGUAGES, SLUG_RE, assertNoLiquid, composeArticle, editorBody, frontData, parseDate, parseFront,
  scheduleCheck, sourceDigest, splitDocument, stringifyFront, toJstInput, validateArticle,
} from './content.js';

const DIRS = { published: '_posts', draft: '_drafts', scheduled: '_scheduled' };
const CATEGORIES = '_data/categories.yml';
const SNAPSHOT = [
  { path: '_posts', tree: true }, { path: '_drafts', tree: true }, { path: '_scheduled', tree: true },
  { path: 'pages', tree: true }, { path: 'about.md' }, { path: CATEGORIES },
];
const conflict = message => new HttpError(409, message || '他の場所で更新されています。最新の内容を読み込み直してください。', 'conflict');
const list = v => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/\s+/).filter(Boolean) : []);
const translationPath = (lang, id) => `assets/i18n/${lang}/posts/${id}.json`;

export function createService(github, { now = () => Date.now() } = {}) {
  async function snapshot(oid) {
    const data = await github.read(oid, SNAPSHOT);
    const articles = [];
    for (const [kind, dir] of Object.entries(DIRS)) {
      for (const entry of treeEntries(data[dir])) {
        if (!/\.(md|markdown)$/.test(entry.name)) continue;
        const path = `${dir}/${entry.name}`;
        const text = entry.object?.text;
        let front = {};
        let broken = typeof text !== 'string' || entry.object.isTruncated;
        if (!broken) {
          try { front = frontData(text); } catch { broken = true; }
        }
        const id = String(front.article_id || entry.name.replace(/\.(md|markdown)$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, ''));
        const epoch = parseDate(front.date ?? entry.name.slice(0, 10));
        const state = kind === 'scheduled' && epoch !== null && epoch <= now() ? 'published' : kind;
        articles.push({
          id, path, kind, state, epoch, front, broken, text, sha: entry.object?.oid,
          permalink: String(front.permalink || `/posts/${id}/`),
        });
      }
    }
    const pages = [];
    const addPage = (slug, path, blob) => {
      if (typeof blob?.text !== 'string') return;
      let front = {};
      try { front = frontData(blob.text); } catch { /* listed, but not editable */ }
      pages.push({ slug, path, text: blob.text, sha: blob.oid, title: String(front.title || slug), permalink: String(front.permalink || `/${slug}/`) });
    };
    addPage('about', 'about.md', data['about.md']);
    for (const entry of treeEntries(data.pages)) {
      if (/^[a-z0-9-]+\.md$/.test(entry.name)) addPage(entry.name.slice(0, -3), `pages/${entry.name}`, entry.object);
    }
    return { oid, articles, pages, categoriesText: blobText(data[CATEGORIES], CATEGORIES) || '', categoriesSha: data[CATEGORIES]?.oid };
  }

  const current = async () => snapshot(await github.headOid());

  /** plan(snapshot) returns { additions, deletions, message, result }. */
  async function transact(plan) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const snap = await current();
      const { additions = [], deletions = [], message, result } = await plan(snap);
      if (!additions.length && !deletions.length) return { ...result, unchanged: true };
      const commit = await github.commit(snap.oid, message, additions, deletions);
      if (commit) return { ...result, commit: commit.url };
    }
    throw conflict('更新が重なっています。少し待ってから再試行してください。');
  }

  function categoryTree(text) {
    const map = items => (items || []).map(c => ({
      id: String(c.id), en: String(c.label?.en ?? c.id), ja: String(c.label?.ja ?? c.label?.en ?? c.id), children: map(c.children),
    }));
    return map(YAML.parse(text || '[]'));
  }
  const categoryIds = tree => tree.flatMap(c => [c.id, ...categoryIds(c.children)]);

  const summary = a => ({
    id: a.id, state: a.state, path: a.path, sha: a.sha, permalink: a.permalink, broken: a.broken,
    title: String(a.front.title || a.id), date: a.epoch === null ? '' : toJstInput(a.epoch),
    categories: list(a.front.categories), tags: list(a.front.tags),
  });

  function detail(a) {
    const f = a.front;
    return {
      ...summary(a),
      fields: {
        id: a.id, title: String(f.title || ''), permalink: a.permalink, date: a.epoch === null ? '' : toJstInput(a.epoch),
        lang: String(f.lang || 'en'), categories: list(f.categories), tags: list(f.tags),
        description: String(f.description || ''), image: String(f.image || ''), imageAlt: String(f.image_alt || ''),
        imageWidth: Number(f.image_width) || 0, imageHeight: Number(f.image_height) || 0,
        body: editorBody(splitDocument(a.text).body),
        state: a.kind === 'scheduled' && a.state === 'published' ? 'published' : a.kind,
      },
      translations: Object.keys(f.translation_files || {}),
    };
  }

  function findArticle(snap, id) {
    const matches = snap.articles.filter(a => a.id === id);
    if (matches.length > 1) throw conflict(`記事ID ${id} のファイルが複数あります: ${matches.map(a => a.path).join(', ')}`);
    return matches[0] || null;
  }

  return {
    async listArticles() {
      const snap = await current();
      const ids = snap.articles.map(a => a.id);
      return {
        articles: snap.articles.map(summary).sort((a, b) => b.date.localeCompare(a.date)),
        duplicates: [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))],
      };
    },

    async getArticle(id) {
      const article = findArticle(await current(), id);
      if (!article) throw new HttpError(404, '記事が見つかりません。');
      if (article.broken) throw new HttpError(422, `${article.path} の front matter を解析できないため編集できません。`);
      return detail(article);
    },

    async saveArticle(input, { originalId = null, baseSha = null, confirmUrlChange = false } = {}) {
      const article = validateArticle(input);
      if (originalId && originalId !== article.id) throw new HttpError(400, '記事IDは作成後に変更できません。URLはパーマリンクで変更してください。');
      return transact(async snap => {
        const existing = findArticle(snap, article.id);
        if (originalId && !existing) throw conflict('この記事は他の場所で削除または移動されました。');
        if (existing?.broken) throw new HttpError(422, `${existing.path} を解析できないため上書きできません。`);

        const next = await composeArticle(article, existing?.text ?? null);
        let dir = DIRS[article.state];
        const day = toJstInput(article.epoch).slice(0, 10);
        let path = article.state === 'published' ? `${dir}/${day}-${article.id}.md` : `${dir}/${article.id}.md`;
        // Keep the existing filename unless the state or publication day changes.
        if (existing && existing.path.startsWith(`${dir}/`)
          && (article.state !== 'published' || existing.epoch === null || toJstInput(existing.epoch).slice(0, 10) === day)) {
          path = existing.path;
        }
        const result = { id: article.id, path, state: article.state };

        if (existing) {
          const identical = next === existing.text && path === existing.path;
          // A retry after a lost response: what was asked for is already saved.
          if (identical) return { result: { ...result, sha: existing.sha } };
          if (!originalId) throw conflict(`記事ID「${article.id}」は既に使われています。`);
          if (existing.sha !== baseSha) throw conflict();
        }
        scheduleCheck(article, now());

        const known = categoryIds(categoryTree(snap.categoriesText));
        const unknown = article.categories.filter(c => !known.includes(c) && !list(existing?.front.categories).includes(c));
        if (unknown.length) throw new HttpError(400, `存在しないカテゴリーです: ${unknown.join(', ')}`);
        assertNoLiquid(article.body, existing ? splitDocument(existing.text).body : '');

        const taken = snap.articles.find(a => a.id !== article.id && a.permalink === article.permalink)
          || snap.pages.find(p => p.permalink === article.permalink);
        if (taken) throw conflict(`パーマリンク ${article.permalink} は ${taken.path} で使われています。`);
        if (existing && existing.state === 'published' && existing.permalink !== article.permalink && !confirmUrlChange) {
          throw new HttpError(409, `公開中のURLが ${existing.permalink} から変わります。古いURLは表示できなくなります。`, 'url_change');
        }
        if (snap.articles.some(a => a.path === path && a.id !== article.id)) throw conflict(`${path} は別の記事が使っています。`);

        const verb = existing ? 'Update' : 'Create';
        return {
          additions: [{ path, text: next }],
          deletions: existing && existing.path !== path ? [existing.path] : [],
          message: `CMS: ${verb} ${article.state} article ${article.id}`,
          result: { ...result, sha: await gitBlobSha(next) },
        };
      });
    },

    async deleteArticle(id, baseSha) {
      return transact(async snap => {
        const article = findArticle(snap, id);
        if (!article) return { result: { id } };
        if (article.sha !== baseSha) throw conflict();
        const found = await github.read(snap.oid, LANGUAGES.map(lang => ({ path: translationPath(lang, article.id) })));
        return {
          deletions: [article.path, ...Object.keys(found).filter(p => found[p])],
          message: `CMS: Delete article ${article.id}`,
          result: { id },
        };
      });
    },

    async uploadImage(data) {
      if (typeof data !== 'string' || data.length > 2_800_000) throw new HttpError(413, '画像は圧縮後2MB以下にしてください。');
      let bytes;
      try { bytes = fromBase64(data); } catch { throw new HttpError(400, '画像データが不正です。'); }
      if (bytes.length > 2 * 1024 * 1024) throw new HttpError(413, '画像は圧縮後2MB以下にしてください。');
      const ext = imageType(bytes);
      if (!ext) throw new HttpError(415, 'PNG・JPEG・WebP・GIF以外の画像は使えません。');
      const path = `assets/images/uploads/${(await sha256Hex(bytes)).slice(0, 20)}.${ext}`;
      return transact(async snap => {
        const found = await github.read(snap.oid, [{ path }]);
        if (found[path]) return { result: { path: `/${path}` } };
        return { additions: [{ path, bytes }], message: `CMS: Upload image ${path.split('/').pop()}`, result: { path: `/${path}` } };
      });
    },

    async listCategories() {
      return { categories: categoryTree((await current()).categoriesText) };
    },

    async addCategory({ id, en, ja }) {
      id = String(id || '').trim();
      en = String(en || '').trim();
      ja = String(ja || '').trim();
      if (!SLUG_RE.test(id) || id.length < 2 || id.length > 40) throw new HttpError(400, 'IDは英小文字・数字・ハイフン（2〜40文字）です。');
      if (!en || !ja || en.length > 60 || ja.length > 60) throw new HttpError(400, '英語名と日本語名を60文字以内で入力してください。');
      return transact(async snap => {
        if (categoryIds(categoryTree(snap.categoriesText)).includes(id)) throw conflict('同じカテゴリーIDが存在します。');
        const doc = YAML.parseDocument(snap.categoriesText || '[]');
        doc.contents.flow = false;
        doc.add(doc.createNode({ id, label: { en, ja }, children: [] }));
        return {
          additions: [{ path: CATEGORIES, text: doc.toString({ lineWidth: 0 }) }],
          message: `CMS: Add category ${id}`,
          result: { id },
        };
      });
    },

    async listPages() {
      return { pages: (await current()).pages.map(({ slug, title, permalink, sha }) => ({ slug, title, permalink, sha })) };
    },

    async getPage(slug) {
      const page = (await current()).pages.find(p => p.slug === slug);
      if (!page) throw new HttpError(404, 'ページが見つかりません。');
      return { slug, title: page.title, permalink: page.permalink, sha: page.sha, body: editorBody(splitDocument(page.text).body) };
    },

    async savePage(slug, { title, body, baseSha }) {
      if (!SLUG_RE.test(slug) || slug.length > 60 || ['admin', 'assets', 'posts', 'articles', 'feed', 'index'].includes(slug)) {
        throw new HttpError(400, 'そのページIDは使えません。');
      }
      title = String(title || '').trim();
      body = String(body || '').replace(/\r\n/g, '\n');
      if (!title || title.length > 160 || /[\r\n]/.test(title)) throw new HttpError(400, 'ページタイトルを160文字以内で入力してください。');
      if (!body.trim() || body.length > 200_000) throw new HttpError(400, '本文を入力してください。');
      return transact(async snap => {
        const page = snap.pages.find(p => p.slug === slug);
        const old = page ? splitDocument(page.text) : null;
        const doc = old ? parseFront(old.front) : new YAML.Document({ layout: 'default', title: '', permalink: `/${slug}/` });
        if (doc.get('title') !== title) doc.set('title', title);
        const sameBody = old && editorBody(old.body) === editorBody(body);
        const sameTitle = page && page.title === title;
        const text = sameBody && sameTitle ? page.text
          : `---\n${stringifyFront(doc)}\n---\n${sameBody ? old.body : `\n${editorBody(body)}\n`}`;
        if (page) {
          if (text === page.text) return { result: { slug, sha: page.sha } };
          if (page.sha !== baseSha) throw conflict();
        } else {
          if (baseSha) throw conflict('このページは他の場所で削除されました。');
          if (snap.articles.some(a => a.permalink === `/${slug}/`)) throw conflict('そのURLは記事で使われています。');
        }
        assertNoLiquid(body, old?.body || '');
        return {
          additions: [{ path: page?.path || `pages/${slug}.md`, text }],
          message: `CMS: ${page ? 'Update' : 'Create'} page ${slug}`,
          result: { slug, sha: await gitBlobSha(text) },
        };
      });
    },

    async getTranslation(id, lang) {
      if (!LANGUAGES.includes(lang)) throw new HttpError(400, '言語が不正です。');
      const snap = await current();
      const article = findArticle(snap, id);
      if (!article) throw new HttpError(404, '記事が見つかりません。');
      const sources = [`_translations/generated/${lang}/${article.id}.md`, `_translations/reference/${lang}/${article.id}.md`];
      const json = translationPath(lang, article.id);
      const found = await github.read(snap.oid, [json, ...sources].map(path => ({ path })));
      if (!found[json]) return { exists: false };
      const data = JSON.parse(blobText(found[json], json));
      const source = sources.map(p => found[p]?.text).find(Boolean);
      return {
        exists: true, sha: found[json].oid,
        title: data.title || '', description: data.description || '', imageAlt: data.imageAlt || '',
        body: editorBody(data.bodyMarkdown ?? (source ? splitDocument(source).body : '')),
        stale: data.sourceSha256 !== article.front.translation_source_sha256,
      };
    },

    async saveTranslation(id, lang, input) {
      if (!LANGUAGES.includes(lang)) throw new HttpError(400, '言語が不正です。');
      const title = String(input.title || '').trim();
      const description = String(input.description || '').trim();
      const imageAlt = String(input.imageAlt || '').trim();
      const body = editorBody(String(input.body || ''));
      if (!title || !body) throw new HttpError(400, '翻訳タイトルと本文を入力してください。');
      if (title.length > 160 || description.length > 300 || imageAlt.length > 200 || body.length > 200_000) {
        throw new HttpError(400, '翻訳が長すぎます。');
      }
      return transact(async snap => {
        const article = findArticle(snap, id);
        if (!article) throw new HttpError(404, '記事が見つかりません。');
        // Files under assets/ are public, so unpublished articles get none.
        if (article.state !== 'published') throw new HttpError(400, '翻訳は公開済みの記事にだけ追加できます。');
        if (article.sha !== input.articleSha) throw conflict();
        const path = translationPath(lang, article.id);
        const found = await github.read(snap.oid, [{ path }]);
        const old = found[path] ? JSON.parse(blobText(found[path], path)) : null;
        if (found[path] && found[path].oid !== input.baseSha) throw conflict('この翻訳は他の場所で更新されています。');

        const digest = await sourceDigest(article.text);
        const payload = {
          articleId: article.id, language: lang, translationVersion: Number(article.front.translation_version) || 1,
          translationProvider: 'AntiVirtual CMS', sourceSha256: digest, title, description, imageAlt,
          bodyMarkdown: body,
          bodyHtml: old?.bodyHtml && old.bodyMarkdown === body ? old.bodyHtml : renderTranslation(body),
        };
        const doc = parseFront(splitDocument(article.text).front);
        const files = { ...(article.front.translation_files || {}), [lang]: `/${path}` };
        doc.set('translation_files', doc.createNode(files));
        doc.set('translation_source_sha256', digest);
        const text = `---\n${stringifyFront(doc)}\n---\n${splitDocument(article.text).body}`;
        const json = `${JSON.stringify(payload)}\n`;
        return {
          additions: [{ path, text: json }, ...(text === article.text ? [] : [{ path: article.path, text }])],
          message: `CMS: Update ${lang} translation of ${article.id}`,
          result: { sha: await gitBlobSha(json), articleSha: await gitBlobSha(text) },
        };
      });
    },
  };
}

export async function gitBlobSha(text) {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map(b => b.toString(16).padStart(2, '0')).join('');
}

function imageType(b) {
  const at = (offset, ascii) => [...ascii].every((c, i) => b[offset + i] === c.charCodeAt(0));
  if (b[0] === 0x89 && at(1, 'PNG')) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (at(0, 'GIF87a') || at(0, 'GIF89a')) return 'gif';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
  return null;
}

const escapeHtml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const markdown = new Marked({
  renderer: { html: ({ text }) => escapeHtml(text) },
  walkTokens(token) {
    if ((token.type === 'link' || token.type === 'image') && /^\s*(javascript|data|vbscript):/i.test(token.href)) token.href = '#';
  },
});
export const renderTranslation = body => markdown.parse(body);
