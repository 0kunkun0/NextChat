/**
 * 生成构建标识 `public/build-hash.json`。
 *
 * 用途：客户端每次加载时拉一下这个文件，和本地存的值比对。
 * 不一致就说明服务器重新构建过（部署了新版本），于是清掉 Service Worker
 * 缓存并刷新页面 —— 否则 PWA 会一直跑旧缓存里的 JS。
 *
 * 为什么用静态文件而不是接口：
 *   - 静态文件天然带 `Cache-Control` 语义，但我们用 `cache: "no-store"` 拉取，
 *     而且 SW 不缓存它（不在任何缓存规则里），所以永远是最新的；
 *   - 不依赖 Node 运行时读文件，`output: standalone` / 静态导出都能用。
 *
 * 哈希内容 = 构建时间 + 随机串：只要重新构建就一定变。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = process.cwd();
const target = join(root, "public", "build-hash.json");

const builtAt = new Date().toISOString();
const random = Math.random().toString(36).slice(2, 10);
const hash = `${builtAt}-${random}`;

mkdirSync(dirname(target), { recursive: true });
writeFileSync(
  target,
  JSON.stringify({ hash, builtAt }, null, 2) + "\n",
  "utf8",
);

console.log(`[build-hash] ${hash}`);
