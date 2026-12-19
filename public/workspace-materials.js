import {workspacePage,navigateWorkspace,replaceWorkspace,replaceWorkspaceState} from './workspace-routes.js';
import { createDesignHelpers } from './workspace-design.js';
import {usageHelp} from './workspace-help.js';

export function parseMaterialPageRange(value, count, maximum = 20) {
  const result = new Set();
  for (const part of value.split(/[,，\s]+/u).filter(Boolean)) {
    const match = /^(\d+)(?:[-—](\d+))?$/u.exec(part);
    if (!match) throw new Error('请输入页码，例如 1-3, 5。');
    const start = Number(match[1]), end = Number(match[2] ?? match[1]);
    if (start < 1 || end < start || end > count || end - start >= maximum) throw new Error(`请选择 1—${count} 范围内的页码，本次最多 ${maximum} 页。`);
    for (let n = start; n <= end; n++) result.add(n);
  }
  if (!result.size || result.size > maximum) throw new Error(`每次请选择 1—${maximum} 页。`);
  return [...result].sort((a, b) => a - b);
}

export function courseMaterialState(source) {
  const processing = ['queued', 'running'].includes(source.job?.status);
  const missing = source.files?.some(file => !file.uploaded) ?? false;
  const usable = (source.pages ?? []).filter(page => page.state === 'ready' && !page.excluded && !Object.hasOwn(page, 'candidateText')).length;
  const allowed = source.writable && source.state === 'active' && source.allowAdapt;
  const ready = Boolean(allowed && usable && !processing && !missing);
  const excluded = source.pages?.filter(page => page.excluded).length ?? 0;
  const partial = usable < (source.pageCount ?? 0) - excluded;
  let message = `${partial ? '材料部分就绪' : '材料已就绪'} · ${usable} 页可用${excluded ? ` · ${excluded} 页已排除` : ''}${partial ? '，未就绪页不参与分析。' : ''}`;
  if (!allowed) message = '这份材料当前不能用于课程制作，请重新选择材料。';
  else if (missing) message = '原件尚未上传完整，请前往材料管理补传。';
  else if (processing) message = `材料正在整理${source.job.progress?.total ? ` · 已处理 ${source.job.progress.completed} / ${source.job.progress.total} 页` : ''}。可以先填写课程信息，就绪后再开始分析。`;
  else if (!usable) message = source.canEdit ? '材料尚未就绪，请前往材料管理完成整理或核对。' : '材料尚未就绪，请联系材料提供者完成整理，或重新选择材料。';
  return { ready, processing, message };
}

export function createCourseMaterialPreview(ui, initial, { url, isCurrent }) {
  const { el, p, api } = ui, { disclosure } = createDesignHelpers({ el, p });
  let source = initial, shown = '', sequence = 0;
  const selector = el('select', { 'aria-label': '预览材料页码' });
  const panel = el('div', { class: 'material-page' });
  const root = disclosure('查看材料原页（可选）', el('label', {}, '预览页码', selector), panel);
  root.classList.add('course-material-preview');
  async function show() {
    if (!isCurrent()) return;
    const mark = ++sequence, currentSource = source, number = Number(selector.value);
    const page = currentSource.pages?.find(item => item.number === number);
    shown = JSON.stringify([currentSource.revision, page]);
    panel.classList.toggle('is-text-only', !page?.previewId);
    panel.replaceChildren(p(page?.text?.trim() || (page ? '本页以原图保存。' : '页面尚未整理完成。'), 'material-readonly-text'));
    if (!page?.previewId) return;
    const image = el('div', { class: 'material-preview' }, p('正在载入原页…'));panel.prepend(image);
    try {
      const blob = await api(`${url}/preview/${page.previewId}?revision=${currentSource.revision}`, { binary: true });
      if (!isCurrent() || mark !== sequence) return;
      const data = await new Promise((resolve, reject) => { const reader = new FileReader();reader.onload = () => resolve(reader.result);reader.onerror = () => reject(Error('原页暂时无法显示。'));reader.readAsDataURL(blob); });
      if (!isCurrent() || mark !== sequence) return;
      image.replaceChildren(el('img', { src: data, alt: `${currentSource.title}，第 ${number} 页`, onerror: () => image.replaceChildren(p('原页暂时无法显示。')) }));
    } catch { if (isCurrent() && mark === sequence) image.replaceChildren(p('原页暂时无法显示，请稍后重新打开预览。')); }
  }
  function update(next) {
    source = next;const previous = Number(selector.value);
    const numbers = Array.from({ length: source.pageCount ?? 0 }, (_, i) => i + 1);
    if (selector.options.length !== numbers.length) selector.replaceChildren(...numbers.map(number => el('option', { value: String(number) }, `第 ${number} 页`)));
    selector.value = String(numbers.includes(previous) ? previous : numbers[0] ?? '');
    selector.disabled = !numbers.length;
    if (root.open && shown !== JSON.stringify([source.revision, source.pages?.find(page => page.number === Number(selector.value))])) void show();
  }
  root.addEventListener('toggle', async () => { if (root.open) await show(); });
  selector.addEventListener('change', show);update(initial);
  return { root, update };
}

