(() => {
  const search = document.querySelector('#search');
  const entries = [...document.querySelectorAll('#articles .entry')];
  const empty = document.querySelector('#no-results');
  if (!search || !entries.length) return;

  const params = new URLSearchParams(location.search);
  let selected = params.get('category') || '';
  const links = [...document.querySelectorAll('.category-link')];
  const children = new Map(links.map(link => [link.dataset.category || '', JSON.parse(link.dataset.categoryChildren || '[]')]));
  const render = () => {
    const query = search.value.trim().toLocaleLowerCase();
    let visible = 0;
    for (const entry of entries) {
      const categories = JSON.parse(entry.dataset.categories || '[]');
      const selectedIds = [selected, ...(children.get(selected) || [])];
      const matches = (!selected || selectedIds.some(id => categories.includes(id))) && (!query || entry.textContent.toLocaleLowerCase().includes(query));
      entry.hidden = !matches;
      if (matches) visible++;
    }
    if (empty) empty.hidden = visible !== 0;
    for (const link of links) {
      const active = (link.dataset.category || '') === selected;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  };

  for (const link of links) {
    link.addEventListener('click', event => {
      event.preventDefault();
      selected = link.dataset.category || '';
      const next = new URL(location.href);
      if (selected) next.searchParams.set('category', selected);
      else next.searchParams.delete('category');
      history.pushState({}, '', next);
      render();
    });
  }
  window.addEventListener('popstate', () => {
    selected = new URLSearchParams(location.search).get('category') || '';
    render();
  });
  search.addEventListener('input', render);
  document.addEventListener('blog:localized', render);
  render();
})();
