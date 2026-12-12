/**
 * DeepSeek `latest_reminder` 消息的拼装与注入。
 *
 * DeepSeek 网页端会在每轮 user 消息前插一条这样的消息：
 *   <date>,<weekday>,<location>,<platform>,<language>
 *   例：2026-11-09,星期一,新加坡,Web,中文
 *
 * API 侧要求：
 *   - content 必须是字符串；
 *   - 这条消息后面必须紧跟它所属的 user 消息；
 *   - 不能夹在 tool_use 与 tool_result 之间；
 *   - 历史里的同类消息建议一起回传（ improve context cache hit）。
 *
 * 本项目只在 DeepSeekApi.chat() 组装请求时调用这里的注入函数，
 * 因此不会污染会话记录（session.messages 里没有这个角色）。
 */

export type LatestReminderLanguage = "中文" | "English";

export type LatestReminderConfig = {
  /** 是否启用；关闭时 buildLatestReminderContent 返回 null */
  enabled: boolean;
  /** 年，0 表示用当天 */
  year: number;
  /** 月，1~12；0 表示用当天 */
  month: number;
  /** 日，1~31；0 表示用当天 */
  day: number;
  /** 语言取值就是语言自身的写法 */
  language: LatestReminderLanguage;
  /** 所在地，可为空，也可包含逗号 */
  location: string;
};

export const DEFAULT_LATEST_REMINDER: LatestReminderConfig = {
  enabled: false,
  year: 0,
  month: 0,
  day: 0,
  language: "中文",
  location: "",
};

/** 平台固定为 Web（这个 fork 是网页部署，没有 App 端） */
export const LATEST_REMINDER_PLATFORM = "Web";

const WEEKDAYS: Record<LatestReminderLanguage, string[]> = {
  中文: ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"],
  English: [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ],
};

/**
 * 老配置（或面具里没写过这个字段）可能缺字段，统一补齐成合法配置。
 * 不修改入参。
 */
export function normalizeLatestReminder(
  config?: Partial<LatestReminderConfig> | null,
): LatestReminderConfig {
  const language: LatestReminderLanguage =
    config?.language === "English" ? "English" : "中文";
  return {
    enabled: !!config?.enabled,
    year: normalizePart(config?.year),
    month: normalizePart(config?.month),
    day: normalizePart(config?.day),
    language,
    location:
      typeof config?.location === "string"
        ? config.location
        : DEFAULT_LATEST_REMINDER.location,
  };
}

function normalizePart(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

type ReminderDate = { year: number; month: number; day: number };

/**
 * 解析用户填写的年/月/日。
 *
 * 星期几完全由这里算出来，不让用户填，避免出现「2026-02-30,星期五」这种
 * 自相矛盾的内容。任意一个字段缺失 / 非法就整体回退到当天日期。
 *
 * 用本地时间：用户理解的「今天」是设备所在时区的今天。
 */
export function resolveReminderDate(
  config: Partial<LatestReminderConfig> | null | undefined,
  now: Date = new Date(),
): ReminderDate {
  const year = normalizePart(config?.year);
  const month = normalizePart(config?.month);
  const day = normalizePart(config?.day);

  if (
    year >= 1000 &&
    year <= 9999 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= 31
  ) {
    const candidate = new Date(year, month - 1, day);
    if (
      candidate.getFullYear() === year &&
      candidate.getMonth() === month - 1 &&
      candidate.getDate() === day
    ) {
      return { year, month, day };
    }
  }

  return {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
  };
}

/** `YYYY-MM-DD`，月日补零 */
export function formatReminderDate({ year, month, day }: ReminderDate): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(
    2,
    "0",
  )}-${String(day).padStart(2, "0")}`;
}

/** 由日期算星期几，用语言自身的写法 */
export function computeWeekday(
  year: number,
  month: number,
  day: number,
  language: LatestReminderLanguage,
): string {
  const index = new Date(year, month - 1, day).getDay();
  return (WEEKDAYS[language] ?? WEEKDAYS["中文"])[index];
}

/**
 * 拼出 latest_reminder 的 content。
 * 未启用时返回 null，调用方据此跳过注入。
 */
export function buildLatestReminderContent(
  config: Partial<LatestReminderConfig> | null | undefined,
  now: Date = new Date(),
): string | null {
  const cfg = normalizeLatestReminder(config);
  if (!cfg.enabled) return null;

  const dateParts = resolveReminderDate(cfg, now);
  const date = formatReminderDate(dateParts);
  const weekday = computeWeekday(
    dateParts.year,
    dateParts.month,
    dateParts.day,
    cfg.language,
  );
  const location = cfg.location.trim();

  return [date, weekday, location, LATEST_REMINDER_PLATFORM, cfg.language].join(
    ",",
  );
}

export type LatestReminderMessage = {
  role: "latest_reminder";
  content: string;
};

/**
 * 在每一条 user 消息正前方插入一条 latest_reminder。
 *
 * - 历史轮次也带上（文档推荐，提高上下文缓存命中）；
 * - content 为 null 时原样返回，不复制、不改动；
 * - 不改传入的数组 / 消息对象。
 */
export function injectLatestReminder<T extends { role: string }>(
  messages: T[],
  content: string | null | undefined,
): Array<T | LatestReminderMessage> {
  if (!content) return messages;

  const result: Array<T | LatestReminderMessage> = [];
  for (const message of messages) {
    if (message.role === "user") {
      result.push({ role: "latest_reminder", content });
    }
    result.push(message);
  }
  return result;
}
