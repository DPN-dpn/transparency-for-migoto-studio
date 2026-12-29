/**
 * ui/manager.js
 * 반투명 주입기 메인 탭 컨트롤러
 * - INI 및 텍스처 파일 스캔/로드, 기존 반투명 구문 자동 감지
 * - 메모리 내 세트 편집 상태 관리
 * - 적용 시 context.editor.proposeChanges 인라인 Diff 검토 후 반영
 * - 워크스페이스 생명주기(폴더 변경, 파일 저장, 메모리 초기화) 동기화
 */
import '../style.css';
import {
  toElement,
  scanIniFiles,
  scanTextureFiles,
  scanHlslFiles,
  generateId,
} from '../core/utils.js';
import { parseIniForTransparency } from '../core/parser.js';
import { generateModifiedIni, validateSet } from '../core/generator.js';
import { createToolbar } from '../components/toolbar.js';
import { createSetListPane } from './set_list.js';
import { createSetEditorPane } from './set_editor.js';

function cloneSets(sets) {
  return (sets || []).map(s => ({
    ...s,
    selectedDrawIds: [...(s.selectedDrawIds || [])],
  }));
}

export async function renderTransparencyManagerTab(container, context) {
  let iniFiles = await scanIniFiles(context);
  let currentIniPath = iniFiles.length > 0 ? iniFiles[0].path : null;
  let isApplying = false;

  function isSamePath(a, b) {
    if (!a || !b) return false;
    return a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
  }

  async function loadIniContent() {
    // 현재 에디터에 열려 있는 파일과 동일하면 메모리상 최신 텍스트(미저장 변경 포함)를 우선 사용
    const activeFile = context.workspace?.getCurrentFile?.();
    if (
      activeFile?.path &&
      currentIniPath &&
      isSamePath(activeFile.path, currentIniPath) &&
      typeof context.editor?.getText === 'function'
    ) {
      const editorText = context.editor.getText();
      if (typeof editorText === 'string' && editorText.length > 0) {
        return editorText;
      }
    }

    if (currentIniPath && typeof context.workspace?.readTextFile === 'function') {
      try {
        return await context.workspace.readTextFile(currentIniPath);
      } catch (err) {
        context.logger?.warn('readTextFile 실패, 에디터 텍스트로 대체:', err);
      }
    }
    return typeof context.editor?.getText === 'function' ? context.editor.getText() : '';
  }

  function applyContentToEditorMemory(newContent) {
    if (typeof context.editor?.setText === 'function') {
      context.editor.setText(newContent);
    }
  }

  const hasInitialFolder = Boolean(context.workspace?.getCurrentFolder?.());
  const initialText = hasInitialFolder || currentIniPath ? await loadIniContent() : '';
  const initialDoc = parseIniForTransparency(initialText);
  const initialTextures = hasInitialFolder
    ? await scanTextureFiles(context, currentIniPath)
    : [];
  const initialHlslFiles = hasInitialFolder
    ? await scanHlslFiles(context, currentIniPath)
    : [];

  const state = {
    currentIniPath,
    doc: initialDoc,
    textureFiles: initialTextures,
    hlslFiles: initialHlslFiles,
    sets: cloneSets(initialDoc.detectedSets),
    selectedSetId: initialDoc.detectedSets.length > 0 ? initialDoc.detectedSets[0].id : null,
  };

  function createNewSet() {
    const idx = state.sets.length + 1;
    const defaultRes =
      state.doc?.textureResources?.length > 0 ? state.doc.textureResources[0].name : '';

    const newSet = {
      id: generateId('set'),
      name: `반투명 세트 #${idx}`,
      isDetected: false,
      mode: 'custom_shader',
      isAdvanced: false,
      selectedDrawIds: [],
      shaderPrefix: 'CustomShaderTransparency',
      blendMode: 'ADD BLEND_FACTOR INV_BLEND_FACTOR',
      alphaMode: '',
      psFile: '',
      blendUniform: true,
      blendR: 0.8,
      blendG: 0.8,
      blendB: 0.8,
      blendA: 1.0,
      handlingSkip: true,
      cullNone: false,
      depthWriteZero: false,
      depthFunc: '',
      alphaToCoverageFalse: false,
      stencilDisable: false,
      skipShadowDepth: false,
      keepDrawComment: true,
      ttlAlpha: 0.8,
      keepTtlDrawComment: true,
      includeOpaqueInTtl: true,
      textureSourceType: defaultRes ? 'existing' : 'file',
      textureResource: defaultRes,
      textureFilePath:
        !defaultRes && state.textureFiles.length > 0
          ? state.textureFiles[0].relativePath
          : '',
      maskChannel: 3,
      maskInvert: 0,
    };

    state.sets.push(newSet);
    state.selectedSetId = newSet.id;
    renderAll();
  }

  function deleteSet(setId) {
    const idx = state.sets.findIndex(s => s.id === setId);
    if (idx === -1) return;
    state.sets.splice(idx, 1);
    if (state.selectedSetId === setId) {
      state.selectedSetId = state.sets[idx]?.id || state.sets[idx - 1]?.id || null;
    }
    renderAll();
  }

  async function refreshTextures() {
    const hasFolder = Boolean(context.workspace?.getCurrentFolder?.());
    state.textureFiles = hasFolder ? await scanTextureFiles(context, currentIniPath) : [];
  }

  async function refreshHlslFiles() {
    const hasFolder = Boolean(context.workspace?.getCurrentFolder?.());
    state.hlslFiles = hasFolder ? await scanHlslFiles(context, currentIniPath) : [];
  }

  async function reloadFromText(raw, silent = false) {
    const doc = parseIniForTransparency(raw);
    await Promise.all([refreshTextures(), refreshHlslFiles()]);
    state.currentIniPath = currentIniPath;
    state.doc = doc;
    state.sets = cloneSets(doc.detectedSets);
    state.selectedSetId = state.sets.length > 0 ? state.sets[0].id : null;
    renderAll();
    if (!silent && doc.detectedSets.length > 0) {
      context.logger?.info(`기존 반투명 세트 ${doc.detectedSets.length}개 자동 감지됨.`);
    }
  }

  async function reloadDocument(silent = false) {
    const raw = await loadIniContent();
    await reloadFromText(raw, silent);
  }

  async function applyChanges() {
    if (!state.doc) {
      context.ui.showToast('편집할 INI 문서가 로드되지 않았습니다.', 'warn');
      return;
    }

    const invalidSets = state.sets.filter(s => validateSet(s, state.doc).length > 0);
    if (invalidSets.length > 0) {
      const names = invalidSets
        .map(s => `'${s.name || '이름 없음'}' (${validateSet(s, state.doc)[0]})`)
        .join('\n');
      const proceed = await context.ui.confirm({
        title: '설정이 완료되지 않은 세트가 있습니다',
        message: `다음 세트는 설정이 불완전하여 이번 적용에서 제외됩니다:\n\n${names}\n\n나머지 유효한 세트만 적용하시겠습니까?`,
        confirmText: '유효한 세트만 적용',
        cancelText: '취소',
      });
      if (!proceed) return;
    }

    const newContent = generateModifiedIni(state.doc, state.sets);
    if (newContent === state.doc.rawText) {
      context.ui.showToast('변경된 내용이 없습니다.', 'info');
      return;
    }

    isApplying = true;
    try {
      context.logger?.info('[반투명 주입기] 인라인 코드 비교(proposeChanges) 요청');

      if (currentIniPath && typeof context.workspace?.openFile === 'function') {
        try {
          await context.workspace.openFile(currentIniPath);
          await new Promise(r => setTimeout(r, 80));
        } catch (err) {
          context.logger?.warn('openFile 실패:', err);
        }
      }

      if (typeof context.editor?.proposeChanges === 'function') {
        const result = await context.editor.proposeChanges(newContent, {
          title: '반투명 구문 주입 변경 사항',
          description: '선택한 반투명 세트 변경 사항을 검토하고 적용 여부를 선택하세요.',
        });

        if (result && result.accepted) {
          const finalContent = context.editor.getText() || newContent;
          await reloadFromText(finalContent, true);
          context.logger?.info('[반투명 주입기] 변경 사항이 에디터 메모리에 반영되었습니다 (미저장 상태).');
          context.ui.showToast('변경 사항이 에디터에 반영되었습니다. (Ctrl+S로 저장)', 'info');
        } else {
          context.logger?.info('[반투명 주입기] 사용자가 변경을 취소했습니다.');
          context.ui.showToast('변경이 취소되고 원래 코드로 복구되었습니다.', 'warn');
        }
      } else {
        applyContentToEditorMemory(newContent);
        await reloadFromText(newContent, true);
        context.ui.showToast('변경 사항이 에디터에 반영되었습니다. (Ctrl+S로 저장)', 'info');
      }
    } finally {
      isApplying = false;
    }
  }

  // UI 레이아웃 조립
  container.innerHTML = '';
  const root = document.createElement('div');
  root.className = 'trp-root';

  const toolbar = createToolbar({
    context,
    iniFiles,
    currentIniPath,
    onSelectFile: async newPath => {
      currentIniPath = newPath || null;
      await reloadDocument(false);
    },
    onRefresh: async () => {
      iniFiles = await scanIniFiles(context);
      if (currentIniPath && !iniFiles.some(f => f.path === currentIniPath)) {
        currentIniPath = iniFiles.length > 0 ? iniFiles[0].path : null;
      } else if (!currentIniPath && iniFiles.length > 0) {
        currentIniPath = iniFiles[0].path;
      }
      toolbar.updateFileList(iniFiles, currentIniPath);
      await reloadDocument(false);
      context.ui.showToast('INI 문서를 새로고침했습니다.', 'info');
    },
    onApply: applyChanges,
  });

  const toolbarWrap = document.createElement('div');
  toolbarWrap.className = 'trp-toolbar-wrap';
  toolbarWrap.append(toolbar.element);

  const setListPane = createSetListPane({
    context,
    state,
    onSelectSet: id => {
      state.selectedSetId = id;
      renderAll();
    },
    onAddSet: createNewSet,
    onDeleteSet: deleteSet,
  });

  const setEditorPane = createSetEditorPane({
    context,
    state,
    onChange: ({ soft } = {}) => {
      if (soft) {
        setListPane.render();
      } else {
        renderAll();
      }
    },
    onRefreshTextures: refreshTextures,
  });

  function renderAll() {
    setListPane.render();
    setEditorPane.render();
  }

  const splitView = context.ui.createSplitView({
    direction: 'horizontal',
    initialSize: 270,
    minFirstSize: 200,
    minSecondSize: 340,
    resizable: true,
    storageKey: 'transparency_injector_split_width',
  });

  splitView.firstPane.append(setListPane.element);
  splitView.secondPane.append(setEditorPane.element);

  const splitEl = toElement(splitView);
  if (splitEl) {
    splitEl.classList.add('trp-main-split');
  }

  root.append(toolbarWrap, splitEl);
  container.append(root);

  renderAll();

  // 워크스페이스 이벤트 동기화
  const unlisteners = [];

  if (typeof context.workspace?.onDidChangeActiveFolder === 'function') {
    const unlisten = context.workspace.onDidChangeActiveFolder(async folderPath => {
      if (!folderPath) {
        iniFiles = [];
        currentIniPath = null;
        toolbar.updateFileList([], '');
        state.currentIniPath = null;
        state.doc = parseIniForTransparency('');
        state.textureFiles = [];
        state.hlslFiles = [];
        state.sets = [];
        state.selectedSetId = null;
        renderAll();
        return;
      }
      iniFiles = await scanIniFiles(context);
      currentIniPath = iniFiles.length > 0 ? iniFiles[0].path : null;
      toolbar.updateFileList(iniFiles, currentIniPath);
      await reloadDocument(true);
    });
    if (typeof unlisten === 'function') unlisteners.push(unlisten);
  }

  if (typeof context.workspace?.onDidSaveFile === 'function') {
    const unlisten = context.workspace.onDidSaveFile(async ({ path }) => {
      if (isApplying) return;
      if (
        currentIniPath &&
        path &&
        path.replace(/\\/g, '/').toLowerCase() === currentIniPath.replace(/\\/g, '/').toLowerCase()
      ) {
        await reloadDocument(true);
      }
    });
    if (typeof unlisten === 'function') unlisteners.push(unlisten);
  }

  if (typeof context.workspace?.onDidClearMemory === 'function') {
    const unlisten = context.workspace.onDidClearMemory(() => {
      iniFiles = [];
      currentIniPath = null;
      toolbar.updateFileList([], '');
      state.currentIniPath = null;
      state.doc = parseIniForTransparency('');
      state.textureFiles = [];
      state.hlslFiles = [];
      state.sets = [];
      state.selectedSetId = null;
      renderAll();
    });
    if (typeof unlisten === 'function') unlisteners.push(unlisten);
  }

  return () => {
    for (const fn of unlisteners) {
      try {
        fn();
      } catch (_) {}
    }
  };
}

let activeTabHandle = null;

export function openTransparencyManagerTab(context) {
  if (activeTabHandle) {
    try {
      activeTabHandle.focus();
      return;
    } catch (_) {
      activeTabHandle = null;
    }
  }

  activeTabHandle = context.ui.openTab({
    id: 'transparency-injector-tab',
    title: '반투명 주입기',
    icon: '💎',
    render: container => {
      let cleanup = null;
      renderTransparencyManagerTab(container, context).then(fn => {
        cleanup = fn;
      });
      return () => {
        if (typeof cleanup === 'function') cleanup();
        activeTabHandle = null;
      };
    },
  });
}
