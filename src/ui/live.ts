import type { PluginFrontendContext } from "learnharness-plugin-api";

const POLL_MS = 10_000;
/** Load now, on every change and reconnection, and every 10 seconds while the screen is visible: the learner also changes labs in the terminal. */
export type Live = <T>(signal: AbortSignal, load: () => Promise<T>, show: (value: T) => void, fail: (message: string) => void) => () => Promise<void>;

export function createLive(ctx: PluginFrontendContext): Live {
  const screens = new Set<() => Promise<void>>(), all = () => { for (const refresh of screens) void refresh(); };
  ctx.cleanup(ctx.onNotification(e => { if (e.topic === "labs-changed") all(); }));
  ctx.cleanup(ctx.onResync(all));
  return (signal, load, show, fail) => {
    let latest = 0;
    const refresh = async () => {
      const mine = ++latest;
      try { const value = await load(); if (mine === latest && !signal.aborted) show(value); }
      catch (e) { if (mine === latest && !signal.aborted) fail((e as Error).message); }
    };
    if (signal.aborted) return refresh;
    screens.add(refresh);
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, POLL_MS);
    signal.addEventListener("abort", () => { screens.delete(refresh); clearInterval(timer); }, { once: true });
    void refresh();
    return refresh;
  };
}
