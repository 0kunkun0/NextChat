import {
  buildLatestReminderContent,
  computeWeekday,
  DEFAULT_LATEST_REMINDER,
  formatReminderDate,
  injectLatestReminder,
  LATEST_REMINDER_PLATFORM,
  normalizeLatestReminder,
  resolveReminderDate,
} from "../app/utils/latest-reminder";

const enabled = (patch: Record<string, any> = {}) => ({
  ...DEFAULT_LATEST_REMINDER,
  enabled: true,
  ...patch,
});

describe("latest_reminder 星期算法", () => {
  test("中文星期几与文档示例一致", () => {
    // 文档示例：2026-11-09 星期一
    expect(computeWeekday(2026, 11, 9, "中文")).toBe("星期一");
    expect(computeWeekday(2026, 11, 10, "中文")).toBe("星期二");
    expect(computeWeekday(2026, 12, 12, "中文")).toBe("星期六");
    expect(computeWeekday(2026, 11, 8, "中文")).toBe("星期日");
  });

  test("英文星期几用英文书写", () => {
    expect(computeWeekday(2026, 11, 9, "English")).toBe("Monday");
    expect(computeWeekday(2026, 12, 12, "English")).toBe("Saturday");
  });

  test("日期补零", () => {
    expect(formatReminderDate({ year: 2026, month: 1, day: 9 })).toBe(
      "2026-01-09",
    );
  });
});

describe("latest_reminder 日期解析", () => {
  const now = new Date(2026, 11, 12); // 本地时间 2026-12-12

  test("用户填了合法日期就用它", () => {
    expect(
      resolveReminderDate(enabled({ year: 2026, month: 11, day: 9 }), now),
    ).toEqual({
      year: 2026,
      month: 11,
      day: 9,
    });
  });

  test("非法日期（2月30日 / 13月 / 0日）回退到当天", () => {
    expect(
      resolveReminderDate(enabled({ year: 2026, month: 2, day: 30 }), now),
    ).toEqual({ year: 2026, month: 12, day: 12 });
    expect(
      resolveReminderDate(enabled({ year: 2026, month: 13, day: 1 }), now),
    ).toEqual({ year: 2026, month: 12, day: 12 });
    expect(resolveReminderDate(enabled(), now)).toEqual({
      year: 2026,
      month: 12,
      day: 12,
    });
  });

  test("老配置缺字段时按默认值（0 = 当天）处理", () => {
    expect(resolveReminderDate({ enabled: true } as any, now)).toEqual({
      year: 2026,
      month: 12,
      day: 12,
    });
  });
});

describe("latest_reminder 内容拼装", () => {
  const now = new Date(2026, 10, 9);

  test("未启用时不生成内容", () => {
    expect(buildLatestReminderContent(DEFAULT_LATEST_REMINDER, now)).toBeNull();
    expect(buildLatestReminderContent(undefined, now)).toBeNull();
  });

  test("完整格式与文档示例一致", () => {
    expect(
      buildLatestReminderContent(
        enabled({
          year: 2026,
          month: 11,
          day: 9,
          location: "新加坡",
          language: "中文",
        }),
        now,
      ),
    ).toBe("2026-11-09,星期一,新加坡,Web,中文");
  });

  test("location 为空时保留空字段，可含逗号", () => {
    expect(
      buildLatestReminderContent(
        enabled({ year: 2026, month: 11, day: 9, location: "" }),
        now,
      ),
    ).toBe("2026-11-09,星期一,,Web,中文");

    expect(
      buildLatestReminderContent(
        enabled({ year: 2026, month: 11, day: 9, location: "中国, 上海" }),
        now,
      ),
    ).toBe("2026-11-09,星期一,中国, 上海,Web,中文");
  });

  test("语言切换同时影响星期几和结尾字段", () => {
    expect(
      buildLatestReminderContent(
        enabled({
          year: 2026,
          month: 11,
          day: 9,
          location: "Singapore",
          language: "English",
        }),
        now,
      ),
    ).toBe("2026-11-09,Monday,Singapore,Web,English");
  });

  test("平台固定为 Web", () => {
    expect(LATEST_REMINDER_PLATFORM).toBe("Web");
  });

  test("normalize 补齐老配置并忽略非法 language", () => {
    expect(normalizeLatestReminder({ location: 123 } as any)).toEqual({
      enabled: false,
      year: 0,
      month: 0,
      day: 0,
      language: "中文",
      location: "",
    });
    expect(
      normalizeLatestReminder({ language: "Français" } as any).language,
    ).toBe("中文");
  });
});

describe("latest_reminder 消息注入", () => {
  const messages = [
    { role: "system", content: "sys" },
    { role: "user", content: "q1" },
    { role: "assistant", content: "a1" },
    { role: "user", content: "q2" },
  ];

  test("每条 user 消息前紧跟一条 latest_reminder", () => {
    const out = injectLatestReminder(messages, "META");
    expect(out.map((m) => [m.role, m.content])).toEqual([
      ["system", "sys"],
      ["latest_reminder", "META"],
      ["user", "q1"],
      ["assistant", "a1"],
      ["latest_reminder", "META"],
      ["user", "q2"],
    ]);
  });

  test("没有内容时原样返回同一数组，且不改动入参", () => {
    expect(injectLatestReminder(messages, null)).toBe(messages);
    expect(injectLatestReminder(messages, "")).toBe(messages);
    const out = injectLatestReminder(messages, "META");
    expect(messages).toHaveLength(4);
    expect(out).not.toBe(messages);
  });

  test("content 始终是字符串（即使原消息是数组也不受影响）", () => {
    const multimodal = [
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ];
    const out = injectLatestReminder(multimodal, "META");
    expect(out[0]).toEqual({ role: "latest_reminder", content: "META" });
    expect(typeof out[0].content).toBe("string");
  });
});
