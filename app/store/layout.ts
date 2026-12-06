import { create } from "zustand";

/**
 * 布局状态（不持久化）。
 *
 * 侧边栏默认收起 —— 和 DeepSeek 官方 demo 的交互一致：左上角一个按钮，
 * 点开才展开。每次打开页面都从「收起」开始，避免上次忘关就一直占着屏幕。
 *
 * 不用 config store：那是持久化的用户设置，这里只是当前会话的临时状态。
 */
type LayoutState = {
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
};

export const useLayoutStore = create<LayoutState>((set) => ({
  sidebarOpen: false,
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
}));
