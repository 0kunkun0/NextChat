import { formatClock } from "../app/utils/clock";

describe("formatClock（右上角时间格式）", () => {
  test("YY月DD日 星期D HH:MM", () => {
    // 2026-12-05 是周六
    expect(formatClock(new Date(2026, 11, 5, 8, 7))).toBe(
      "26月05日 星期六 08:07",
    );
    // 补零
    expect(formatClock(new Date(2026, 0, 9, 0, 0))).toBe(
      "26月09日 星期五 00:00",
    );
    expect(formatClock(new Date(2025, 5, 15, 12, 30))).toBe(
      "25月15日 星期日 12:30",
    );
    expect(formatClock(new Date(2025, 5, 16, 23, 59))).toBe(
      "25月16日 星期一 23:59",
    );
  });
});
