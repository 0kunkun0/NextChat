import { ApiPath } from "@/app/constant";
import { NextRequest } from "next/server";
import { handle as openaiHandler } from "../../openai";
import { handle as azureHandler } from "../../azure";
import { handle as googleHandler } from "../../google";
import { handle as anthropicHandler } from "../../anthropic";
import { handle as baiduHandler } from "../../baidu";
import { handle as bytedanceHandler } from "../../bytedance";
import { handle as alibabaHandler } from "../../alibaba";
import { handle as moonshotHandler } from "../../moonshot";
import { handle as stabilityHandler } from "../../stability";
import { handle as iflytekHandler } from "../../iflytek";
import { handle as deepseekHandler } from "../../deepseek";
import { handle as siliconflowHandler } from "../../siliconflow";
import { handle as xaiHandler } from "../../xai";
import { handle as chatglmHandler } from "../../glm";
import { handle as proxyHandler } from "../../proxy";
import { handle as ai302Handler } from "../../302ai";
import {
  checkQuota,
  quotaExceededResponse,
} from "@/app/utils/server/quota-gate";
import { withUsageTracking } from "@/app/utils/server/usage-tracking";

async function dispatch(
  req: NextRequest,
  { params }: { params: { provider: string; path: string[] } },
) {
  const apiPath = `/api/${params.provider}`;
  console.log(`[${params.provider} Route] params `, params);
  switch (apiPath) {
    case ApiPath.Azure:
      return azureHandler(req, { params });
    case ApiPath.Google:
      return googleHandler(req, { params });
    case ApiPath.Anthropic:
      return anthropicHandler(req, { params });
    case ApiPath.Baidu:
      return baiduHandler(req, { params });
    case ApiPath.ByteDance:
      return bytedanceHandler(req, { params });
    case ApiPath.Alibaba:
      return alibabaHandler(req, { params });
    // case ApiPath.Tencent: using "/api/tencent"
    case ApiPath.Moonshot:
      return moonshotHandler(req, { params });
    case ApiPath.Stability:
      return stabilityHandler(req, { params });
    case ApiPath.Iflytek:
      return iflytekHandler(req, { params });
    case ApiPath.DeepSeek:
      return deepseekHandler(req, { params });
    case ApiPath.XAI:
      return xaiHandler(req, { params });
    case ApiPath.ChatGLM:
      return chatglmHandler(req, { params });
    case ApiPath.SiliconFlow:
      return siliconflowHandler(req, { params });
    case ApiPath.OpenAI:
      return openaiHandler(req, { params });
    case ApiPath["302.AI"]:
      return ai302Handler(req, { params });
    default:
      return proxyHandler(req, { params });
  }
}

/**
 * 所有 provider 请求的统一入口：**先查当日 token 额度，再转发**。
 *
 * 额度由服务端判定（登录账号按账号限额、未登录按 IP），客户端绕过不了；
 * 拿不到 Upstash 配置时 checkQuota 返回 null，等同于不限制（保持老部署可用）。
 */
async function handle(
  req: NextRequest,
  ctx: { params: { provider: string; path: string[] } },
) {
  let gate = null;
  try {
    gate = await checkQuota(req);
  } catch (e) {
    // 配额系统自身出错不应该把正常请求打死
    console.warn("[Quota] gate failed, allowing request", e);
  }

  if (gate && !gate.allowed) {
    return quotaExceededResponse(gate);
  }

  /**
   * 已登录账号免访问密码：在这里（异步路由里）校验一次会话，
   * 用内部请求头告诉同步的 auth() 放行。客户端自己传的同名头会被覆盖。
   */
  try {
    const { readSessionCookie, verifySession } = await import(
      "@/app/utils/server/session"
    );
    const session = await verifySession(
      readSessionCookie(req.headers.get("cookie")),
    );
    req.headers.set("x-account-session", session?.u ? "1" : "0");
  } catch (e) {
    console.warn("[Auth] session precheck failed", e);
    req.headers.set("x-account-session", "0");
  }

  const response = await dispatch(req, ctx);
  if (!gate) return response;

  // 透明转发 + 旁路统计本次用量（SSE 与 JSON 都支持）
  return withUsageTracking(response, gate.principal);
}

export const GET = handle;
export const POST = handle;

export const runtime = "edge";
export const preferredRegion = [
  "arn1",
  "bom1",
  "cdg1",
  "cle1",
  "cpt1",
  "dub1",
  "fra1",
  "gru1",
  "hnd1",
  "iad1",
  "icn1",
  "kix1",
  "lhr1",
  "pdx1",
  "sfo1",
  "sin1",
  "syd1",
];
