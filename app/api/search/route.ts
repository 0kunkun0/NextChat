import { NextRequest, NextResponse } from "next/server";

import { getServerSideConfig } from "@/app/config/server";
import { normalizeSearchResults } from "@/app/utils/web-search";

export const runtime = "nodejs";

/**
 * 网页搜索代理：客户端只把问题发过来，API Key 留在服务端。
 *
 * 对应 DeepSeek `POST /v1/tools/search`（见 api-docs.deepseek.com/zh-cn/api/search/）：
 *   { query, count, ori_question, need_content }
 */

const DEFAULT_BASE_URL = "https://api.deepseek.com";
const MAX_COUNT = 10;

function resolveConfig() {
  const serverConfig = getServerSideConfig();
  const apiKey = (serverConfig.deepseekApiKey ?? "").trim();
  const baseUrl = (serverConfig.deepseekUrl ?? DEFAULT_BASE_URL)
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1$/, "");
  return { apiKey, baseUrl };
}

export async function POST(req: NextRequest) {
  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid-body" }, { status: 400 });
  }

  const query = String(body?.query ?? "")
    .trim()
    .slice(0, 128);
  if (!query) {
    return NextResponse.json({ error: "empty-query" }, { status: 400 });
  }

  const requested = Number(body?.count);
  const count = Number.isFinite(requested)
    ? Math.min(MAX_COUNT, Math.max(1, Math.floor(requested)))
    : 6;

  const { apiKey, baseUrl } = resolveConfig();
  if (!apiKey) {
    return NextResponse.json(
      { error: "search-not-configured", results: [] },
      { status: 503 },
    );
  }

  try {
    const res = await fetch(`${baseUrl}/v1/tools/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query,
        count,
        ori_question: query,
        need_content: false,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.warn("[Search] upstream failed", res.status, text.slice(0, 200));
      return NextResponse.json(
        {
          error: `upstream-${res.status}`,
          results: [],
        },
        { status: 502 },
      );
    }

    const data = await res.json().catch(() => null);
    return NextResponse.json({
      query,
      results: normalizeSearchResults(data, count),
    });
  } catch (e) {
    console.error("[Search] request failed", e);
    return NextResponse.json(
      {
        error: `search-failed: ${(e as Error)?.message ?? "unknown"}`,
        results: [],
      },
      { status: 502 },
    );
  }
}
