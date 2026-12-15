(() => {
  const root = document.documentElement;
  let language = root.dataset.locale || 'en';
  const siteBase = new URL(root.dataset.siteBase || '/', location.href);
  const pageCatalog = () => new URL(`assets/i18n/${language}/catalog.json`, siteBase);

  // Legacy pages forward immediately and retain both query and fragment data.
  const legacy = document.querySelector('[data-legacy-target]');
  if (legacy) {
    const target = new URL(legacy.dataset.legacyTarget, location.href);
    target.search = location.search;
    target.hash = location.hash;
    location.replace(target.href);
    return;
  }

  const rtl = new Set(['ar', 'fa', 'he', 'ur']);

  function applyCatalog(catalog) {
    if (catalog.language !== language || !catalog.ui || !catalog.categories) throw new Error('Locale catalog identity or schema mismatch');
    root.lang = language;
    root.dir = catalog.direction || (rtl.has(language) ? 'rtl' : 'ltr');
    root.dataset.locale = language;

    document.querySelectorAll('[data-i18n]').forEach(node => {
      const value = catalog.ui[node.dataset.i18n];
      if (typeof value === 'string') node.textContent = value;
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(node => {
      const value = catalog.ui[node.dataset.i18nPlaceholder];
      if (typeof value === 'string') node.setAttribute('placeholder', value);
    });
    document.querySelectorAll('[data-i18n-aria-label]').forEach(node => {
      const value = catalog.ui[node.dataset.i18nAriaLabel];
      if (typeof value === 'string') node.setAttribute('aria-label', value);
    });
    document.querySelectorAll('[data-i18n-count]').forEach(node => {
      node.textContent = new Intl.NumberFormat(language).format(Number(node.dataset.i18nCount));
    });
    const siteTitle = document.querySelector('[data-site-title]');
    if (siteTitle && !document.querySelector('article[data-article-id]')) {
      siteTitle.textContent = `${catalog.ui.site_title || 'AntiVirtual Blog'} · AntiVirtual`;
    }
    const description = document.querySelector('[data-site-description]');
    if (description && catalog.ui.site_description) description.setAttribute('content', catalog.ui.site_description);

    document.querySelectorAll('[data-category-id]').forEach(node => {
      const label = catalog.categories[node.dataset.categoryId];
      if (label) node.textContent = label;
    });
    document.querySelectorAll('[data-date]').forEach(node => {
      const date = new Date(`${node.dataset.date}T00:00:00Z`);
      if (!Number.isNaN(date.valueOf())) {
        node.textContent = new Intl.DateTimeFormat(language, {
          year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC'
        }).format(date);
      }
    });
  }

  function translationUrl(node) {
    try {
      const translations = JSON.parse(node.dataset.translationMap || '{}');
      const path = translations[language];
      return typeof path === 'string' && path.startsWith('/assets/i18n/')
        ? new URL(path.slice(1), siteBase)
        : null;
    } catch (_) {
      return '';
    }
  }

  async function readTranslation(node) {
    const url = translationUrl(node);
    if (!url) return null;
    const translation = await fetchLocale(url);
    const expected = node.dataset.sourceSha256;
    if (translation.language !== language || translation.articleId !== node.dataset.articleId) return null;
    if (!expected || translation.sourceSha256 !== expected) return null;
    if (!translation.title || !translation.bodyHtml) return null;
    return translation;
  }

  function fetchLocale(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    return (async () => {
      try {
        const response = await fetch(url, { credentials: 'same-origin', signal: controller.signal });
        if (!response.ok) throw new Error(`Locale request failed: ${response.status} (${url.pathname})`);
        return await response.json();
      } finally {
        clearTimeout(timer);
      }
    })();
  }

  function loadGiscus() {
    for (const slot of document.querySelectorAll('[data-giscus="true"]')) {
      if (slot.dataset.loaded) continue;
      slot.dataset.loaded = 'true';
      const script = document.createElement('script');
      script.src = 'https://giscus.app/client.js';
      script.async = true;
      script.crossOrigin = 'anonymous';
      for (const key of ['repo', 'repoId', 'category', 'categoryId']) {
        const attribute = key.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
        if (slot.dataset[key]) script.setAttribute(`data-${attribute}`, slot.dataset[key]);
      }
      Object.assign(script.dataset, {
        mapping: 'specific', term: slot.dataset.term,
        strict: '1', reactionsEnabled: '1', emitMetadata: '0',
        inputPosition: 'top', theme: 'dark', lang: language, loading: 'lazy'
      });
      slot.append(script);
    }
  }

  function applyArticle(node, translation) {
    if (!translation) return;
    node.lang = language;
    node.dir = root.dir;
    const title = node.querySelector('[data-article-title]');
    const description = node.querySelector('[data-article-description]');
    const body = node.querySelector('[data-article-body]');
    if (title && translation.title) title.textContent = translation.title;
    if (description && translation.description) description.textContent = translation.description;
    if (body && translation.bodyHtml) body.innerHTML = translation.bodyHtml;
    const image = node.querySelector('[data-image-alt]');
    if (image && translation.imageAlt) image.alt = translation.imageAlt;
    const descriptionMeta = document.querySelector('[data-site-description]');
    if (descriptionMeta && translation.description) descriptionMeta.setAttribute('content', translation.description);
    if (translation.title) document.title = `${translation.title} · AntiVirtual`;
  }

  async function run() {
    try {
      if (language !== 'en') {
        const article = document.querySelector('article[data-article-id]');
        const nodes = article ? [article] : [...document.querySelectorAll('.entry[data-article-id]')];
        const catalogPromise = fetchLocale(pageCatalog());
        const translations = Promise.all(nodes.map(async node => {
          try {
            return await readTranslation(node);
          } catch (error) {
            console.warn('Article translation unavailable; showing English source content.', error);
            return null;
          }
        }));
        const [catalog, payloads] = await Promise.all([catalogPromise, translations]);
        applyCatalog(catalog);
        for (const [index, node] of nodes.entries()) {
          const translation = payloads[index];
          if (!translation) continue;
          if (node === article) {
            applyArticle(article, translation);
          } else {
            const title = node.querySelector('[data-article-title]');
            const description = node.querySelector('[data-article-description]');
            if (title && translation.title) title.textContent = translation.title;
            if (description && translation.description) description.textContent = translation.description;
          }
        }
      }
    } catch (error) {
      console.warn('Locale catalog unavailable; using English.', error);
      language = 'en';
      root.dataset.locale = 'en';
      root.lang = 'en';
      root.dir = 'ltr';
    } finally {
      root.classList.remove('locale-pending');
      document.dispatchEvent(new Event('blog:localized'));
      const comments = document.querySelector('[data-giscus="true"]');
      if (comments && 'IntersectionObserver' in window) {
        const observer = new IntersectionObserver(entries => {
          if (!entries.some(entry => entry.isIntersecting)) return;
          observer.disconnect();
          loadGiscus();
        }, { rootMargin: '300px' });
        observer.observe(comments);
      } else {
        loadGiscus();
      }
    }
  }

  run();
})();
