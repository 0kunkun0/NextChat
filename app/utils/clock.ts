/** 右上角时钟的格式化（纯函数，便于单测） */
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

/**
 * `MM月DD日 星期D HH:MM`，跟随**设备本地时间**。
 *
 * 注意第二位是**月份**：以前写成 YY（年份后两位），2026 年就显示成「26月」。
 */
export function formatClock(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const month = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const weekday = WEEKDAYS[date.getDay()];
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  return `${month}月${dd}日 星期${weekday} ${hh}:${mm}`;
}
