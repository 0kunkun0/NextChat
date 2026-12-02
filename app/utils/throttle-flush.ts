/**
 * 流式输出时的「提交节流器」。
 *
 * 为什么需要：每来一个 token 就会 `flush()` 一次 store，进而触发整棵聊天树
 * 重新渲染（React 协调 + 各种 useMemo）。在 iPhone / 低配安卓上，这个频率
 * 足以让 Safari 因为内存压力把页面重载（“此网站已重新载入”）。
 *
 * 策略：一帧内最多提交一次（低配再放宽到 ~120ms），但**最后一次内容一定要落**：
 *   - `schedule()` 合并高频调用；
 *   - `flushNow()` 用于生成结束 / 出错，立即提交，保证内容完整。
 */
export type ThrottledFlush = {
  /** 请求一次提交（高频调用会被合并） */
  schedule: () => void;
  /** 立刻提交（生成结束时用） */
  flushNow: () => void;
  /** 取消未执行的排期（组件卸载 / 中断时用） */
  dispose: () => void;
  /** 是否还有未提交的内容 */
  hasPending: () => boolean;
};

/**
 * @param run 真正执行提交的函数
 * @param delayMs 两次提交之间的最小间隔
 */
export function createThrottledFlush(
  run: () => void,
  delayMs = 100,
): ThrottledFlush {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;

  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const fire = () => {
    clear();
    if (!pending) return;
    pending = false;
    try {
      run();
    } catch (e) {
      console.error("[Throttle] flush failed", e);
    }
  };

  return {
    schedule() {
      pending = true;
      if (timer !== null) return;
      // 用 setTimeout 而不是 requestAnimationFrame：
      // 后台标签页里 rAF 会被暂停，定时器至少还能（被节流地）跑。
      timer = setTimeout(fire, delayMs);
    },
    flushNow() {
      pending = true;
      fire();
    },
    dispose() {
      pending = false;
      clear();
    },
    hasPending() {
      return pending;
    },
  };
}
