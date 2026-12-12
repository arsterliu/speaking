export function studentRecordingPlayer({el,p,dateText}, recording, url, title='回听作业录音') {
  const status=p('','form-note');
  status.hidden=true;
  status.setAttribute('role','status');
  const player=el('audio',{controls:'',preload:'none',src:url,'aria-label':title});
  player.addEventListener('error',()=>{
    status.textContent='录音已到期或暂不可播放。可以刷新页面后重试。';
    status.hidden=false;
  });
  return el('div',{class:'student-recording'},p(title),player,p(`可回听至 ${dateText(recording.expiresAt)}`,'form-note'),status);
}
