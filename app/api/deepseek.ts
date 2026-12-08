import { getServerSideConfig } from "@/app/config/server";
import {
  DEEPSEEK_BASE_URL,
  ApiPath,
  ModelProvider,
  ServiceProvider,
} from "@/app/constant";
import { prettyObject } from "@/app/utils/format";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/app/api/auth";
import { isModelNotavailableInServer } from "@/app/utils/model";
import {
  DEEPSEEK_MAX_OUTPUT_TOKENS,
  normalizeDeepSeekModel,
  withThinkingDisabled,
} from "@/app/utils/deepseek-model";

const serverConfig = getServerSideConfig();

export async function handle(
  req: NextRequest,
  { params }: { params: { path: string[] } },
) {
  console.log("[DeepSeek Route] params ", params);

  if (req.method === "OPTIONS") {
    return NextResponse.json({ body: "OK" }, { status: 200 });
  }

  const authResult = auth(req, ModelProvider.DeepSeek);
  if (authResult.error) {
    return NextResponse.json(authResult, {
      status: 401,
    });
  }

  try {
    const response = await request(req);
    return response;
  } catch (e) {
    console.error("[DeepSeek] ", e);
    return NextResponse.json(prettyObject(e));
  }
}

async function request(req: NextRequest) {
  const controller = new AbortController();

  // alibaba use base url or just remove the path
  let path = `${req.nextUrl.pathname}`.replaceAll(ApiPath.DeepSeek, "");

  let baseUrl = serverConfig.deepseekUrl || DEEPSEEK_BASE_URL;

  if (!baseUrl.startsWith("http")) {
    baseUrl = `https://${baseUrl}`;
  }

  if (baseUrl.endsWith("/")) {
    baseUrl = baseUrl.slice(0, -1);
  }

  console.log("[Proxy] ", path);
  console.log("[Base Url]", baseUrl);

  const timeoutId = setTimeout(
    () => {
      controller.abort();
    },
    10 * 60 * 1000,
  );

  const fetchUrl = `${baseUrl}${path}`;
  /**
   * 转发请求时要保留原始的 Content-Type。
   *
   * 以前固定写 "application/json"：普通对话没问题，但 Files API 的上传是
   * multipart/form-data（带 boundary），写死 JSON 会让上游直接拒绝。
   */
  const contentType =
    req.headers.get("content-type") ??
    (req.method === "GET" ? undefined : "application/json");
  const isJson = !!contentType && contentType.includes("application/json");

  const fetchOptions: RequestInit = {
    headers: {
      ...(contentType ? { "Content-Type": contentType } : {}),
      Authorization: req.headers.get("Authorization") ?? "",
    },
    method: req.method,
    body: req.body,
    redirect: "manual",
    // @ts-ignore
    duplex: "half",
    signal: controller.signal,
  };

  /**
   * JSON 请求统一处理：
   *   1. 模型名兼容 —— 老配置里的 `deepseek-chat` / `deepseek-reasoner`
   *      映射成上游支持的名字（现在是唯一的 `deepseek-flash`），
   *      否则网关直接 400 invalid_request_error；
   *   2. 有 customModels 白名单时，按**映射后**的名字判定。
   *
   * multipart 上传（Files API）不能读 body，原样转发。
   */
  if (req.body && isJson) {
    try {
      const clonedBody = await req.text();
      let bodyText = clonedBody;
      let bodyModel: string | undefined;

      const jsonBody = JSON.parse(clonedBody) as { model?: string };
      bodyModel = jsonBody?.model;

      let touched = false;

      if (bodyModel) {
        const normalized = normalizeDeepSeekModel(bodyModel);
        if (normalized !== bodyModel) {
          console.log(`[DeepSeek] model remap ${bodyModel} -> ${normalized}`);
          jsonBody.model = normalized;
          bodyModel = normalized;
          touched = true;
        }
      }

      /**
       * 兜底关闭思考模式（DeepSeek 默认开启，effort=high）。
       * 客户端已经会传 thinking，这里只给没传的请求补上，
       * 确保任何调用方都不会意外触发一长串推理。
       */
      const isBetaPath = req.nextUrl.pathname.includes("/beta/");
      if (!isBetaPath) {
        const withThinking = withThinkingDisabled(jsonBody as any);
        if (withThinking.changed) {
          Object.assign(jsonBody, withThinking.body);
          touched = true;
        }
      }

      /**
       * 兜底：老客户端可能传了超过 DeepSeek 上限的 max_tokens（0~384K），
       * 超了直接 400，这里统一收敛到 393216。
       */
      const rawMaxTokens = Number((jsonBody as any)?.max_tokens);
      if (
        Number.isFinite(rawMaxTokens) &&
        rawMaxTokens > DEEPSEEK_MAX_OUTPUT_TOKENS
      ) {
        (jsonBody as any).max_tokens = DEEPSEEK_MAX_OUTPUT_TOKENS;
        touched = true;
      }

      if (touched) bodyText = JSON.stringify(jsonBody);

      fetchOptions.body = bodyText;

      // #1815 try to refuse some request to some models
      if (
        serverConfig.customModels &&
        bodyModel &&
        isModelNotavailableInServer(
          serverConfig.customModels,
          bodyModel,
          ServiceProvider.DeepSeek as string,
        )
      ) {
        return NextResponse.json(
          {
            error: true,
            message: `you are not allowed to use ${bodyModel} model`,
          },
          {
            status: 403,
          },
        );
      }
    } catch (e) {
      console.error(`[DeepSeek] filter`, e);
    }
  }
  try {
    const res = await fetch(fetchUrl, fetchOptions);

    // to prevent browser prompt for credentials
    const newHeaders = new Headers(res.headers);
    newHeaders.delete("www-authenticate");
    // to disable nginx buffering
    newHeaders.set("X-Accel-Buffering", "no");

    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: newHeaders,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}
