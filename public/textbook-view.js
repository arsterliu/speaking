export function renderTextbookCards(container, material) {
  if (!Array.isArray(material?.pages) || !material.pages.length || material.pages.length > 10) throw new Error('missing textbook fragments');
  const excerpts = material.pages.flatMap(page => {
    if (!Array.isArray(page?.excerpts) || !page.excerpts.length) throw new Error('missing textbook fragments');
    return page.excerpts;
  });
  if (excerpts.length > 50 || excerpts.some(excerpt => typeof excerpt?.text !== 'string' || !excerpt.text.trim() || excerpt.text.length > 4000)) throw new Error('invalid textbook fragments');
  const document = container.ownerDocument;
  const title = typeof material.title === 'string' && material.title.trim() ? material.title.trim().slice(0, 100) : '课本片段';
  const cards = excerpts.map((excerpt, index) => {
    const card = document.createElement('article');
    card.className = 'textbook-text-card';
    const heading = document.createElement('h4');
    heading.className = 'textbook-card-title';
    heading.textContent = `${title} · 片段 ${index + 1}`;
    const copy = document.createElement('div');
    copy.className = 'textbook-card-copy';
    for (const line of excerpt.text.replaceAll('[right edge cropped]', '…').split(/\r?\n/u).map(line => line.trim()).filter(Boolean)) {
      const paragraph = document.createElement('p');
      paragraph.lang = 'en';
      paragraph.textContent = line;
      copy.append(paragraph);
    }
    card.append(heading, copy);
    if (excerpt.cropped || excerpt.text.includes('[right edge cropped]')) {
      const note = document.createElement('p');
      note.className = 'textbook-card-note';
      note.lang = 'zh-CN';
      note.textContent = '原教材片段有缺字，缺失内容没有补写。';
      card.append(note);
    }
    return card;
  });
  container.replaceChildren(...cards);
}
