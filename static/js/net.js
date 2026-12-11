// 网络层：WebSocket 封装，自动重连
class Net {
  constructor() {
    this.ws = null
    this.handlers = new Map()
    this.reconnectDelay = 800
    this.closedByUser = false
    this.pendingHello = null
  }

  on(type, fn) { this.handlers.set(type, fn) }

  connect(hello) {
    this.pendingHello = hello
    this.closedByUser = false
    this._open()
  }

  _open() {
    const proto = location.protocol === "https:" ? "wss" : "ws"
    const ws = new WebSocket(`${proto}://${location.host}/ws`)
    this.ws = ws
    ws.onopen = () => {
      this.reconnectDelay = 800
      if (this.pendingHello) ws.send(JSON.stringify(this.pendingHello))
    }
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data)
        const fn = this.handlers.get(msg.type)
        if (fn) fn(msg)
      } catch (e) { console.error("bad msg", e) }
    }
    ws.onclose = () => {
      if (this.closedByUser) return
      this.handlers.get("__disconnect")?.()
      setTimeout(() => this._open(), this.reconnectDelay)
      this.reconnectDelay = Math.min(this.reconnectDelay * 1.6, 5000)
    }
    ws.onerror = () => { try { ws.close() } catch {} }
  }

  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj))
  }

  close() {
    this.closedByUser = true
    try { this.ws && this.ws.close() } catch {}
  }
}

export const net = new Net()
