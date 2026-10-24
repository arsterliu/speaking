import { courseCounts } from './workspace-course-state.js';
import { createDesignHelpers } from './workspace-design.js';
import { planWaitingState } from './workspace-plan-status.js';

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

export function createMaterialViews(ui) {
  const { el, p, button, field, form, section, heading, api, current, render, notice, dateText } = ui;
  const { disclosure, confirmAction, actionPanel } = createDesignHelpers({ el, p });
  const jobs = { queued: '等待处理', running: '正在处理', succeeded: '处理完成', partial: '部分页面需要处理', failed: '处理未完成', canceled: '已停止处理', interrupted: '处理已中断' };
  const jobText=source=>{const j=source.job;if(!j)return source.pages.length?'材料已保存':'原件已登记';const progress=j.progress;return `${jobs[j.status]}${progress?.total?` · 已处理 ${progress.completed} / ${progress.total} 页${progress.failed?`，${progress.failed} 页需重试`:''}`:j.status==='running'?' · 正在读取总页数':''}`;};
  let dirty = false, poll, generation = 0;
  const urls = new Set();
  window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
  const area = () => location.pathname === '/admin' ? 'platform' : location.pathname.slice(1);
  const base = () => area() === 'platform' ? '/api/platform/materials' : `/api/${area()}/${current().tenant.id}/materials`;
  const creating = () => new URLSearchParams(location.search).get('intent') === 'create-course';
  const route = (extra = '') => `${location.pathname}?view=materials${creating()?'&intent=create-course':''}${extra}`;
  const check = (label, name, checked = false) => {
    const node = el('input', { type: 'checkbox', name }); node.checked = checked;
    return el('label', { class: 'check-field' }, node, el('span', {}, label));
  };
  function clear() { generation++; clearInterval(poll); for (const url of urls) URL.revokeObjectURL(url); urls.clear(); dirty = false; }
  async function view(main) {
    clear(); const mark = generation, params = new URLSearchParams(location.search), id = params.get('material');
    document.title = `${creating()?'新建课程':'课件材料'} · 开口小伙伴`;
    const access = await api(`${base()}/access`);
    if (generation !== mark) return;
    if(creating())main.append(el('a',{href:`${location.pathname}?view=authoring`},'← 返回课程管理'));
    main.append(heading(creating()?'新建课程':area() === 'platform' ? '平台内容' : current().tenant.name, creating()?(id?'准备课程材料':'选择课程材料'):'课件材料', creating()?'上传新材料或选用已有材料 → 确认分析范围 → 查看小节建议 → 选择小节制作。':access.writable?'选用已有材料，或上传课程的图片、PDF 和文字。':'查看已保存的课件材料和选用记录。'));
    if (!access.writable) main.append(p('机构服务暂不可用，已保存的材料仍可查看。', 'step-note'));
    if (id) return detail(main, id);
    const scope = params.get('scope') ?? (area() === 'platform' ? 'all' : 'private');
    const search = params.get('search') ?? '';
    const [catalog, selections] = await Promise.all([api(`${base()}?scope=${scope}&search=${encodeURIComponent(search)}`), creating()?Promise.resolve([]):api(`${base()}/selections`)]);
    if (generation !== mark) return;
    main.append(el('nav', { class: 'subnav', 'aria-label': '材料范围' },
      ...[(area() === 'platform' ? ['all', '平台全部材料'] : ['private', '本机构材料']), ['public', '公共材料']].map(([value, label]) => el('a', { href: route(`&scope=${value}`), 'aria-current': value === scope ? 'page' : undefined }, label))));
    const find = form('查找', [field('查找材料', 'search', { required: undefined, maxlength: '120', value: search, placeholder: '输入材料名称' })], data => location.assign(route(`&scope=${scope}&search=${encodeURIComponent(data.search)}`)));
    find.classList.add('material-search'); const tools=el('div',{class:'config-toolbar'},find);main.append(tools);
    const cards = el('div', { class: 'material-grid' });
    for (const item of catalog.items) {
      const canUse=access.writable&&item.state==='active'&&item.allowAdapt;
      cards.append(el('article', { class: 'material-card' },
      el('div', { class: 'member-head' }, p(item.visibility === 'platform_shared' ? '公共材料' : area() === 'platform' ? '平台内部' : '本机构材料', 'eyebrow'),
        el('span', { class: 'badge' }, item.state === 'active' ? ({ text: '文字', pdf: 'PDF', images: '图片' })[item.kind] : item.state === 'retired' ? '停止新使用' : '已撤销')),
      el('h2', {}, item.title), p(item.pageCount ? `${item.pageCount} 页 · ${item.readyPages} 页已准备` : '原件已登记，等待上传或处理'),
      item.bookTitle ? p(item.bookTitle, 'form-note') : null,
      p(`最近更新 ${dateText(item.updatedAt)}`, 'form-note'),
      creating()?p(canUse?'下一步：核对材料范围，再让模型提出小节建议。':'这份材料当前不能用于新建课程，请选择其他材料。','form-note'):null,
      el('a', { class: 'button-link secondary', href: route(`&material=${item.id}`) }, creating()?(canUse?'使用这份材料继续':'查看材料'):access.writable&&item.state==='active'?(item.canEdit?'查看与整理':item.allowAdapt?'查看并选用':'查看材料'):'查看材料')));
    }
    main.append(cards.children.length ? cards : el('div', { class: 'empty' }, el('h2', {}, search ? '没有找到匹配材料' : scope === 'public' ? '暂无可用公共材料' : '从这节课的材料开始'), p(search ? '换个名称试试，或清空搜索。' : scope==='public'?(area()==='platform'?'平台材料明确开放为公共修订后，会出现在这里。':'平台开放的公共材料会出现在这里；也可返回本机构材料查看。'):access.writable?'图片、PDF 或几句教学文字都可以，无须先建立整本教材。':'服务恢复后可新增材料，已有记录仍保留。')));
    if (access.writable && scope !== 'public') {
      tools.append(actionPanel({label:creating()?'上传新材料':'添加材料',title:creating()?'新建课程 · 上传材料':'添加课件材料',description:'上传后自动进入材料准备；确认分析范围后，模型会提出课程小节建议。',content:uploadForm(),primary:true,onDiscard:()=>{dirty=false;}}));
    } else if (scope === 'public' && access.writable) main.append(el('a', { href: route() }, area() === 'platform' ? '返回平台材料，添加新内容' : '去本机构材料上传'));
    if (selections.length) main.append(disclosure(`历史材料选用记录 · ${selections.length}`, p('包括自动分析片段与手动选页，不代表已生成课程。准备新课请打开上方材料。','form-note'), ...selections.map(item => el('article', { class: 'material-selection' },
      el('strong', {}, item.title), p(`第 ${item.pages.join('、')} 页 · 材料修订 ${item.revision}`, 'form-note'),
      p(item.available ? '本课材料已保存。' : item.state === 'retired' ? '材料已停止新使用，原选用记录保留。' : '材料已撤销使用，请重新选择。', 'form-note'),
      ['active', 'retired'].includes(item.state) ? el('div',{class:'actions'},el('a', { href: route(`&material=${item.materialId}&selection=${item.id}`) }, '查看选用版本'),access.writable?el('a',{href:`${location.pathname}?view=authoring&selection=${item.id}`},'前往课程制作'):null) : null))));
    if (!creating() && area() === 'org' && access.canManage) {
      const authors = await api(`${base()}/authors`);
      main.append(disclosure('编课教师权限', p('开放后，教师可以选用公共材料、上传自己的材料。其他机构材料仍需单独分配。'),
        ...(authors.length ? authors.map(person => el('div', { class: 'roster-row' }, el('strong', {}, person.displayName), p(person.enabled ? '已开放编课' : '未开放编课'),
          button(person.enabled ? '收回权限' : '开放编课', async () => {
            if (person.enabled && !await confirmAction(`收回 ${person.displayName} 的编课权限？`, '已保存材料保留，机构仍可管理；教师不能继续查看或修改。', '收回权限')) return;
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
      p(creating()&&!replace?'上传后自动整理整份材料；确认分析范围后才调用模型。新建课程需勾选允许改编，课程小节由模型建议，无需提前划分。':'允许改编时，上传后自动整理整份材料。整理完成后可排除封面、目录等页面；确认分析范围后才调用模型并使用拆课分析 token 预算。无需选择单课或多课。取消允许改编则仅保存材料。','form-note'),
      p(area() === 'platform' ? '先保存为平台内部材料，查看完成后再开放给机构。' : '保存到本机构；不会自动加入公共材料库。', 'form-note'), progress,
    ], async data => {
      if(creating()&&!replace&&data.adapt!=='on')throw new Error('新建课程需要允许材料用于课程制作与改编。');
      const files = [...fileInput.files], kind = data.kind;
      const manifest = files.map(f => ({ name: f.name, size: f.size, mimeType: f.type || (/\.pdf$/iu.test(f.name) ? 'application/pdf' : /\.png$/iu.test(f.name) ? 'image/png' : 'image/jpeg') }));
      if (kind !== 'text' && (!files.length || (kind === 'pdf' ? files.length !== 1 : files.length > 20))) throw new Error('请选择一个 PDF 或 1—20 张图片。');
      if (manifest.some(f => f.size > (kind === 'pdf' ? 50 : 10) * 1024 * 1024)) throw new Error('文件超过允许大小，请缩小或拆分后再上传。');
      const payload = { title: data.title, kind, files: kind === 'text' ? [] : manifest, text: kind === 'text' ? data.text : undefined,
        bookTitle: data.bookTitle, usageNote: data.usageNote, allowAdapt: data.adapt === 'on', allowDownload: data.download === 'on', prepareCourses:data.adapt==='on',reviewPages:data.adapt==='on', ...(replace ? { version: replace.version } : {}) };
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
      location.assign(route(`&material=${saved.id}`));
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
    const selectionId = new URLSearchParams(location.search).get('selection');
    const mark = generation, source = await api(`${base()}/${selectionId ? `selections/${selectionId}` : id}`), editable = source.canEdit && source.writable && source.state === 'active';
    if (generation !== mark) return;
    main.append(el('a', { href: route() }, creating()?'← 重新选择材料':'← 所有材料'));
    const status = p(jobText(source), 'step-note'); status.setAttribute('role', 'status');
    const sourceSection=section(source.title, p(`${source.visibility === 'platform_shared' ? '公共材料' : area() === 'platform' ? '平台内部材料' : '本机构材料'} · 修订 ${source.revision}${source.publicRevision && source.publicRevision !== source.revision ? ` · 当前公共版为修订 ${source.publicRevision}` : ''}`), p(source.usageNote), status);
    main.append(sourceSection);
    if(creating()&&(source.state!=='active'||!source.allowAdapt))main.append(p('这份材料当前不能用于新建课程，请点击“重新选择材料”选择其他材料或上传新材料。','step-note'));
    const progressBar=source.job?el('progress',{class:'material-progress','aria-label':'材料整理进度',max:String(source.job.progress?.total||1),value:String(source.job.progress?.completed||0)}):null;if(progressBar)main.append(progressBar);
    if (source.job?.reason) main.append(p(source.job.reason));
    const preparation=source.preparation;
    let plan,preparationText,preparationBox;
    if(!creating()&&!selectionId&&source.state==='active'&&source.allowAdapt){
      if(preparation?.planId)plan=await api(`${base().replace(/\/materials$/u,'')}/authoring-batches/plans/${preparation.planId}`);
      if (generation !== mark) return;
      const latest=plan?.jobs[0],ready=!!plan?.proposal,waiting=planWaitingState(plan);
      const descriptions={pending:preparation?.reviewPages?'上传后会自动整理，完成后请核对分析范围。':'范围已确认，正在准备模型分析。',parsing:'正在整理整份材料，完成后可选择排除页码。',awaiting_pages:'材料已整理，请选择不需要分析的页码。未确认前不会发送材料给模型。',blocked:preparation?.reason};
      preparationText=p(ready?`共 ${plan.proposal.lessons.length} 节课程建议${plan.courseProgress?.length?' · '+courseCounts(plan.courseProgress):'，可选择开始制作'}。`:latest?`${waiting?.label??latest.guidance?.title??{queued:'等待模型分析',running:'模型正在分析',waiting_service:'模型分析暂不可用',interrupted:'分析已中断',unknown:'分析结果待核实',failed:'分析需要检查',canceled:'分析已停止'}[latest.status]??'分析进度已保存'} · 已理解 ${latest.completedSegments} / ${latest.totalSegments} 段材料。`:descriptions[preparation?.status]??'上传的材料可以由模型分析成一课或多课，无需先手动划分。','step-note');preparationText.setAttribute('role','status');
      preparationBox=section('课程准备',el('ol',{class:'material-workflow','aria-label':'课程准备步骤'},el('li',{},'1. 整理材料'),el('li',{},'2. 核对分析范围'),el('li',{},'3. 模型提出课程建议'),el('li',{},'4. 确认后生成')),preparationText);
      if(preparation?.status==='awaiting_pages'&&editable){
        const excluded=field('不参与分析的页码（选填）','excludedPages',{required:undefined,value:preparation.excludedPages.join(','),placeholder:'例如 1-3, 106',hint:`按 PDF 实际页序填写（含封面），范围为 1—${source.pageCount}；留空保留全部页。排除仅影响本次分析，原件与预览仍保留。`});
        const count=p('','form-note');
        const scopeForm=form('确认范围并生成课程建议',[excluded,count,p('可使用下方“查看材料”逐页预览。确认范围后才开始模型分析并使用 token 预算。','form-note')],async data=>{const pages=data.excludedPages.trim()?parseMaterialPageRange(data.excludedPages,source.pageCount,500):[];await api(`${base()}/${id}/scope`,{method:'POST',body:{version:source.version,preparationId:preparation.id,excludedPages:pages}});dirty=false;await render();});
        const update=()=>{try{const raw=scopeForm.elements.excludedPages.value,chosen=raw.trim()?parseMaterialPageRange(raw,source.pageCount,500):[];count.textContent=`共 ${source.pageCount} 页，排除 ${chosen.length} 页；本次保留 ${source.pages.filter(x=>!chosen.includes(x.number)&&!x.excluded).length} 页。`;}catch(e){count.textContent=e.message;}};
        scopeForm.addEventListener('input',()=>{dirty=true;update();});update();preparationBox.append(scopeForm);
      }
      if(plan){
        if(source.pages.some(x=>x.previewId&&x.text?.trim()))preparationBox.append(p('分析范围取决于所用模型：多模态模型可结合原页图片，纯文本模型仅读取提取文字。','form-note'));
        if(waiting?.reason??latest?.guidance?.reason??latest?.reason)preparationBox.append(p(waiting?.reason??latest.guidance?.reason??latest.reason,'form-note'));
        preparationBox.append(el('a',{class:'button-link',href:`${location.pathname}?view=authoring&batchPlan=${plan.id}`},ready?'查看课程小节':waiting?.canResume?'继续分析':'查看分析进度'));
        if(waiting?.needsModelSetup&&area()==='platform')preparationBox.append(el('a',{href:'/admin?view=models'},'检查模型服务与课程制作开关'));
        if(editable&&latest?.completedSegments===0&&!latest.retryMayInvoke&&['waiting_service','interrupted','failed','queued'].includes(latest.status))preparationBox.append(button('先选择排除页码',async()=>{await api(`${base()}/${id}/prepare`,{method:'POST',body:{version:source.version,reviewPages:true}});await render();},'secondary'));
        if(preparation.excludedPages?.length)preparationBox.append(p(`本次排除第 ${preparation.excludedPages.join('、')} 页。`,'form-note'));
      }else if(editable&&(!preparation||preparation.status==='blocked'))preparationBox.append(button(preparation?'核对后继续准备课程建议':'准备课程建议',async()=>{await api(`${base()}/${id}/prepare`,{method:'POST',body:{version:source.version,reviewPages:true}});await render();}),p('整理完成后核对分析范围，可选择排除页码，再由模型提出课程建议。','form-note'));
      if(!plan)preparationBox.append(p('建议根据材料内容生成，可能是一课或多课；你可以用自然语言要求合并、拆分或调整。','form-note'));
      if(!plan&&!editable&&source.writable)preparationBox.append(source.pages.some(x=>x.state==='ready'&&!x.excluded)?el('a',{class:'button-link',href:`${location.pathname}?view=authoring&batchStart=${id}`},'下一步：确认分析范围'):p('材料尚未准备好，请联系材料提供者完成整理，或返回选择其他材料。','step-note'));
      if(creating()){
        preparationBox.classList.add('course-next-step');
        main.insertBefore(preparationBox,sourceSection);
      }else main.append(preparationBox);
    }
    if(creating()&&!selectionId&&source.state==='active'&&source.allowAdapt){
      const busy=source.job&&['queued','running'].includes(source.job.status),usable=source.pages.some(x=>x.state==='ready'&&!x.excluded&&!Object.hasOwn(x,'candidateText'));
      const next=section('下一步：设置课程',p(`已选择材料：${source.title}。这份材料可用于多门课程，本次会创建独立课程。`),
        source.writable&&usable&&!busy?el('a',{class:'button-link',href:`${location.pathname}?view=authoring&batchStart=${id}`},'设置课程名称与分析范围'):p(busy?'正在整理材料，完成后这里会显示下一步入口。':!source.writable?'当前服务只允许查看，恢复后可继续新建。':editable?'请先完成下方的材料上传或整理，再继续设置课程。':'材料尚未准备好，请联系材料提供者完成整理，或重新选择材料。','step-note'));
      next.classList.add('course-next-step');main.insertBefore(next,sourceSection);
    }
    const processing = source.job && ['queued', 'running'].includes(source.job.status);
    const preparing=['pending','parsing'].includes(preparation?.status)||plan?.jobs.some(j=>['queued','running'].includes(j.status));
    if (processing||preparing) {
      if (processing&&editable) main.append(button('停止处理', async () => { await api(`${base()}/${id}/cancel`, { method: 'POST', body: {} }); await render(); }));
      const signature=s=>JSON.stringify([s.revision,s.job?.status,s.preparation]);
      let reading = false;
      poll = setInterval(async () => { if (reading || generation !== mark) return; reading = true; try { const next = await api(`${base()}/${id}`); if (generation !== mark) return; status.textContent = jobText(next);if(progressBar){progressBar.max=next.job?.progress?.total||1;progressBar.value=next.job?.progress?.completed||0;} let planChanged=false;
        if(plan){const updated=await api(`${base().replace(/\/materials$/u,'')}/authoring-batches/plans/${plan.id}`);if(generation!==mark)return;planChanged=JSON.stringify(updated.jobs.map(j=>[j.status,j.completedSegments]))!==JSON.stringify(plan.jobs.map(j=>[j.status,j.completedSegments]));}
        if(signature(next)!==signature(source)||planChanged){if(!dirty){clearInterval(poll);await render();}}
      } catch { if (generation !== mark) return; status.textContent = '暂时无法获取进度，材料仍保留，正在重新检查。'; } finally { reading = false; } }, 2200);
    }
    const missing = source.files.filter(f => !f.uploaded);
    if (missing.length && editable) {
      const file = el('input', { type: 'file', multiple: '', name: 'files', id: 'resume-material-files', required: '', accept: source.kind === 'pdf' ? '.pdf' : '.png,.jpg,.jpeg' });
      main.append(section('继续上传', p('材料信息已保存。重新选择下面尚未上传的原文件，即可补传。'), p(missing.map(f => f.name).join('、')),
        form('补传原文件', [el('label', { for: file.id }, '待补传文件'), file], async () => {
          for (const expected of missing) {
            const original = [...file.files].find(f => f.name === expected.name && f.size === expected.expected_size);
            if (!original) throw new Error(`请重新选择原文件：${expected.name}`);
            await api(`${base()}/${id}/files/${expected.id}`, { method: 'PUT', rawBody: original });
          }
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
      const selection = form('保存本课选用范围', [field('本课使用哪些页', 'pages', { value:'',placeholder:'例如 1-3, 5',hint: '仅在你已明确单课范围时填写。课程建议中的页码由模型提出；此处不默认选择前 20 页。' })], async data => {
        await api(`${base()}/${id}/select`, { method: 'POST', body: { requestId: crypto.randomUUID(), revision: source.revision, pages: parseMaterialPageRange(data.pages, source.pageCount) } }); notice('本课材料已保存，可在材料库的「历史材料选用记录」中找到。');
      });
      if (!creating() && source.writable && source.state === 'active' && source.allowAdapt && !processing&&!preparing) main.append(disclosure('手动选页制作单课', selection));
      if (source.kind !== 'text') main.append(p('图片与扫描页保留原图；文字栏显示可提取的文字或人工补充。', 'form-note'));
      const pageNumbers = source.selectedPages ?? Array.from({ length: source.pageCount }, (_, i) => i + 1);
      const selector = el('select', { id: 'material-page-select', 'aria-label': '查看第几页' }, ...pageNumbers.map(n => el('option', { value: String(n) }, `第 ${n} 页${source.pages.some(p => p.number === n) ? '' : ' · 尚未整理'}`)));
      const panel = el('div', { class: 'material-page' });
      main.append(el('div', { class: 'material-page-bar' }, el('label', { for: selector.id }, '查看材料'), selector), panel);
      let previous = String(pageNumbers.includes(Number(new URLSearchParams(location.search).get('page'))) ? Number(new URLSearchParams(location.search).get('page')) : pageNumbers[0]); selector.value = previous;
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
        body.append(el('h2', {}, `第 ${number} 页`), p(page?.state === 'failed' ? page.note : page?.excluded ? '此页已排除，不用于本课。' : page?.note ?? (editable ? '必要时补充或修正文字。' : '以下是此修订保存的材料文字。'), 'form-note'));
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
        const query = new URLSearchParams(location.search); query.set('page', selector.value); history.replaceState(null, '', `${location.pathname}?${query}`); await show(Number(selector.value)); });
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
        if (action === 'delete') location.assign(route()); else { await render(); notice('材料使用状态已更新。'); }
      }, action === 'delete' ? 'danger' : 'secondary'));
      main.append(disclosure('材料使用管理', controls));
    }
  }
  return { view, clear };
}
