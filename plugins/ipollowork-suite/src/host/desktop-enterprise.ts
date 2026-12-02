import { randomUUID } from "node:crypto";
import { SuiteError } from "./errors.ts";

export function hasEnterpriseDesktop(): boolean {
  return process.env.IPOLLOWORK_DESKTOP_VAULT === "1" && process.connected === true;
}

export function hasWechatChannelsDesktop(): boolean {
  return hasEnterpriseDesktop() && process.env.IPOLLOWORK_DESKTOP_WECHAT_CHANNELS === "1";
}

export function hasXiaohongshuDesktopBrowser(): boolean {
  return hasEnterpriseDesktop() && process.env.IPOLLOWORK_DESKTOP_XHS_BROWSER === "1";
}

export function hasSocialVideoDesktopBrowser(platform: string): boolean {
  return hasEnterpriseDesktop() && (platform === "douyin-ops" && process.env.IPOLLOWORK_DESKTOP_DOUYIN_BROWSER === "1"
    || platform === "wechat-channels-ops" && process.env.IPOLLOWORK_DESKTOP_CHANNELS_BROWSER === "1");
}

const pending = new Map<string, (ok: boolean, value?: unknown) => void>();
function receive(message: unknown) {
  if (typeof message !== "object" || message === null || !("type" in message)
    || message.type !== "ipollo-enterprise-desktop-result" || !("id" in message) || typeof message.id !== "string") return;
  pending.get(message.id)?.("ok" in message && message.ok === true, "value" in message ? message.value : undefined);
}
function disconnected() {
  for (const finish of pending.values()) finish(false);
}

/** This channel goes to the desktop parent. It is never served to the renderer. */
export async function desktopEnterprise(operation: "seal" | "unseal" | "open" | "close" | "clear" | "wechat-channels-open" | "wechat-channels-close" | "xiaohongshu-browser" | "social-video-browser", value?: unknown, signal?: AbortSignal): Promise<unknown> {
  if (!hasEnterpriseDesktop() || !process.send) throw new SuiteError("IPW_DESKTOP_REQUIRED", 503);
  signal?.throwIfAborted();
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const fail = () => finish(false);
    const cancel = () => {
      if ((operation === "xiaohongshu-browser" || operation === "social-video-browser") && process.connected) {
        process.send?.({ type: "ipollo-enterprise-desktop", id, operation: operation + "-cancel" }, () => {});
      }
      fail();
    };
    const timeout = setTimeout(cancel, operation === "social-video-browser" ? 245_000
      : operation === "xiaohongshu-browser" ? 80_000 : operation.startsWith("wechat-channels-") ? 2500 : 30_000);
    timeout.unref();
    function finish(ok: boolean, result?: unknown) {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
      if (!pending.delete(id)) return;
      if (!pending.size) {
        process.off("message", receive);
        process.off("disconnect", disconnected);
      }
      if (ok) resolve(result);
      else reject(new SuiteError(operation === "open" ? "IPW_ORGANIZATION_BROWSER_UNAVAILABLE" : "IPW_DESKTOP_VAULT_UNAVAILABLE", 503));
    }
    if (!pending.size) {
      process.on("message", receive);
      process.once("disconnect", disconnected);
    }
    pending.set(id, finish);
    signal?.addEventListener("abort", cancel, { once: true });
    process.send?.({ type: "ipollo-enterprise-desktop", id, operation, value }, error => { if (error) fail(); });
  });
}
