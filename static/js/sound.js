// 极简 WebAudio 合成音效（无外部资源）
class Sound {
  constructor() { this.enabled = true; this.ctx = null }
  _ac() {
    if (!this.ctx) { try { this.ctx = new (window.AudioContext || window.webkitAudioContext)() } catch { return null } }
    if (this.ctx.state === "suspended") this.ctx.resume()
    return this.ctx
  }
  _tone(freq, dur, type = "sine", vol = .18, when = 0, slide = 0) {
    if (!this.enabled) return
    const ac = this._ac(); if (!ac) return
    const t = ac.currentTime + when
    const o = ac.createOscillator(), g = ac.createGain()
    o.type = type; o.frequency.setValueAtTime(freq, t)
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur)
    g.gain.setValueAtTime(0, t)
    g.gain.linearRampToValueAtTime(vol, t + .012)
    g.gain.exponentialRampToValueAtTime(.0001, t + dur)
    o.connect(g).connect(ac.destination)
    o.start(t); o.stop(t + dur + .05)
  }
  dice() { for (let i = 0; i < 7; i++) this._tone(160 + Math.random() * 240, .05, "square", .06, i * .09) }
  tick() { this._tone(680, .04, "triangle", .1) }
  land() { this._tone(220, .16, "triangle", .2, 0, -60) }
  cash() { this._tone(880, .09, "sine", .16); this._tone(1320, .12, "sine", .14, .07) }
  pay() { this._tone(420, .14, "sawtooth", .1, 0, -120) }
  buy() { this._tone(523, .1, "triangle", .16); this._tone(659, .1, "triangle", .16, .09); this._tone(784, .16, "triangle", .16, .18) }
  build() { this._tone(180, .08, "square", .14); this._tone(320, .1, "square", .1, .08) }
  card() { this._tone(980, .08, "sine", .12); this._tone(660, .14, "sine", .12, .06) }
  jail() { this._tone(300, .25, "sawtooth", .16, 0, -140); this._tone(200, .3, "sawtooth", .12, .12, -80) }
  error() { this._tone(200, .16, "square", .12, 0, -60) }
  win() { [523, 659, 784, 1047, 784, 1047].forEach((f, i) => this._tone(f, .22, "triangle", .18, i * .13)) }
  lose() { [400, 340, 280, 200].forEach((f, i) => this._tone(f, .25, "sawtooth", .12, i * .16, -40)) }
  turn() { this._tone(720, .07, "sine", .1); this._tone(900, .09, "sine", .1, .07) }
}
export const sound = new Sound()
