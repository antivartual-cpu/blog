(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const config = window.CMS_CONFIG || {};
  const LANGUAGES = { ja: '日本語', ko: '한국어', 'zh-Hans': '简体中文', 'zh-Hant': '繁體中文', de: 'Deutsch', fr: 'Français', es: 'Español', it: 'Italiano', pt: 'Português', ru: 'Русский', uk: 'Українська', pl: 'Polski', nl: 'Nederlands', tr: 'Türkçe', ar: 'العربية', hi: 'हिन्दी', th: 'ไทย', vi: 'Tiếng Việt', id: 'Bahasa Indonesia' };
  const STATE_LABEL = { published: '公開', draft: '下書き', scheduled: '予約' };
  const siteBase = new URL('../', location.href);

  if (window.top !== window.self) { document.body.textContent = 'この画面は埋め込み表示できません。'; return; }

  let session = sessionStorage.getItem('av-session') || '';
  let articles = [];
  let categories = [];
  let filter = 'all';
  let editing = null; // { originalId, sha, saved, state }
  let page = null; // { slug, sha, isNew }
  let translationSha = null;
  let idTouched = false;
  let permalinkTouched = false;
  let busy = false;
  const localImages = new Map(); // site path -> object URL, until deployed

  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };

  function notify(message, isError = false) {
    const notice = $('notice');
    notice.hidden = !message;
    notice.textContent = message || '';
    notice.classList.toggle('error', isError);
    notice.setAttribute('role', isError ? 'alert' : 'status');
  }

  function show(view) {
    for (const name of ['setup', 'login', 'list', 'editor', 'pages', 'categories']) $(`view-${name}`).hidden = name !== view;
    $('nav').hidden = view === 'login' || view === 'setup';
    window.scrollTo(0, 0);
  }

  // --- API -------------------------------------------------------------------
  class ApiError extends Error {
    constructor(message, status, code) { super(message); this.status = status; this.code = code; }
  }

  async function api(path, { method = 'GET', body } = {}) {
    let response;
    try {
      response = await fetch(config.apiUrl + path, {
        method,
        credentials: 'omit',
        headers: {
          ...(session ? { Authorization: `Bearer ${session}` } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(45000),
      });
    } catch {
      throw new ApiError('通信に失敗しました。編集内容はこの画面に残っています。接続を確認して、もう一度操作してください。', 0, 'network');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (data.code === 'session_expired') signOut('ログインの有効期限が切れました。編集中の内容はこの端末に保存されています。');
      throw new ApiError(data.error || `エラー (${response.status})`, response.status, data.code);
    }
    return data;
  }

  /** Run one user action at a time and report its failure. */
  async function run(task) {
    if (busy) return;
    busy = true;
    const buttons = [...document.querySelectorAll('button')];
    buttons.forEach(b => { b.disabled = true; });
    try {
      await task();
    } catch (error) {
      notify(error.message, true);
    } finally {
      busy = false;
      buttons.forEach(b => { b.disabled = false; });
    }
  }

  // --- sign in / out ---------------------------------------------------------
  const base64Url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  async function startLogin() {
    const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    sessionStorage.setItem('av-verifier', verifier);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    location.assign(`${config.apiUrl}/auth/login?challenge=${base64Url(digest)}`);
  }

  function signOut(message) {
    writeBackup();
    session = '';
    editing = null;
    sessionStorage.removeItem('av-session');
    $('final-dialog').close();
    show('login');
    notify(message || '', Boolean(message));
  }

  const LOGIN_ERRORS = {
    forbidden: 'このGitHubアカウントには管理権限がありません。',
    state: 'ログインの確認に失敗しました。もう一度お試しください。',
    denied: 'ログインがキャンセルされました。',
    oauth: 'GitHubの認証に失敗しました。',
  };

  async function boot() {
    if (!config.apiUrl) return show('setup');
    const hash = new URLSearchParams(location.hash.slice(1));
    if (location.hash) history.replaceState(null, '', location.pathname);
    if (hash.has('error')) {
      signOut(LOGIN_ERRORS[hash.get('error')] || 'ログインに失敗しました。');
      return;
    }
    try {
      if (hash.has('code')) {
        const verifier = sessionStorage.getItem('av-verifier') || '';
        sessionStorage.removeItem('av-verifier');
        session = '';
        const result = await api('/auth/exchange', { method: 'POST', body: { code: hash.get('code'), verifier } });
        session = result.token;
        sessionStorage.setItem('av-session', session);
      }
      if (!session) return show('login');
      await openList();
    } catch (error) {
      signOut(error.message);
    }
  }

  // --- dashboard -------------------------------------------------------------
  async function openList() {
    show('list');
    const result = await api('/api/articles');
    articles = result.articles;
    for (const state of ['published', 'draft', 'scheduled']) $(`count-${state}`).textContent = articles.filter(a => a.state === state).length;
    $('count-all').textContent = articles.length;
    renderList();
    if (result.duplicates.length) notify(`記事IDが重複しています: ${result.duplicates.join(', ')}`, true);
    showDeployment();
  }

  async function showDeployment() {
    const target = $('deploy');
    try {
      const { run: latest } = await api('/api/deployment');
      if (!latest) { target.textContent = ''; return; }
      const failed = latest.status === 'completed' && latest.conclusion !== 'success';
      const label = latest.status !== 'completed' ? '実行中' : failed ? '失敗（サイトは前回の内容のままです）' : '成功';
      target.classList.toggle('failed', failed);
      target.replaceChildren(`直近のサイト反映: ${label} `, el('a', { href: latest.url, target: '_blank', rel: 'noopener', textContent: 'ログ' }));
    } catch { target.textContent = ''; }
  }

  function renderList() {
    const query = $('search').value.trim().toLocaleLowerCase();
    const rows = articles
      .filter(a => filter === 'all' || a.state === filter)
      .filter(a => !query || [a.title, a.id, ...a.tags].join(' ').toLocaleLowerCase().includes(query))
      .map(a => {
        const edit = () => run(() => openEditor(a.id));
        const info = el('div', { className: 'info' },
          el('strong', {}, el('button', { type: 'button', className: 'title-link', textContent: a.title, onclick: edit })),
          el('small', { textContent: `${a.date.replace('T', ' ')} ・ ${a.categories.join(', ') || 'カテゴリーなし'} ・ ${a.permalink}${a.broken ? ' ・ 解析エラー' : ''}` }));
        const item = el('li', {}, info, el('span', { className: 'badge', textContent: STATE_LABEL[a.state] }));
        if (a.state === 'published') {
          item.append(el('a', { href: new URL(a.permalink.slice(1), siteBase).href, target: '_blank', rel: 'noopener', textContent: '表示' }));
        }
        item.append(el('button', { type: 'button', textContent: '編集', onclick: edit }));
        return item;
      });
    $('articles').replaceChildren(...(rows.length ? rows : [el('li', { textContent: '該当する記事はありません。' })]));
  }

  // --- editor ----------------------------------------------------------------
  const FIELDS = ['title', 'date', 'lang', 'id', 'permalink', 'description', 'image', 'imageAlt', 'body'];
  const nowJst = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16);
  const backupKey = () => `av-backup:${editing.originalId || 'new'}`;
  let coverSize = { width: 0, height: 0, path: '' };

  function readForm() {
    const fields = Object.fromEntries(FIELDS.map(name => [name, $(`f-${name}`).value]));
    fields.tags = $('f-tags').value.split(/[,、]/).map(t => t.trim()).filter(Boolean);
    fields.categories = [...$('f-categories').querySelectorAll('input:checked')].map(i => i.value);
    const sized = fields.image === coverSize.path;
    fields.imageWidth = sized ? coverSize.width : 0;
    fields.imageHeight = sized ? coverSize.height : 0;
    return fields;
  }

  function writeForm(fields) {
    for (const name of FIELDS) $(`f-${name}`).value = fields[name] ?? '';
    $('f-tags').value = (fields.tags || []).join(', ');
    coverSize = { width: fields.imageWidth || 0, height: fields.imageHeight || 0, path: fields.image || '' };
    const known = flatCategories().map(c => c.id);
    const all = [...flatCategories(), ...(fields.categories || []).filter(id => !known.includes(id)).map(id => ({ id, en: id, ja: id }))];
    $('f-categories').replaceChildren(...all.map(c => el('label', {},
      el('input', { type: 'checkbox', value: c.id, checked: (fields.categories || []).includes(c.id) }),
      `${c.ja} (${c.en})`)));
    updateCover();
    renderLive();
  }

  const flatCategories = (tree = categories) => tree.flatMap(c => [c, ...flatCategories(c.children || [])]);
  const isDirty = () => editing && JSON.stringify(readForm()) !== editing.saved;

  function updateButtons() {
    const state = editing.state;
    $('editor-state').textContent = state ? STATE_LABEL[state] : '';
    $('editor-heading').textContent = editing.originalId ? '記事を編集' : '新規記事';
    $('save-published').textContent = state === 'published' ? '更新を公開' : '公開';
    $('save-draft').textContent = state === 'published' ? '下書きに戻す' : '下書き保存';
    $('save-scheduled').hidden = state === 'published';
    $('delete').hidden = !editing.originalId;
    $('f-id').readOnly = Boolean(editing.originalId);
    $('translations').hidden = state !== 'published';
  }

  async function openEditor(id) {
    notify('');
    categories = (await api('/api/categories')).categories;
    let fields;
    let translated = [];
    if (id) {
      const article = await api(`/api/articles/${encodeURIComponent(id)}`);
      fields = article.fields;
      translated = article.translations;
      editing = { originalId: id, sha: article.sha, state: article.state };
      idTouched = permalinkTouched = true;
    } else {
      fields = { date: nowJst(), lang: 'en', categories: [], tags: [] };
      editing = { originalId: null, sha: null, state: null };
      idTouched = permalinkTouched = false;
    }
    writeForm(fields);
    editing.saved = JSON.stringify(readForm());
    setTab('write');
    $('meta').open = !id;
    updateButtons();
    resetTranslation(translated);
    $('restore').hidden = true;
    const backup = readBackup();
    if (backup && JSON.stringify(backup.fields) !== editing.saved) $('restore').hidden = false;
    show('editor');
  }

  const readBackup = () => {
    try { return JSON.parse(localStorage.getItem(backupKey())); } catch { return null; }
  };
  let backupTimer;
  function scheduleBackup() {
    clearTimeout(backupTimer);
    backupTimer = setTimeout(writeBackup, 400);
  }
  function writeBackup() {
    // Never overwrite a not-yet-restored backup.
    if (!editing || !$('restore').hidden || !isDirty()) return;
    try {
      localStorage.setItem(backupKey(), JSON.stringify({ fields: readForm(), sha: editing.sha }));
    } catch { notify('この端末への一時保存ができません。こまめに下書き保存してください。', true); }
  }
  function dropBackup() {
    clearTimeout(backupTimer);
    localStorage.removeItem(backupKey());
  }

  async function save(state) {
    const fields = { ...readForm(), state };
    if (!fields.date) fields.date = $('f-date').value = nowJst();
    if (!fields.id) return notify('タイトルまたは記事IDを入力してください。', true);
    const wasPublished = editing.state === 'published';
    if (state === 'published' && !confirm(wasPublished ? '公開中の記事を更新しますか？' : 'この記事を公開しますか？')) return;
    if (state === 'scheduled' && !confirm(`${fields.date.replace('T', ' ')}（日本時間）に公開する予約をしますか？`)) return;
    if (state === 'draft' && wasPublished && !confirm('公開を取り下げて下書きに戻しますか？サイトから記事が消えます。')) return;

    const { originalId, sha } = editing;
    const send = confirmUrlChange => api(originalId ? `/api/articles/${encodeURIComponent(originalId)}` : '/api/articles', {
      method: originalId ? 'PUT' : 'POST',
      body: { fields, baseSha: sha, confirmUrlChange },
    });
    notify('保存しています…');
    let result;
    try {
      result = await send(false);
    } catch (error) {
      writeBackup();
      if (error.code !== 'url_change') throw error;
      if (!confirm(`${error.message}\nURLを変更して保存しますか？`)) return notify('保存を中止しました。');
      result = await send(true);
    }
    dropBackup();
    editing = { originalId: result.id, sha: result.sha, state: result.state };
    idTouched = permalinkTouched = true;
    editing.saved = JSON.stringify(readForm());
    $('restore').hidden = true;
    updateButtons();
    const done = { published: '公開しました', draft: '下書きを保存しました', scheduled: '予約しました' }[result.state];
    notify(`${done}。${result.unchanged ? '（変更はありません）' : result.state === 'draft' && !wasPublished ? '' : 'サイトへの反映には数分かかります。'}`);
  }

  async function remove() {
    if (!confirm(`「${$('f-title').value}」を削除しますか？翻訳も削除されます。この操作は画面からは元に戻せません。`)) return;
    await api(`/api/articles/${encodeURIComponent(editing.originalId)}`, { method: 'DELETE', body: { baseSha: editing.sha } });
    dropBackup();
    editing = null;
    await openList();
    notify('削除しました。サイトへの反映には数分かかります。');
  }

  // --- markdown preview ------------------------------------------------------
  function previewSource(src) {
    const path = src.replace(/^\/blog(?=\/)/, '');
    if (!path.startsWith('/assets/')) return src;
    return localImages.get(path) || (config.rawBase ? config.rawBase + path : new URL(path.slice(1), siteBase).href);
  }

  function renderMarkdown(text) {
    const clean = DOMPurify.sanitize(marked.parse(text || ''), { FORBID_TAGS: ['style', 'form', 'input', 'button'], FORBID_ATTR: ['style'] });
    const holder = document.createElement('template');
    holder.innerHTML = clean;
    for (const image of holder.content.querySelectorAll('img[src]')) image.setAttribute('src', previewSource(image.getAttribute('src')));
    for (const link of holder.content.querySelectorAll('a[href]')) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
    return holder.innerHTML;
  }

  let liveTimer;
  function renderLive() { $('live').innerHTML = renderMarkdown($('f-body').value); }

  function updateCover() {
    const path = $('f-image').value.trim();
    $('cover-preview').hidden = !path;
    if (path) $('cover-preview').src = previewSource(path);
    else $('cover-preview').removeAttribute('src');
  }

  function finalPreview() {
    const fields = readForm();
    const doc = document.implementation.createHTMLDocument(fields.title);
    doc.documentElement.lang = fields.lang;
    doc.head.append(
      el('meta', { httpEquiv: 'content-type', content: 'text/html; charset=utf-8' }),
      el('meta', { name: 'viewport', content: 'width=device-width, initial-scale=1' }),
      el('link', { rel: 'stylesheet', href: new URL('assets/css/site.css', siteBase).href }));
    const labels = flatCategories().filter(c => fields.categories.includes(c.id)).map(c => c.en).join(' / ');
    const header = el('header', { className: 'posthead' },
      el('p', { className: 'meta', textContent: `${fields.date.slice(0, 10).replace(/-/g, '.')} / ${labels}` }),
      el('h1', { textContent: fields.title }));
    if (fields.description) header.append(el('p', { className: 'muted', textContent: fields.description }));
    const article = el('article', { className: 'post' }, header);
    if (fields.image) article.append(el('img', { className: 'cover', src: previewSource(fields.image), alt: fields.imageAlt || fields.title }));
    const body = el('div', { className: 'prose' });
    body.innerHTML = renderMarkdown(fields.body);
    article.append(body);
    doc.body.append(el('main', { className: 'wrap' }, article));
    $('final-frame').srcdoc = `<!doctype html>${doc.documentElement.outerHTML}`;
    notify('');
    $('final-dialog').showModal();
  }

  function setTab(tab) {
    $('panes').dataset.tab = tab;
    $('tab-write').setAttribute('aria-pressed', String(tab === 'write'));
    $('tab-preview').setAttribute('aria-pressed', String(tab === 'preview'));
    if (tab === 'preview') renderLive();
  }

  function insert(before, after = '', placeholder = '') {
    const area = $('f-body');
    const { selectionStart: start, selectionEnd: end } = area;
    const selected = area.value.slice(start, end) || placeholder;
    area.setRangeText(before + selected + after, start, end, 'end');
    area.setSelectionRange(start + before.length, start + before.length + selected.length);
    area.focus();
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const MARKDOWN = {
    bold: () => insert('**', '**', '太字'),
    italic: () => insert('*', '*', '斜体'),
    heading: () => insert('\n## ', '\n', '見出し'),
    link: () => insert('[', '](https://)', 'リンク文字'),
    quote: () => insert('\n> ', '\n', '引用'),
    list: () => insert('\n- ', '\n', '項目'),
    code: () => insert('\n```\n', '\n```\n', 'code'),
  };

  // --- images ----------------------------------------------------------------
  async function prepareImage(file) {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error('PNG・JPEG・WebP・GIFの画像を選んでください。');
    if (file.size > 25 * 1024 * 1024) throw new Error('元の画像は25MB以下にしてください。');
    const bitmap = await createImageBitmap(file).catch(() => { throw new Error('画像を読み込めません。'); });
    let { width, height } = bitmap;
    let blob = file;
    // GIFs are sent as they are to keep animation. Everything else is scaled
    // and re-encoded, which also drops EXIF data such as the GPS position.
    if (file.type !== 'image/gif') {
      const scale = Math.min(1, 1600 / Math.max(width, height));
      width = Math.round(width * scale);
      height = Math.round(height * scale);
      const canvas = el('canvas', { width, height });
      canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
      const encode = type => new Promise(resolve => canvas.toBlob(resolve, type, 0.85));
      blob = await encode('image/webp');
      if (!blob || blob.type !== 'image/webp') blob = await encode(file.type === 'image/png' ? 'image/png' : 'image/jpeg');
    }
    if (blob.size > 2 * 1024 * 1024) throw new Error('圧縮しても2MBを超えます。小さい画像を使ってください。');
    return { blob, width, height };
  }

  async function upload(file) {
    notify('画像をアップロードしています…');
    const { blob, width, height } = await prepareImage(file);
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(new Error('画像を読み込めません。'));
      reader.readAsDataURL(blob);
    });
    const { path } = await api('/api/images', { method: 'POST', body: { data } });
    localImages.set(path, URL.createObjectURL(blob));
    notify('画像をアップロードしました。記事を保存すると本文に反映されます。');
    return { path, width, height, name: file.name.replace(/\.[^.]+$/, '').replace(/[\[\]\n]/g, ' ') };
  }

  async function addBodyImage(file) {
    const image = await upload(file);
    insert(`\n![`, `](/blog${image.path})\n`, image.name);
    renderLive();
  }

  async function addCover(file) {
    const image = await upload(file);
    $('f-image').value = image.path;
    coverSize = image;
    updateCover();
    scheduleBackup();
  }

  // --- translations ----------------------------------------------------------
  let translated = [];
  function resetTranslation(existing) {
    translated = existing;
    translationSha = null;
    $('translations').open = false;
    $('t-lang').replaceChildren(el('option', { value: '', textContent: '言語を選択' }),
      ...Object.entries(LANGUAGES).map(([value, label]) => el('option', { value, textContent: existing.includes(value) ? `${label}（翻訳あり）` : label })));
    for (const name of ['title', 'description', 'imageAlt', 'body']) $(`t-${name}`).value = '';
    $('translation-note').textContent = '翻訳は公開中の記事に追加できます。原文を変更すると、古い翻訳は自動的に非表示になります。';
  }

  async function loadTranslation() {
    const lang = $('t-lang').value;
    for (const name of ['title', 'description', 'imageAlt', 'body']) $(`t-${name}`).value = '';
    translationSha = null;
    if (!lang || !editing) return;
    const data = await api(`/api/translations/${encodeURIComponent(editing.originalId)}/${lang}`);
    if (!data.exists) { $('translation-note').textContent = 'この言語の翻訳はまだありません。'; return; }
    translationSha = data.sha;
    for (const name of ['title', 'description', 'imageAlt', 'body']) $(`t-${name}`).value = data[name];
    $('translation-note').textContent = data.stale
      ? '原文が更新されたため、この翻訳は現在非表示です。見直して保存すると再表示されます。'
      : '現在公開されている翻訳です。';
  }

  async function saveTranslation() {
    const lang = $('t-lang').value;
    if (!lang) return notify('翻訳の言語を選んでください。', true);
    if (isDirty()) return notify('先に原文の記事を更新してください。', true);
    const body = Object.fromEntries(['title', 'description', 'imageAlt', 'body'].map(n => [n, $(`t-${n}`).value]));
    const result = await api(`/api/translations/${encodeURIComponent(editing.originalId)}/${lang}`, {
      method: 'PUT', body: { ...body, baseSha: translationSha, articleSha: editing.sha },
    });
    translationSha = result.sha;
    if (result.articleSha) editing.sha = result.articleSha;
    $('translation-note').textContent = '現在公開されている翻訳です。';
    notify(`${LANGUAGES[lang]}の翻訳を保存しました。`);
  }

  // --- pages & categories ----------------------------------------------------
  async function openPages() {
    show('pages');
    $('page-form').hidden = true;
    const { pages } = await api('/api/pages');
    $('pages').replaceChildren(...pages.map(p => el('li', {},
      el('div', { className: 'info' }, el('strong', { textContent: p.title }), el('small', { textContent: p.permalink })),
      el('button', { type: 'button', textContent: '編集', onclick: () => run(() => editPage(p.slug)) }))));
  }

  async function editPage(slug) {
    const data = slug ? await api(`/api/pages/${slug}`) : { slug: '', title: '', body: '', sha: null };
    page = { slug: data.slug, sha: data.sha };
    $('p-slug').value = data.slug;
    $('p-slug').readOnly = Boolean(slug);
    $('p-title').value = data.title;
    $('p-body').value = data.body;
    page.saved = pageValue();
    $('page-form').hidden = false;
    $('page-form').scrollIntoView();
  }
  const pageValue = () => JSON.stringify([$('p-title').value, $('p-body').value]);

  async function savePage() {
    const slug = $('p-slug').value.trim();
    if (!slug) return notify('ページIDを入力してください。', true);
    if (!confirm('このページを保存して公開しますか？')) return;
    const result = await api(`/api/pages/${encodeURIComponent(slug)}`, {
      method: 'PUT', body: { title: $('p-title').value, body: $('p-body').value, baseSha: page.sha },
    });
    page = { slug, sha: result.sha, saved: pageValue() };
    await openPages();
    notify('ページを保存しました。サイトへの反映には数分かかります。');
  }

  async function openCategories() {
    show('categories');
    categories = (await api('/api/categories')).categories;
    const rows = (tree, depth) => tree.flatMap(c => [
      el('li', { textContent: `${'└ '.repeat(depth)}${c.id} — ${c.ja} / ${c.en}` }), ...rows(c.children || [], depth + 1)]);
    $('categories').replaceChildren(...rows(categories, 0));
  }

  async function addCategory() {
    await api('/api/categories', { method: 'POST', body: { id: $('c-id').value, en: $('c-en').value, ja: $('c-ja').value } });
    $('category-form').reset();
    await openCategories();
    notify('カテゴリーを追加しました。');
  }

  // --- wiring ----------------------------------------------------------------
  const unsaved = () => (!$('view-editor').hidden && isDirty())
    || (!$('view-pages').hidden && !$('page-form').hidden && page && pageValue() !== page.saved);
  const leave = next => {
    if (unsaved() && !confirm('保存していない変更があります。移動しますか？')) return;
    writeBackup();
    notify('');
    run(next);
  };

  $('login').onclick = () => run(startLogin);
  $('logout').onclick = () => leave(async () => {
    await api('/api/logout', { method: 'POST' }).catch(() => {});
    for (const key of Object.keys(localStorage)) if (key.startsWith('av-backup:')) localStorage.removeItem(key);
    signOut('');
  });
  const views = { list: openList, pages: openPages, categories: openCategories };
  for (const button of document.querySelectorAll('[data-nav]')) button.onclick = () => leave(views[button.dataset.nav]);
  $('back').onclick = () => leave(openList);
  $('new-article').onclick = () => run(() => openEditor(null));
  $('search').oninput = renderList;
  for (const button of document.querySelectorAll('[data-filter]')) {
    button.onclick = () => {
      filter = button.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
      renderList();
    };
  }

  $('article-form').addEventListener('submit', event => event.preventDefault());
  $('article-form').addEventListener('input', event => {
    if (event.target.type === 'file') return;
    if (event.target.id === 'f-id') idTouched = true;
    if (event.target.id === 'f-permalink') permalinkTouched = true;
    if (!editing.originalId) {
      if (event.target.id === 'f-title' && !idTouched) {
        const slug = $('f-title').value.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-$/, '');
        // Titles without enough Latin letters get a date-based ID.
        $('f-id').value = slug.length >= 3 ? slug : `post-${$('f-date').value.replace(/\D/g, '')}`;
      }
      if (!permalinkTouched) $('f-permalink').value = $('f-id').value ? `/posts/${$('f-id').value}/` : '';
    }
    if (event.target.id === 'f-image') updateCover();
    if (event.target.id === 'f-body') { clearTimeout(liveTimer); liveTimer = setTimeout(renderLive, 150); }
    scheduleBackup();
  });
  $('restore-yes').onclick = () => {
    const backup = readBackup();
    $('restore').hidden = true;
    if (!backup) return;
    writeForm(backup.fields);
    // Keep the version the backup was based on, so a newer one is not overwritten.
    if (editing.originalId) editing.sha = backup.sha;
    idTouched = permalinkTouched = true;
  };
  $('restore-no').onclick = () => { dropBackup(); $('restore').hidden = true; };

  for (const state of ['draft', 'scheduled', 'published']) $(`save-${state}`).onclick = () => run(() => save(state));
  $('delete').onclick = () => run(remove);
  $('final').onclick = finalPreview;
  $('final-close').onclick = () => $('final-dialog').close();
  $('tab-write').onclick = () => setTab('write');
  $('tab-preview').onclick = () => setTab('preview');
  for (const button of document.querySelectorAll('[data-md]')) button.onclick = () => MARKDOWN[button.dataset.md]();
  for (const [id, handler] of [['body-file', addBodyImage], ['cover-file', addCover]]) {
    $(id).onchange = event => {
      const file = event.target.files[0];
      event.target.value = '';
      if (file) run(() => handler(file));
    };
  }
  const imageFrom = list => [...(list || [])].find(f => f.type.startsWith('image/'));
  $('f-body').addEventListener('paste', event => {
    const file = imageFrom(event.clipboardData?.files);
    if (file) { event.preventDefault(); run(() => addBodyImage(file)); }
  });
  $('f-body').addEventListener('dragover', event => event.preventDefault());
  $('f-body').addEventListener('drop', event => {
    const file = imageFrom(event.dataTransfer?.files);
    if (file) { event.preventDefault(); run(() => addBodyImage(file)); }
  });

  $('t-lang').onchange = () => run(loadTranslation);
  $('t-save').onclick = () => run(saveTranslation);
  $('new-page').onclick = () => run(() => editPage(null));
  $('p-cancel').onclick = () => { if (pageValue() === page.saved || confirm('変更を破棄しますか？')) $('page-form').hidden = true; };
  $('p-save').onclick = () => run(savePage);
  $('c-add').onclick = () => run(addCategory);
  for (const form of [$('page-form'), $('category-form')]) form.addEventListener('submit', event => event.preventDefault());

  window.addEventListener('beforeunload', event => {
    if (unsaved()) { writeBackup(); event.preventDefault(); event.returnValue = ''; }
  });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

  marked.setOptions({ gfm: true });
  boot();
})();
