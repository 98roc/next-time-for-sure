import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** 集群内由无头 Service 返回实际 Web Pod 的 IPv4 地址，本地开发默认不信任代理。 */
export function webProxyLookup(): (() => Promise<string[]>) | undefined {
  if (process.env.NTFS_WEB_PROXY !== 'ntfs-web-peers') return undefined;
  // 使用系统解析器补齐当前命名空间，不能用绕过搜索域的裸 DNS 查询。
  return async () => (await lookup('ntfs-web-peers', { family: 4, all: true })).map((entry) => entry.address);
}

/** 仅信任直接连接的 Web Pod 覆盖写入的单值 X-Real-IP，拒绝用户拼接的转发链。 */
export async function clientAddress(
  peer: string | undefined,
  forwarded: string | string[] | undefined,
  resolveProxies: (() => Promise<string[]>) | undefined,
): Promise<string> {
  const address = peer?.replace(/^::ffff:(?=\d+\.)/i, '') ?? 'unknown';
  if (!resolveProxies || !isIP(address) || typeof forwarded !== 'string' || !isIP(forwarded)) return address;

  // 网关滚动更新或集群 DNS 暂不可用时，不接受未经验证的地址，也不阻断登录。
  try {
    const proxies = await resolveProxies();
    return proxies.includes(address) ? forwarded : address;
  } catch {
    return address;
  }
}
