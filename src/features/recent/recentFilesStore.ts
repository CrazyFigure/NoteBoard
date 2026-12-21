// NoteBoard 最近打开弹窗全局状态（轻量 Store，供欢迎页、加号菜单与移动端共享触发）

import { create } from 'zustand';

interface RecentFilesState {
  modalOpen: boolean;
  openRecentModal: () => void;
  closeRecentModal: () => void;
  toggleRecentModal: () => void;
}

export const useRecentFilesStore = create<RecentFilesState>((set) => ({
  modalOpen: false,
  openRecentModal: () => set({ modalOpen: true }),
  closeRecentModal: () => set({ modalOpen: false }),
  toggleRecentModal: () => set((state) => ({ modalOpen: !state.modalOpen })),
}));
