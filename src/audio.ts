chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(sender.id!==chrome.runtime.id||m?.channel!=='watch-sound')return
  const ctx=new AudioContext()
  void ctx.resume().then(()=>{
    const osc=ctx.createOscillator(),gain=ctx.createGain(),t=ctx.currentTime
    osc.type='sine';osc.frequency.setValueAtTime(880,t);osc.frequency.exponentialRampToValueAtTime(1150,t+.13)
    gain.gain.setValueAtTime(.0001,t);gain.gain.exponentialRampToValueAtTime(.12,t+.02);gain.gain.exponentialRampToValueAtTime(.0001,t+.55)
    osc.connect(gain).connect(ctx.destination);osc.start(t);osc.stop(t+.6)
    osc.onended=()=>{void ctx.close();reply(true)}
  }).catch(()=>reply(false))
  return true
})
