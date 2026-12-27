"use strict";
(() => {
  // src/audio.ts
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (sender.id !== chrome.runtime.id || m?.channel !== "watch-sound") return;
    const ctx = new AudioContext();
    void ctx.resume().then(() => {
      const osc = ctx.createOscillator(), gain = ctx.createGain(), t = ctx.currentTime;
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, t);
      osc.frequency.exponentialRampToValueAtTime(1150, t + 0.13);
      gain.gain.setValueAtTime(1e-4, t);
      gain.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(1e-4, t + 0.55);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.6);
      osc.onended = () => {
        void ctx.close();
        reply(true);
      };
    }).catch(() => {
      void ctx.close();
      reply(false);
    });
    return true;
  });
})();
