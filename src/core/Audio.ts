export class AudioEngine {
  ctx: AudioContext | null = null;
  master!: GainNode;
  private osc1!: OscillatorNode;
  private osc2!: OscillatorNode;
  private engGain!: GainNode;
  private filter!: BiquadFilterNode;
  private windGain!: GainNode;
  private windSrc!: AudioBufferSourceNode;
  private volume = 0.55;
  started = false;

  start() {
    if (this.started) return;
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new Ctx();
      this.started = true;
      const ctx = this.ctx;
      this.master = ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(ctx.destination);

      this.filter = ctx.createBiquadFilter();
      this.filter.type = 'lowpass';
      this.filter.frequency.value = 700;
      this.filter.Q.value = 1.2;
      this.engGain = ctx.createGain();
      this.engGain.gain.value = 0;
      this.filter.connect(this.engGain);
      this.engGain.connect(this.master);

      this.osc1 = ctx.createOscillator();
      this.osc1.type = 'sawtooth';
      this.osc1.frequency.value = 45;
      this.osc2 = ctx.createOscillator();
      this.osc2.type = 'square';
      this.osc2.frequency.value = 90;
      const g2 = ctx.createGain();
      g2.gain.value = 0.22;
      this.osc1.connect(this.filter);
      this.osc2.connect(g2);
      g2.connect(this.filter);
      this.osc1.start();
      this.osc2.start();

      const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this.windSrc = ctx.createBufferSource();
      this.windSrc.buffer = buf;
      this.windSrc.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 900;
      bp.Q.value = 0.6;
      this.windGain = ctx.createGain();
      this.windGain.gain.value = 0;
      this.windSrc.connect(bp);
      bp.connect(this.windGain);
      this.windGain.connect(this.master);
      this.windSrc.start();
    } catch {
      this.started = false;
    }
  }

  update(rpm: number, throttle: number, speed: number) {
    if (!this.ctx || !this.started) return;
    const t = this.ctx.currentTime;
    const f = 32 + (rpm / 6600) * 140;
    this.osc1.frequency.setTargetAtTime(f, t, 0.05);
    this.osc2.frequency.setTargetAtTime(f * 2.01, t, 0.05);
    this.filter.frequency.setTargetAtTime(500 + throttle * 1600 + (rpm / 6600) * 900, t, 0.08);
    this.engGain.gain.setTargetAtTime(0.05 + throttle * 0.1 + Math.min(0.05, speed * 0.0008), t, 0.1);
    this.windGain.gain.setTargetAtTime(Math.min(0.07, speed * 0.0012), t, 0.2);
  }

  horn() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.18, t + 0.02);
    g.gain.linearRampToValueAtTime(0.13, t + 0.32);
    g.gain.linearRampToValueAtTime(0, t + 0.42);
    g.connect(this.master);
    for (const f of [410, 520]) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      o.connect(g);
      o.start(t);
      o.stop(t + 0.45);
    }
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  suspend() {
    this.ctx?.suspend();
  }
  resume() {
    this.ctx?.resume();
  }
}
