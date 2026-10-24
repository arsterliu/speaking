import { courseCounts } from './workspace-course-state.js';

// Material reuse must not merge independently owned curricula or lessons.
export function curriculumSummaries(groups=[],lessons=[]) {
  const result=new Map(groups.map(g=>[g.curriculumId??g.materialId,{id:g.curriculumId??g.materialId,title:g.title,plan:g.current,history:g.history,lessons:[]} ]));
  for(const lesson of lessons){
    const id=lesson.curriculumId??lesson.materialId??lesson.id;
    if(!result.has(id))result.set(id,{id,title:lesson.curriculumTitle??lesson.sourceTitle??lesson.title,plan:null,history:[],lessons:[]});
    result.get(id).lessons.push(lesson);
  }
  return [...result.values()].map(c=>{
    const active=['queued','running'].includes(c.plan?.status)||c.lessons.some(l=>['queued','running'].includes(l.state));
    const attention=c.lessons.some(l=>l.needsAttention)||['failed','waiting_service','needs_input','interrupted','unknown'].includes(c.plan?.status);
    const status=attention?'有待处理小节':active?'制作中':c.lessons.length&&c.lessons.every(l=>l.state==='published')?'已制作小节均已发布':c.plan?.lessonCount||c.lessons.length?'可查看小节':'正在准备小节';
    const updatedAt=[c.plan?.updatedAt,...c.lessons.map(l=>l.updatedAt)].filter(Boolean).sort((a,b)=>new Date(b)-new Date(a))[0];
    return {...c,status,updatedAt,summary:[c.plan?.lessonCount?`${c.plan.lessonCount} 节规划`:null,`${c.lessons.length} 节已开始`,courseCounts(c.lessons)].filter(Boolean).join(' · ')};
  }).sort((a,b)=>new Date(b.updatedAt??0)-new Date(a.updatedAt??0));
}
