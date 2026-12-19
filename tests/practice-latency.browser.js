// Invoked once per recording by check-practice-latency.mjs. Each tab gets
// fresh User Timing entries. The partner's audio and playback are real.
async page => {
  const tab = await page.context().newPage();
  try {
    const {clip, path} = await (await tab.goto('__HANDOFF__')).json();
    await tab.addInitScript(sample => {
      if(sample.realtime){
        // Only replace the device. The app must load its own AudioWorklet,
        // capture this MediaStream and post its own ordered PCM packets.
        let context;
        Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{
          if(context)throw new Error('每个样本仅允许录制一次');
          context=new AudioContext({sampleRate:16000});
          await context.resume();
          const source=context.createBufferSource();
          const bytes=Uint8Array.from(atob(sample.base64),c=>c.charCodeAt(0));
          source.buffer=await context.decodeAudioData(bytes.buffer);
          const output=context.createMediaStreamDestination();
          output.channelCount=1;
          source.connect(output);
          window.playFixture=()=>new Promise(resolve=>{
            source.onended=()=>setTimeout(resolve,160);
            source.start(context.currentTime+0.12);
          });
          return output.stream;
        }}});
        let start,stop,draft;
        document.addEventListener('click',event=>{
          const button=event.target.closest('button')?.textContent;
          if(button?.includes('点击开始说话'))start=performance.now();
          if(button?.includes('说完了，发送'))stop=performance.now();
        },true);
        new MutationObserver(()=>{
          const node=document.querySelector('.realtime-draft');
          if(start&&!draft&&node?.getClientRects().length&&node.textContent.trim())draft=performance.now();
        }).observe(document,{subtree:true,childList:true,characterData:true});
        window.captureStats=()=>({
          recordToSendMs:stop-start,
          firstDraftFromRecordMs:draft==null?null:draft-start,
          draftBeforeSend:draft!=null&&draft<stop
        });
        return;
      }
      const track = {readyState:'live', enabled:true, addEventListener(){}, removeEventListener(){}, stop(){}};
      const stream = {getTracks:()=>[track], getAudioTracks:()=>[track]};
      Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>stream}});
      window.MediaRecorder = class {
        static isTypeSupported(type) { return type === sample.mimeType; }
        state = 'inactive';
        mimeType = sample.mimeType;
        start() { this.state = 'recording'; }
        stop() {
          this.state = 'inactive';
          const bytes = Uint8Array.from(atob(sample.base64), c=>c.charCodeAt(0));
          this.ondataavailable({data:new Blob([bytes],{type:this.mimeType})});
          queueMicrotask(()=>this.onstop());
        }
      };
    }, clip);
    await tab.goto(path);
    if(clip.realtime){
      const toggle=tab.getByRole('checkbox',{name:/边说边识别/});
      if(await toggle.isChecked())throw new Error('实时识别应默认关闭');
      await tab.locator('.inline-loading').waitFor({state:'hidden'});
      await toggle.click();
      await tab.getByRole('button',{name:'同意并开启'}).click();
    }
    await tab.getByRole('button',{name:'点击开始说话'}).click({timeout:10000});
    if(clip.realtime){
      await tab.getByRole('button',{name:'说完了，发送'}).waitFor({state:'visible',timeout:8000});
      await tab.evaluate(()=>window.playFixture());
    }
    const [response] = await Promise.all([
      // The classroom's turn deadline is 115 seconds.
      tab.waitForResponse(r=>r.request().method()==='POST' &&
        (r.url().endsWith('/submit') || clip.realtime && r.url().endsWith('/realtime') && !r.ok()),{timeout:120000}),
      tab.getByRole('button',{name:'说完了，发送'}).click({timeout:4000})
    ]);
    if (!response.ok()) return {status:response.status()};
    const view = await response.json();
    const wait = (key,timeout)=>tab.waitForFunction(
      name=>performance.getEntriesByName(name,'measure').length>0,'speaking.send-to-'+key,{timeout}
    ).catch(()=>null);
    await Promise.all([
      view.latestRecording && wait('transcript',3000),
      view.response?.audioUrl && wait('partner',10000),
      // Allow the full 45-second assessment window plus the next UI poll.
      view.feedback?.some(f=>['pending','succeeded'].includes(f.status)) && wait('assessment',50000)
    ]);
    return await tab.evaluate(()=>{
      const duration = key=>performance.getEntriesByName('speaking.send-to-'+key,'measure')[0]?.duration ?? null;
      const submit = performance.getEntriesByType('resource').find(e=>e.name.endsWith('/submit'));
      const feedback=performance.getEntriesByName('speaking.send-to-assessment','measure')[0];
      return {status:200, timing:{transcript:duration('transcript'),partner:duration('partner'),assessment:duration('assessment')},
        sendToSubmitMs:feedback && submit?.requestStart>0 ? submit.requestStart-feedback.startTime : null,
        ...(window.captureStats?{realtime:window.captureStats()}:{}),
        server:Object.fromEntries((submit?.serverTiming??[]).map(e=>[e.name,e.duration]))};
    });
  } finally {
    await tab.close();
  }
}
