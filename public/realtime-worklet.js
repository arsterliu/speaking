// A silent output keeps this processor in the render graph without sending
// the student's own voice to the speakers. The input is mixed to mono by Web Audio.
class SpeakingPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.packet=new DataView(new ArrayBuffer(6400)); // 200 ms, 16 kHz, PCM16
    this.length=0;
    this.done=false;
    this.port.onmessage=({data})=>{
      if(data==='finish'&&!this.done){
        this.done=true;
        this.flush();
        this.port.postMessage('done');
      }
    };
  }
  flush() {
    if(!this.length)return;
    const pcm=this.packet.buffer.slice(0,this.length);
    this.port.postMessage(pcm,[pcm]);
    this.length=0;
  }
  process(inputs) {
    if(this.done)return false;
    const input=inputs[0]?.[0];
    if(!input)return true;
    for(let i=0;i<input.length;i++){
      const sample=Math.min(1,Math.max(-1,input[i]));
      this.packet.setInt16(this.length,Math.round(sample*(sample<0?32768:32767)),true);
      this.length+=2;
      if(this.length===this.packet.byteLength)this.flush();
    }
    return true;
  }
}
registerProcessor('speaking-pcm16',SpeakingPcm);
