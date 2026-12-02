/* eslint-disable @next/next/no-page-custom-font */
import "./styles/globals.scss";
import "./styles/markdown.scss";
import "./styles/highlight.scss";
import { getClientConfig } from "./config/client";
import type { Metadata, Viewport } from "next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { GoogleTagManager, GoogleAnalytics } from "@next/third-parties/google";
import { getServerSideConfig } from "./config/server";
import { SwVersionWatcher } from "./components/sw-version-watcher";

export const metadata: Metadata = {
  title: "NextChat",
  description: "Your personal ChatGPT Chat Bot.",
  appleWebApp: {
    title: "NextChat",
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafafa" },
    { media: "(prefers-color-scheme: dark)", color: "#151515" },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const serverConfig = getServerSideConfig();

  return (
    <html lang="en">
      <head>
        <meta name="config" content={JSON.stringify(getClientConfig())} />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"
        />
        <link
          rel="manifest"
          href="/site.webmanifest"
          crossOrigin="use-credentials"
        ></link>
        {/*
          只在生产环境注册 Service Worker。
          开发时（next dev / HMR）chunk 名和模块图一直在变，SW 缓存里的旧 chunk
          配上新页面，dynamic import 会拿到已被删除的模块，直接报
          "Cannot read properties of undefined (reading 'call')"。
        */}
        {process.env.NODE_ENV === "production" ? (
          <script src="/serviceWorkerRegister.js" defer></script>
        ) : (
          /*
           开发环境反过来主动清一次：之前注册过的 SW 还会继续拦截请求，
           不清掉的话就算不再注册，旧缓存仍然会让 dev 一直炸。
          */
          <script
            dangerouslySetInnerHTML={{
              __html:
                "(function(){try{" +
                "if(navigator.serviceWorker){navigator.serviceWorker.getRegistrations()" +
                ".then(function(rs){rs.forEach(function(r){r.unregister()})}).catch(function(){})}" +
                "if(window.caches){caches.keys().then(function(ks){ks.forEach(function(k){" +
                "if(k.indexOf('chatgpt-next-web')>=0)caches.delete(k)})}).catch(function(){})}" +
                "}catch(e){}})()",
            }}
          />
        )}
        {/*
          首屏兜底背景色：CSS 还没下载完 / PWA 冷启动时先铺上正确的底色，
          否则会闪一下白屏（深色主题下尤其明显）
        */}
        <style
          dangerouslySetInnerHTML={{
            __html:
              "html,body{margin:0;background-color:#fafafa}" +
              "@media (prefers-color-scheme:dark){html,body{background-color:#151515}}" +
              // 静态启动动画：不依赖 JS，HTML 一画出来就有东西看
              "#boot-splash{position:fixed;inset:0;z-index:99999;display:flex;" +
              "align-items:center;justify-content:center;background-color:#fafafa;" +
              "transition:opacity .2s ease}" +
              "@media (prefers-color-scheme:dark){#boot-splash{background-color:#151515}}" +
              "#boot-splash i{width:28px;height:28px;border-radius:50%;" +
              "border:3px solid rgba(128,128,128,.25);border-top-color:#1d93ab;" +
              "animation:boot-spin .8s linear infinite}" +
              "@keyframes boot-spin{to{transform:rotate(360deg)}}" +
              // React 挂载后给 <html> 加 .app-ready，用 CSS 把它藏起来。
              // 千万不要用 JS 把这个节点 remove 掉：它是 React 渲染的，
              // 手动删会破坏 React 的 DOM 引用，随后 commit 阶段就会抛
              // "insertBefore / removeChild: node is not a child of this node"
              "html.app-ready #boot-splash{display:none}" +
              // 万一 JS 彻底没跑起来（离线 / 老浏览器），10 秒后也让它自己淡出
              "#boot-splash{animation:boot-bail .3s ease 10s forwards}" +
              "@keyframes boot-bail{to{opacity:0;visibility:hidden}}",
          }}
        />
        {/*
          启动看门狗（纯内联脚本，先于应用 JS 执行）。

          低配设备上偶尔会出现「一直卡在加载动画」：主线程被长任务堵住、
          JS chunk 加载失败、或者 Service Worker 缓存了旧 HTML 引用了已删除的
          chunk —— 这些情况 React 都还没接管，页面只能干等。

          这里做三件事：
            1. 记录启动时刻，供应用侧打点；
            2. 20s 还没 ready → 显示兜底面板（可手动重载 / 清缓存重载）；
            3. 45s 还没 ready（前台 + 有网）→ 自动清一次缓存并重载，
               带 sessionStorage 防循环。
        */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){" +
              'var READY="app-ready",GUARD="boot-recovery-at";' +
              "var startedAt=Date.now();window.__bootStartedAt=startedAt;" +
              "function ready(){return document.documentElement.classList.contains(READY)}" +
              "function log(m){try{console.warn('[Boot] '+m)}catch(e){}}" +
              "function clearAndReload(reason){" +
              "log('recovering: '+reason);" +
              "try{if(navigator.serviceWorker){navigator.serviceWorker.getRegistrations()" +
              ".then(function(rs){rs.forEach(function(r){r.unregister()})}).catch(function(){})}}catch(e){}" +
              "var done=false;function reload(){if(done)return;done=true;location.reload()}" +
              "try{if(window.caches){caches.keys().then(function(keys){" +
              "return Promise.all(keys.map(function(k){return caches.delete(k)}))" +
              "}).then(reload).catch(reload);setTimeout(reload,1500);return}}catch(e){}" +
              "reload()}" +
              "function showFallback(){" +
              "if(ready()||document.getElementById('boot-fallback'))return;" +
              "var host=document.createElement('div');host.id='boot-fallback';" +
              "host.setAttribute('style','position:fixed;inset:0;z-index:2147483646;" +
              "display:flex;flex-direction:column;align-items:center;justify-content:center;" +
              "gap:16px;padding:24px;text-align:center;background:#151515;color:#eee;" +
              "font-family:system-ui,-apple-system,sans-serif;font-size:14px;line-height:1.6');" +
              "host.innerHTML='<div style=\"font-size:15px;font-weight:600\">启动好像卡住了</div>'" +
              "'<div style=\"opacity:.75\">可能是旧缓存或网络问题。清理缓存后会自动重新加载。</div>';" +
              "var row=document.createElement('div');row.setAttribute('style','display:flex;gap:12px;flex-wrap:wrap;justify-content:center');" +
              "function btn(label,primary,fn){var b=document.createElement('button');b.textContent=label;" +
              "b.setAttribute('style','padding:8px 16px;border-radius:8px;cursor:pointer;font-size:14px;" +
              "border:1px solid rgba(255,255,255,.25);background:'+(primary?'#1d93ab':'transparent')+';color:#fff');" +
              "b.onclick=fn;return b}" +
              "row.appendChild(btn('重新加载',false,function(){location.reload()}));" +
              "row.appendChild(btn('清理缓存并重新加载',true,function(){clearAndReload('user')}));" +
              "host.appendChild(row);" +
              "var again=document.createElement('button');again.textContent='继续等待';" +
              "again.setAttribute('style','background:none;border:none;color:#8ab;cursor:pointer;font-size:13px');" +
              "again.onclick=function(){host.remove()};host.appendChild(again);" +
              "document.body&&document.body.appendChild(host)}" +
              "setTimeout(function(){if(!ready())showFallback()},20000);" +
              "window.addEventListener('error',function(e){" +
              "var t=e&&(e.message||(e.target&&e.target.src));" +
              "if(!/ChunkLoadError|Loading chunk|Failed to fetch dynamically|dynamically imported module/i.test(String(t)))return;" +
              "if(ready())return;" +
              "var last=0;try{last=Number(sessionStorage.getItem(GUARD))||0}catch(e){}" +
              "if(last&&Date.now()-last<60000)return;" +
              "try{sessionStorage.setItem(GUARD,String(Date.now()))}catch(e){}" +
              "clearAndReload('chunk load error')},true);" +
              "})()",
          }}
        />
      </head>
      <body>
        {children}
        {/*
          React 挂载前先盖一层纯 CSS 的启动动画：
          老设备上 JS 解析 / 水合要一两秒，这段时间至少不是白屏。
          注意：这个节点由 React 渲染并管理，只能通过 CSS 隐藏（html.app-ready），
          不能在外部 remove，否则会破坏 React 的 DOM 树导致整页崩溃。
        */}
        <div id="boot-splash" aria-hidden="true">
          <i />
        </div>
        {/* 构建标识比对：部署了新版本就自动清 SW 缓存并刷新（可在设置里关） */}
        <SwVersionWatcher />
        {serverConfig?.isVercel && (
          <>
            <SpeedInsights />
          </>
        )}
        {serverConfig?.gtmId && (
          <>
            <GoogleTagManager gtmId={serverConfig.gtmId} />
          </>
        )}
        {serverConfig?.gaId && (
          <>
            <GoogleAnalytics gaId={serverConfig.gaId} />
          </>
        )}
      </body>
    </html>
  );
}
