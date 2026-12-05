// Thin WebSocket wrapper for the room protocol.
import { WS_PATH, encodeInput, type ClientMsg, type ServerMsg } from '../shared/protocol';
import type { InputCmd } from '../shared/types';

export class NetClient {
  private ws: WebSocket | null = null;
  onMessage: ((m: ServerMsg) => void) | null = null;
  onClose: ((reason: string) => void) | null = null;
  private pingTimer = 0;
  rtt = 0;
  private closedByUs = false;

  static url(): string {
    const override = new URLSearchParams(location.search).get('server');
    if (override) return override;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${location.host}${WS_PATH}`;
  }

  get open(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  connect(): Promise<void> {
    if (this.open) return Promise.resolve();
    this.closedByUs = false;
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(NetClient.url());
      this.ws = ws;
      ws.onopen = () => {
        settled = true;
        resolve();
        this.pingTimer = window.setInterval(() => this.send({ t: 'ping', n: performance.now() }), 2000);
      };
      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error('Could not reach the game server'));
        }
      };
      ws.onclose = (e) => {
        window.clearInterval(this.pingTimer);
        if (this.ws === ws) this.ws = null;
        if (!settled) {
          settled = true;
          reject(new Error('Connection closed'));
        } else if (!this.closedByUs) this.onClose?.(e.reason || 'Connection lost');
      };
      ws.onmessage = (e) => {
        let m: ServerMsg;
        try {
          m = JSON.parse(String(e.data));
        } catch {
          return;
        }
        if (m.t === 'pong') {
          this.rtt = performance.now() - m.n;
          return;
        }
        this.onMessage?.(m);
      };
    });
  }

  send(m: ClientMsg): void {
    if (this.open) this.ws!.send(JSON.stringify(m));
  }

  sendInput(c: InputCmd): void {
    this.send({ t: 'in', c: encodeInput(c) });
  }

  /** Test hook: drop the socket without a goodbye, as a network failure would. */
  drop(): void {
    this.ws?.close();
  }

  close(): void {
    this.closedByUs = true;
    window.clearInterval(this.pingTimer);
    if (this.ws) {
      try {
        this.send({ t: 'leave' });
        this.ws.close();
      } catch {
        /* ignore */
      }
    }
    this.ws = null;
  }
}
