import { useEffect, useState } from "react";

import { useAppConfig } from "../store";
import { formatClock } from "../utils/clock";

/**
 * 页面右上角的小时钟：`YY月DD日 星期D HH:MM`。
 *
 * - 跟随**设备本地时间**（不是服务端时区）；
 * - 固定在右上角、`pointer-events: none`，不挡任何按钮；
 * - 设置里「显示右上角时间」可关（默认开启）；
 * - 首帧不渲染，避免 SSR / 客户端时间不一致导致 hydration 报错。
 */

export function TopClock() {
  const config = useAppConfig();
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    if (config.showTopClock === false) return;

    setNow(new Date());

    // 每 10s 刷一次：分钟变化最多延迟 10s，代价可以忽略
    let timer: ReturnType<typeof setInterval> | undefined;
    const tick = () => {
      const next = new Date();
      setNow(next);
      // 对齐到下一个整分钟，避免显示滞后
      const delay = (60 - next.getSeconds()) * 1000 - next.getMilliseconds();
      timer = setTimeout(tick, Math.max(5_000, delay));
    };
    tick();

    return () => {
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.showTopClock]);

  if (config.showTopClock === false || !now) return null;

  return (
    <div className="top-clock" aria-hidden="true">
      {formatClock(now)}
    </div>
  );
}
