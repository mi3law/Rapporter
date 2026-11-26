import { PANEL_PORT, type PushEvent, type RequestType, type Requests, type ResponseEnvelope } from './messages';

/** Requests that are safe to send again if the worker stopped before answering. */
const REPLAYABLE = new Set<RequestType>(['watch', 'focus', 'card', 'contacts:search', 'contacts:get', 'ollama:models', 'data:export', 'linkedin:sync']);

/**
 * Side panel / settings page end of the port to the service worker. Reconnects
 * when Chrome stops the worker, and replays the last watch so pushes resume.
 */
export class WorkerClient {
  private port: chrome.runtime.Port | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; type: string; payload: unknown }>();
  private listeners = new Set<(e: PushEvent) => void>();
  private watching: number | null = null;
  private onReconnect: (() => void) | null = null;

  constructor(reconnectHandler?: () => void) {
    this.onReconnect = reconnectHandler ?? null;
  }

  private connect(): chrome.runtime.Port {
    if (this.port) return this.port;
    const port = chrome.runtime.connect({ name: PANEL_PORT });
    port.onMessage.addListener((msg: ResponseEnvelope | PushEvent) => {
      if ('id' in msg) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new Error(msg.error ?? 'Request failed'));
      } else {
        for (const l of this.listeners) l(msg);
      }
    });
    port.onDisconnect.addListener(() => {
      this.port = null;
      // Re-send read-only requests still waiting on the old worker. Anything that
      // changes data may already have happened, so it fails instead of repeating.
      const retry = Array.from(this.pending.entries());
      this.pending.clear();
      setTimeout(() => {
        for (const [, p] of retry) {
          if (REPLAYABLE.has(p.type as RequestType)) this.request(p.type as RequestType, p.payload as never).then(p.resolve, p.reject);
          else p.reject(new Error('Rapporter restarted before that finished. Please try again.'));
        }
        if (this.watching != null) this.request('watch', { tabId: this.watching }).catch(() => {});
        this.onReconnect?.();
      }, 100);
    });
    this.port = port;
    return port;
  }

  request<K extends RequestType>(type: K, payload: Requests[K]['req']): Promise<Requests[K]['res']> {
    if (type === 'watch') this.watching = (payload as { tabId: number }).tabId;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, type, payload });
      try {
        this.connect().postMessage({ id, type, payload });
      } catch (err) {
        this.pending.delete(id);
        this.port = null;
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  on(listener: (e: PushEvent) => void): () => void {
    this.listeners.add(listener);
    this.connect();
    return () => this.listeners.delete(listener);
  }
}