export function createMaterialViews(ui) {
  const { el, p, button, field, form, section, heading, api, current, render, notice, dateText } = ui;
  const { disclosure, confirmAction, actionPanel } = createDesignHelpers({ el, p });
  const jobs = { queued: '等待处理', running: '正在处理', succeeded: '处理完成', partial: '部分页面需要处理', failed: '处理未完成', canceled: '已停止处理', interrupted: '处理已中断' };
  const jobText=source=>{const j=source.job;if(!j)return source.pages.length?'材料已保存':'原件已登记';const progress=j.progress;return `${jobs[j.status]}${progress?.total?` · 已处理 ${progress.completed} / ${progress.total} 页${progress.failed?`，${progress.failed} 页需重试`:''}`:j.status==='running'?' · 正在读取总页数':''}`;};
  let dirty = false, poll, generation = 0;
  const urls = new Set();
  window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
  const area = () => workspacePage().area === '/admin' ? 'platform' : workspacePage().area.slice(1);
  const base = () => area() === 'platform' ? '/api/platform/materials' : `/api/${area()}/${current().tenant.id}/materials`;
  const creating = () => new URLSearchParams(workspacePage().query).get('intent') === 'create-course';
  const route = (extra = '') => `${workspacePage().area}?view=materials${creating()?'&intent=create-course':''}${extra}`;
  const check = (label, name, checked = false) => {
    const node = el('input', { type: 'checkbox', name }); node.checked = checked;
    return el('label', { class: 'check-field' }, node, el('span', {}, label));
  };
  function clear() { generation++; clearInterval(poll); for (const url of urls) URL.revokeObjectURL(url); urls.clear(); dirty = false; }
  async function view(main) {
    clear(); const mark = generation, params = new URLSearchParams(workspacePage().query), id = params.get('material');
    if (creating() && id) { replaceWorkspace(`${workspacePage().area}?view=authoring&batchStart=${encodeURIComponent(id)}`); return; }
    document.title = `${creating()?'新建课程':'课件材料'} · 开口小伙伴`;
    const access = await api(`${base()}/access`);
    if (generation !== mark) return;
    if(creating())main.append(el('a',{href:`${workspacePage().area}?view=authoring`},'← 返回课程管理'));
    main.append(heading(creating()?'新建课程 · 第 1 步，共 3 步':area() === 'platform' ? '平台内容' : current().tenant.name, creating()?'选择课程材料':'课件材料', creating()?'选用已有材料或上传新材料。':access.writable?'保存和整理图片、PDF 与文字材料。':'查看已保存的材料和原页。'));
    if (!access.writable) main.append(p('机构服务暂不可用，已保存的材料仍可查看。', 'step-note'));
    if (id) return detail(main, id);
    const scope = params.get('scope') ?? (area() === 'platform' ? 'all' : 'private');
    const search = params.get('search') ?? '';
    const catalog = await api(`${base()}?scope=${scope}&search=${encodeURIComponent(search)}`);
    if (generation !== mark) return;
    main.append(el('nav', { class: 'subnav', 'aria-label': '材料范围' },
      ...[(area() === 'platform' ? ['all', '平台全部材料'] : ['private', '本机构材料']), ['public', '公共材料']].map(([value, label]) => el('a', { href: route(`&scope=${value}`), 'aria-current': value === scope ? 'page' : undefined }, label))));
    const find = form('查找', [field('查找材料', 'search', { required: undefined, maxlength: '120', value: search, placeholder: '输入材料名称' })], data => navigateWorkspace(route(`&scope=${scope}&search=${encodeURIComponent(data.search)}`)));
    find.classList.add('material-search');
    if(creating())find.querySelector('button[type=submit]')?.classList.add('secondary');
    const tools=el('div',{class:`config-toolbar${creating()?' material-picker-toolbar':''}`},find);main.append(tools);
    const cards = el('div', { class: creating()?'material-picker-list':'material-grid' });
    for (const item of catalog.items) {
      const canUse=access.writable&&item.state==='active'&&item.allowAdapt;
      if(creating()){
        const href=canUse?`${workspacePage().area}?view=authoring&batchStart=${item.id}`:`${workspacePage().area}?view=materials&material=${item.id}`;
        const type=({text:'文字',pdf:'PDF',images:'图片'})[item.kind];
        const pages=item.pageCount?`${item.readyPages} / ${item.pageCount} 页已就绪`:'等待准备页面';
        const action=canUse?'使用这份材料继续':'查看材料';
        cards.append(el('article',{class:'material-card material-picker-row'},
          el('div',{},el('h2',{},item.title),p([type,pages,item.bookTitle].filter(Boolean).join(' · '),'form-note'),
            !canUse?p('当前无法用于新建课程。','form-note'):null),
          el('a',{class:`button-link${canUse?'':' secondary'}`,href,'aria-label':`${action}：${item.title}`},action)));
        continue;
      }
      cards.append(el('article', { class: 'material-card' },
      el('div', { class: 'member-head' }, p(item.visibility === 'platform_shared' ? '公共材料' : area() === 'platform' ? '平台内部' : '本机构材料', 'eyebrow'),
        el('span', { class: 'badge' }, item.state === 'active' ? ({ text: '文字', pdf: 'PDF', images: '图片' })[item.kind] : item.state === 'retired' ? '停止新使用' : '已撤销')),
      el('h2', {}, item.title), p(item.pageCount ? `${item.pageCount} 页 · ${item.readyPages} 页已准备` : '原件已登记，等待上传或处理'),
      item.bookTitle ? p(item.bookTitle, 'form-note') : null,
      p(`最近更新 ${dateText(item.updatedAt)}`, 'form-note'),
      el('a', { class: 'button-link secondary', href:`${workspacePage().area}?view=materials&material=${item.id}` }, access.writable&&item.state==='active'?(item.canEdit?'查看与整理':'查看材料'):'查看材料')));
    }
    main.append(cards.children.length ? cards : el('div', { class: 'empty' }, el('h2', {}, search ? '没有找到匹配材料' : scope === 'public' ? '暂无可用公共材料' : creating()?'选择课程材料':'还没有材料'), p(search ? '换个名称试试，或清空搜索。' : scope==='public'?(area()==='platform'?'平台材料明确开放为公共修订后，会出现在这里。':'平台开放的公共材料会出现在这里；也可返回本机构材料查看。'):access.writable?'图片、PDF 或几句教学文字都可以，无须先建立整本教材。':'服务恢复后可新增材料，已有记录仍保留。')));
    if (access.writable && scope !== 'public') {
      tools.append(actionPanel({label:creating()?'上传新材料':'添加材料',title:creating()?'新建课程 · 上传材料':'添加课件材料',description:creating()?'上传并整理材料后，继续设置本次课程。':'上传后整理文件并保存页面预览，可在材料详情补充文字或更换原件。',content:uploadForm(),primary:!creating()||!catalog.items.some(item=>item.state==='active'&&item.allowAdapt),onDiscard:()=>{dirty=false;}}));
    } else if (scope === 'public' && access.writable) main.append(el('a', { href: route() }, area() === 'platform' ? '返回平台材料，添加新内容' : '去本机构材料上传'));
    if (!creating() && area() === 'org' && access.canManage) {
      const authors = await api(`${base()}/authors`);
      main.append(disclosure('编课教师权限',usageHelp(ui,'staff'),
        ...(authors.length ? authors.map(person => el('div', { class: 'roster-row' }, el('strong', {}, person.displayName), p(person.enabled ? '已开放编课' : '未开放编课'),
          button(person.enabled ? '收回权限' : '开放编课', async () => {
            if (person.enabled && !await confirmAction(`收回 ${person.displayName} 的编课权限？`,usageHelp(ui,'staff'),'收回权限')) return;
            await api(`${base()}/authors`, { method: 'PUT', body: { membershipId: person.id, enabled: !person.enabled } }); await render(); notice('编课权限已更新。');
          }))) : [p('请先邀请教师加入机构。')])));
    }
  }
  function uploadForm(replace) {
    const type = field('材料形式', 'kind', { choices: [['images', '图片'], ['pdf', 'PDF'], ['text', '粘贴文字']] });
    const fileInput = el('input', { type: 'file', name: 'files', id: `upload-${crypto.randomUUID()}`, multiple: '', accept: '.png,.jpg,.jpeg' });
    const fileWrap = el('div', { class: 'form-field' }, el('label', { for: fileInput.id }, '选择文件'), fileInput,
      p('图片最多 20 张，每张 10 MB；PDF 一个文件，最多 50 MB、500 页。整份提交后自动分批整理，可查看进度并继续未完成部分。', 'form-note'));
    const words = el('textarea', { name: 'text', id: `words-${crypto.randomUUID()}`, rows: '6', maxlength: '30000' });
    const wordWrap = el('div', { class: 'form-field', hidden: '' }, el('label', { for: words.id }, '教学材料文字'), words);
    const progress = p('', 'step-note'); progress.setAttribute('role', 'status'); progress.hidden = true;
    let saved, requestId = crypto.randomUUID(), lastFingerprint;
    const node = form(replace ? '保存新修订并整理' : '上传并整理材料', [
      field('材料名称', 'title', { maxlength: '120', value: replace?.title, placeholder: creating()?'例如：英语四年级':'例如：水果喜好对话' }), type, fileWrap, wordWrap,
      field('教材或单元（选填）', 'bookTitle', { required: undefined, maxlength: '160', value: replace?.bookTitle ?? '', placeholder: '几页材料也可以直接使用' }),
      field('来源与使用说明', 'usageNote', { maxlength: '500', value: replace?.usageNote, placeholder: '例如：本机构自编，可用于课程改编' }),
      check('允许用于课程制作与改编', 'adapt', replace?.allowAdapt ?? true), check('允许使用者下载原件', 'download', replace?.allowDownload ?? false),
      p(creating()&&!replace?'上传后先整理整份材料，再进入课程名称与分析范围设置。':'上传后自动整理文件并保留原页预览，可在详情页补充文字、核对页面或更换原件。','form-note'),
      p(area() === 'platform' ? '先保存为平台内部材料，查看完成后再开放给机构。' : '保存到本机构；不会自动加入公共材料库。', 'form-note'), progress,
    ], async data => {
      if(creating()&&!replace&&data.adapt!=='on')throw new Error('新建课程需要允许材料用于课程制作与改编。');
      const files = [...fileInput.files], kind = data.kind;
      const manifest = files.map(f => ({ name: f.name, size: f.size, mimeType: f.type || (/\.pdf$/iu.test(f.name) ? 'application/pdf' : /\.png$/iu.test(f.name) ? 'image/png' : 'image/jpeg') }));
      if (kind !== 'text' && (!files.length || (kind === 'pdf' ? files.length !== 1 : files.length > 20))) throw new Error('请选择一个 PDF 或 1—20 张图片。');
      if (manifest.some(f => f.size > (kind === 'pdf' ? 50 : 10) * 1024 * 1024)) throw new Error('文件超过允许大小，请缩小或拆分后再上传。');
      const payload = { title: data.title, kind, files: kind === 'text' ? [] : manifest, text: kind === 'text' ? data.text : undefined,
        bookTitle: data.bookTitle, usageNote: data.usageNote, allowAdapt: data.adapt === 'on', allowDownload: data.download === 'on', ...(replace ? { version: replace.version } : {}) };
      const fingerprint = JSON.stringify(payload);
      if (lastFingerprint && lastFingerprint !== fingerprint) { saved = null; requestId = crypto.randomUUID(); }
      lastFingerprint = fingerprint;
      progress.hidden = false; progress.textContent = '正在保存材料信息…';
      saved ??= await api(`${base()}${replace ? `/${replace.id}/replace` : ''}`, { method: 'POST', body: { ...payload, requestId } });
      dirty = false;
      for (let i = 0; i < files.length && kind !== 'text'; i++) {
        progress.textContent = `正在上传 ${i + 1}/${files.length}：${files[i].name}`;
        await api(`${base()}/${saved.id}/files/${saved.files[i].id}`, { method: 'PUT', rawBody: files[i] });
      }
      if(kind!=='text'){
        progress.textContent='原件已上传，正在安排材料整理…';
        await api(`${base()}/${saved.id}/parse`,{method:'POST',body:{requestId,version:saved.version,pages:[]}});
      }
      navigateWorkspace(creating()&&!replace?`${workspacePage().area}?view=authoring&batchStart=${saved.id}`:route(`&material=${saved.id}`));
    });
    const choose = () => {
      const kind = replace?.kind ?? node.elements.kind.value; fileWrap.hidden = kind === 'text'; wordWrap.hidden = kind !== 'text'; fileInput.required = kind !== 'text'; words.required = kind === 'text';
      fileInput.multiple = kind === 'images'; fileInput.accept = kind === 'pdf' ? '.pdf' : '.png,.jpg,.jpeg';
    };
    type.querySelector('select').addEventListener('change', choose);
    if (replace) { node.elements.kind.value = replace.kind; node.elements.kind.disabled = true; for (const name of ['title', 'bookTitle', 'usageNote']) node.elements[name].readOnly = true;
      for (const name of ['adapt', 'download']) { node.elements[name].disabled = true; if (node.elements[name].checked) node.append(el('input', { type: 'hidden', name, value: 'on' })); }
      // Disabled selects do not enter FormData; add a fixed hidden field.
      node.append(el('input', { type: 'hidden', name: 'kind', value: replace.kind })); }
    choose(); node.addEventListener('input', () => { dirty = true; }); return node;
  }
  async function detail(main, id) {
    const selectionId = new URLSearchParams(workspacePage().query).get('selection');
    const mark = generation, source = await api(`${base()}/${selectionId ? `selections/${selectionId}` : id}`), editable = source.canEdit && source.writable && source.state === 'active';
    if (generation !== mark) return;
    main.append(el('a', { href: route() }, creating()?'← 重新选择材料':'← 所有材料'));
    const status = p(jobText(source), 'step-note'); status.setAttribute('role', 'status');
    const sourceSection=section(source.title, p(`${source.visibility === 'platform_shared' ? '公共材料' : area() === 'platform' ? '平台内部材料' : '本机构材料'} · 修订 ${source.revision}${source.publicRevision && source.publicRevision !== source.revision ? ` · 当前公共版为修订 ${source.publicRevision}` : ''}`), p(source.usageNote), status);
    main.append(sourceSection);
    const processing=!!source.job&&['queued','running'].includes(source.job.status);
    const progressBar=source.job?el('progress',{class:'material-progress','aria-label':'材料整理进度',max:String(source.job.progress?.total||1),value:String(source.job.progress?.completed||0)}):null;if(progressBar)main.append(progressBar);
    if (source.job?.reason) main.append(p(source.job.reason));
    if (processing) {
      if (editable) main.append(button('停止处理', async () => { await api(`${base()}/${id}/cancel`, { method: 'POST', body: {} }); await render(); }));
      const signature=s=>JSON.stringify([s.revision,s.job?.status]);
      let reading=false;
      poll=setInterval(async()=>{if(reading||generation!==mark)return;reading=true;
        try{const next=await api(`${base()}/${id}`);if(generation!==mark)return;status.textContent=jobText(next);
          if(progressBar){progressBar.max=next.job?.progress?.total||1;progressBar.value=next.job?.progress?.completed||0;}
          if(signature(next)!==signature(source)&&!dirty){clearInterval(poll);await render();}
        }catch{if(generation===mark)status.textContent='暂时无法获取进度，材料仍保留，正在重新检查。';}finally{reading=false;}
      },2200);
    }
    const missing = source.files.filter(f => !f.uploaded);
    if (missing.length && editable) {
      const parseRequestId=crypto.randomUUID();
      const file = el('input', { type: 'file', multiple: '', name: 'files', id: 'resume-material-files', required: '', accept: source.kind === 'pdf' ? '.pdf' : '.png,.jpg,.jpeg' });
      main.append(section('继续上传', p('材料信息已保存。重新选择下面尚未上传的原文件，即可补传。'), p(missing.map(f => f.name).join('、')),
        form('补传原文件', [el('label', { for: file.id }, '待补传文件'), file], async () => {
          for (const expected of missing) {
            const original = [...file.files].find(f => f.name === expected.name && f.size === expected.expected_size);
            if (!original) throw new Error(`请重新选择原文件：${expected.name}`);
            await api(`${base()}/${id}/files/${expected.id}`, { method: 'PUT', rawBody: original });
          }
          await api(`${base()}/${id}/parse`,{method:'POST',body:{requestId:parseRequestId,version:source.version,pages:[]}});
          await render(); notice('原件已上传。');
        })));
    }
    if (editable && !processing && !missing.length && source.kind !== 'text') {
      const max=source.pageCount||source.limits?.pdfPages||500;
      if(source.job?.canResume)main.append(section('继续未完成的整理',p('已完成页不会重做，只处理未完成或失败的页面。'),button('继续整理',async()=>{await api(`${base()}/${id}/resume`,{method:'POST',body:{jobId:source.job.id,version:source.version}});await render();})));
      const submit=async pages=>{await api(`${base()}/${id}/parse`,{method:'POST',body:{requestId:crypto.randomUUID(),version:source.version,pages}});await render();};
      const failed=source.pages.filter(p=>p.state==='failed'&&!p.excluded).map(p=>p.number);
      const all=form(source.pages.length?'重新整理全部页面':source.kind==='pdf'?'整理整份 PDF':'整理全部图片',[
        p(source.kind==='pdf'?'提交整份 PDF 即可，系统自动分批整理并保存进度，无需手工拆页。':'系统会依次整理全部图片并保存进度。','form-note'),
        source.pages.length?p(`重新整理保留已有人工修改，新提取文字作为候选。${source.job?.canResume?'仅需续做时请使用上方“继续整理”。':''}`,'form-note'):null
      ],async()=>submit([]));
      main.append(disclosure(source.pages.length?'重新整理或指定页面':'整理原件',all,disclosure('只整理指定页面',form('整理指定页',[
        field('处理页码','pages',{value:failed.join(','),placeholder:'例如 1-106 或 1-3, 5',hint:'可填写整份范围，后台自动分批；重新提取文字不覆盖已有人工修改。'})
      ],async data=>submit(parseMaterialPageRange(data.pages,max,source.limits?.pagesPerJob||500))))));
      if(!source.pages.length)main.lastChild.open=true;
    }

    if (source.pageCount) {
      if (source.kind !== 'text') main.append(p('图片与扫描页保留原图；文字栏显示可提取的文字或人工补充。', 'form-note'));
      const pageNumbers = source.selectedPages ?? Array.from({ length: source.pageCount }, (_, i) => i + 1);
      const selector = el('select', { id: 'material-page-select', 'aria-label': '查看第几页' }, ...pageNumbers.map(n => el('option', { value: String(n) }, `第 ${n} 页${source.pages.some(p => p.number === n) ? '' : ' · 尚未整理'}`)));
      const panel = el('div', { class: 'material-page' });
      const pageBar=el('div', { class: 'material-page-bar' }, el('label', { for: selector.id }, '查看材料'), selector);
      main.append(pageBar,panel);
      let previous = String(pageNumbers.includes(Number(new URLSearchParams(workspacePage().query).get('page'))) ? Number(new URLSearchParams(workspacePage().query).get('page')) : pageNumbers[0]); selector.value = previous;
      async function show(number) {
        const page = source.pages.find(p => p.number === number), imageBox = el('div', { class: 'material-preview' });
        const body = el('div', { class: 'material-text' }); panel.replaceChildren(imageBox, body);
        panel.classList.toggle('is-text-only', source.kind === 'text');
        imageBox.hidden = source.kind === 'text';
        if (page?.previewId) {
          imageBox.append(p('正在载入原页…'));
          try {
            const blob = await api(`${base()}/${id}/preview/${page.previewId}?revision=${source.revision}${selectionId ? `&selection=${selectionId}` : ''}`, { binary: true });
            if (generation !== mark || Number(selector.value) !== number) return;
            const url = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('原页暂时无法显示，请重新打开。')); reader.readAsDataURL(blob); });
            if (generation !== mark || Number(selector.value) !== number) return;
            imageBox.replaceChildren(el('img', { src: url, alt: `${source.title}，第 ${number} 页`, loading: 'lazy', onerror: () => imageBox.replaceChildren(p('原页暂时无法显示，请重新打开。')) }));
          } catch (error) { imageBox.replaceChildren(p(error.message)); }
        } else imageBox.append(p(page?.kind === 'text' ? '这份材料以文字保存。' : '此页尚无预览，可先处理该页或补充文字。'));
        body.append(el('h2', {}, `第 ${number} 页`), p(page?.state === 'failed' ? page.note : page?.excluded ? '此页已排除，使用材料时会跳过。' : page?.note ?? (editable ? '必要时补充或修正文字。' : '以下是此修订保存的材料文字。'), 'form-note'));
        const words = el('textarea', { name: 'text', id: 'material-page-text', rows: '10', maxlength: '30000' }); words.value = page?.text ?? '';
        if (!editable || processing) { words.readOnly = true; body.append(el('label', { for: words.id }, '材料文字'), words); return; }
        const fields = [el('label', { for: words.id }, '文字补充或修正（选填）'), words, check('已核对这页材料', 'reviewed', page?.reviewed), check('排除此页', 'excluded', page?.excluded)];
        if (page && Object.hasOwn(page, 'candidateText')) fields.push(disclosure('查看重新提取的候选文字', el('pre', { class: 'material-candidate' }, page.candidateText || '（未提取到文字）')),
          field('如何处理候选文字', 'candidateAction', { choices: [['', '暂不决定'], ['discard', '保留现有文字'], ['adopt', '采用候选文字']] }));
        const editor = form('保存这页', fields, async data => {
          const change = { number, text: data.text, reviewed: data.reviewed === 'on', excluded: data.excluded === 'on', ...(data.candidateAction ? { candidateAction: data.candidateAction } : {}) };
          await api(`${base()}/${id}/pages`, { method: 'PATCH', body: { version: source.version, pages: [change] } }); dirty = false; await render(); notice('这页已保存为新修订。');
        }); editor.addEventListener('input', () => { dirty = true; }); body.append(editor);
      }
      selector.addEventListener('change', async () => { if (dirty && !await confirmAction('离开未保存的这一页？', '当前输入尚未保存。取消后可先保存，再查看其他页。', '放弃本页输入')) { selector.value = previous; return; } dirty = false; previous = selector.value;
        const query = new URLSearchParams(workspacePage().query); query.set('page', selector.value); replaceWorkspaceState(null, '', `${workspacePage().area}?${query}`); await show(Number(selector.value)); });
      await show(Number(previous));
    }
    if (source.files.some(f => f.uploaded) && (source.canEdit || source.allowDownload)) main.append(disclosure('原件下载', ...source.files.filter(f => f.uploaded).map(f => button(f.name, async () => {
      const blob = await api(`${base()}/${id}/files/${f.id}?revision=${source.revision}`, { binary: true }); const url = URL.createObjectURL(blob); urls.add(url);
      const link = el('a', { href: url, download: f.name }); link.click();
    }))));
    if (!creating() && editable && !processing) {
      const duplicates = await api(`${base()}/${id}/duplicates`);
      if (duplicates.length) main.append(disclosure('已有相同原件', p('以下材料包含相同文件，可复用已有材料，或保留这份独立内容。'), ...duplicates.map(d => el('a', { href: route(`&material=${d.id}`) }, d.title))));
      main.append(disclosure('替换原件，创建新修订', p('已选用的版本保留。替换后须重新整理材料；公共版不会自动更新。'), uploadForm(source)));
    }
    if (!creating() && source.canManage && source.writable && !processing) {
      if (area() === 'org') {
        const authors = (await api(`${base()}/authors`)).filter(a => a.enabled);
        if (authors.length) main.append(disclosure('分配协作教师', form('保存协作范围', authors.map(a => check(a.displayName, `editor-${a.id}`, source.editors?.includes(a.id))), async data => {
          await api(`${base()}/${id}/editors`, { method: 'PUT', body: { version: source.version, membershipIds: authors.filter(a => data[`editor-${a.id}`] === 'on').map(a => a.id) } }); await render(); notice('协作范围已保存。');
        })));
      }
      const controls = el('div', { class: 'actions' });
      for (const [action, label, explanation] of [
        ...(area() === 'platform' && source.state === 'active' ? [['share', source.publicRevision ? '更新公共版' : '开放到公共材料库', '各机构有编课权限的人员将能使用此修订。请确认材料来源及用途允许平台共享。']] : []),
        ...(source.state === 'active' ? [['retire', '停止新使用', '保留原件和已选用记录，停止新的材料选用。'], ['revoke', '撤销使用', '材料将不可继续使用，已选用记录会显示撤销状态。']] : [['restore', '恢复使用', '材料将恢复可用；公共材料重新对机构开放。']]),
        ['delete', '删除材料', '只允许删除尚未被选用、且从未开放的材料；原件和正文将被删除。'],
      ]) controls.append(button(label, async () => {
        if (!await confirmAction(`${label}？`, explanation, label, action === 'delete')) return;
        await api(`${base()}/${id}/state`, { method: 'POST', body: { version: source.version, action, confirmed: true } });
        if (action === 'delete') navigateWorkspace(route()); else { await render(); notice('材料使用状态已更新。'); }
      }, action === 'delete' ? 'danger' : 'secondary'));
      main.append(disclosure('材料使用管理', controls));
    }
  }
  return { view, clear };
}
