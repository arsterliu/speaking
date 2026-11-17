// A session can reach its end after skipping goals. Keep that separate from
// completing a task, including old records without an explicit taskComplete.
export function learningTaskComplete(view,status=view?.status) {
  return status==='completed'&&!view?.rehearsal&&view?.taskComplete!==false&&
    !(view?.skipped?.length||view?.outcome?.skipped);
}

export function learningSessionStatus(view,status=view?.status,now=Date.now()) {
  if(status==='completed'&&!view?.rehearsal&&!learningTaskComplete(view,status))return 'ended';
  if(status==='active'&&view?.expiresAt<=now)return 'stopped';
  return status;
}
