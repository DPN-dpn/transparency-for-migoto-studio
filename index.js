/**
 * index.js
 * 반투명 주입기 (Migoto Studio 플러그인 엔트리 포인트)
 */
import { openTransparencyManagerTab } from './ui/manager.js';

export default {
  activate(context) {
    context.logger?.info('반투명 주입기 플러그인이 활성화되었습니다.');

    context.ui.registerMenuItem({
      label: '반투명 주입기 열기',
      action: () => {
        context.logger?.debug('상단 메뉴를 통해 반투명 주입기 탭을 열었습니다.');
        openTransparencyManagerTab(context);
      },
    });

    if (typeof context.workspace?.onDidClearMemory === 'function') {
      context.workspace.onDidClearMemory(({ reason }) => {
        context.logger?.info(`[반투명 주입기] 워크스페이스 메모리 초기화 수신 (reason: ${reason})`);
      });
    }

    context.ui.showToast('반투명 주입기가 준비되었습니다. 상단 [플러그인] 메뉴에서 열 수 있습니다.', 'info');
  },

  deactivate(context) {
    context?.logger?.info('반투명 주입기 플러그인이 비활성화되었습니다.');
  },
};
