import test from 'node:test';
import assert from 'node:assert/strict';

function fixture() {
  const document = { createElement(tag) {
    return { tag, ownerDocument: document, children: [], textContent: '', append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; }, set innerHTML(value) { assert.fail(`不能执行教材 HTML：${value}`); }, set src(value) { assert.fail(`不能请求原图：${value}`); }, set href(value) { assert.fail(`不能链接原图：${value}`); } };
  } };
  return document.createElement('div');
}

async function renderer() {
  const { renderTextbookCards } = await import('../public/practice-view.js');
  assert.equal(typeof renderTextbookCards, 'function', '需要可测试的纯文本教材卡片');
  return renderTextbookCards;
}

const material = () => ({ title: 'Surprise!', pages: [{ id: 'image-1', url: '/private-image', excerpts: [{ text: "Dad is calling Mum.\nShe isn't answering.", cropped: false }, { text: 'People are dancing [right edge cropped]', cropped: true }] }] });
const descendants = element => [element, ...element.children.flatMap(descendants)];

test('每个教材片段独立成卡，按原顺序显示英文段落，不创建图片或链接', async () => {
  const render = await renderer();
  const container = fixture();
  const input = material();
  const original = structuredClone(input);
  render(container, input);
  assert.equal(container.children.length, 2);
  assert.ok(container.children.every(element => element.tag === 'article' && element.className === 'textbook-text-card'));
  const paragraphs = descendants(container.children[0]).filter(element => element.tag === 'p');
  assert.deepEqual(paragraphs.map(element => element.textContent), ['Dad is calling Mum.', "She isn't answering."]);
  assert.ok(paragraphs.every(element => element.lang === 'en'));
  assert.equal(container.children[0].children[0].textContent, 'Surprise! · 片段 1');
  assert.equal(container.children[1].children[0].textContent, 'Surprise! · 片段 2');
  assert.equal(descendants(container).some(element => ['img', 'a', 'iframe'].includes(element.tag)), false);
  assert.deepEqual(input, original);
});

test('教材卡片缺字保留省略号和说明，不自行补全正文', async () => {
  const render = await renderer();
  const container = fixture();
  render(container, material());
  const text = descendants(container.children[1]).filter(element => element.tag === 'p');
  assert.equal(text[0].textContent, 'People are dancing …');
  assert.match(text[1].textContent, /缺失内容没有补写/u);
  assert.equal(text[1].lang, 'zh-CN');
  const markerOnly = { title: 'Test', pages: [{ excerpts: [{ text: 'Hello [right edge cropped]' }] }] };
  render(container, markerOnly);
  assert.ok(descendants(container).some(element => /缺失内容没有补写/u.test(element.textContent)));
});

test('卡片将教材和标题中的 HTML 作为普通文本显示', async () => {
  const render = await renderer();
  const container = fixture();
  const text = '<img src=x onerror=bad()>Hello!';
  render(container, { title: '<script>bad()</script>', pages: [{ excerpts: [{ text, cropped: false }] }] });
  assert.ok(descendants(container).some(element => element.tag === 'p' && element.textContent === text));
  assert.equal(container.children[0].children[0].textContent, '<script>bad()</script> · 片段 1');
  assert.equal(descendants(container).some(element => ['script', 'img'].includes(element.tag)), false);
});

test('材料格式错误或为空时不覆盖已经显示的卡片', async () => {
  const render = await renderer();
  const container = fixture();
  render(container, material());
  const previous = container.children;
  const invalid = [null, {}, { pages: [] }, { pages: [null] }, { pages: [{ excerpts: [] }] }, { pages: [{ excerpts: [{ text: '   ' }] }] }, { pages: [{ excerpts: [{ text: 42 }] }] }, { pages: [{ excerpts: [{ text: 'x'.repeat(4001) }] }] }, { pages: Array.from({ length: 11 }, () => ({ excerpts: [{ text: 'Hello!' }] })) }, { pages: [{ excerpts: Array.from({ length: 51 }, () => ({ text: 'Hello!' })) }] }, { pages: [{ excerpts: [{ text: 'Hello!' }, null] }] }];
  for (const input of invalid) {
    assert.throws(() => render(container, input));
    assert.equal(container.children, previous);
  }
});

test('文本材料无须原图地址，多页片段顺序不变，空行不生成空段落', async () => {
  const render = await renderer();
  const container = fixture();
  render(container, { pages: [{ excerpts: [{ text: '\nHello!\r\n\r\nHow are you?\n' }] }, { excerpts: [{ text: 'Come home!' }] }] });
  assert.deepEqual(descendants(container).filter(element => element.tag === 'p').map(element => element.textContent), ['Hello!', 'How are you?', 'Come home!']);
  assert.equal(container.children[0].children[0].textContent, '课本片段 · 片段 1');
});
