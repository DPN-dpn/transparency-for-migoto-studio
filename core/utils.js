/**
 * core/utils.js
 * 공통 유틸리티, INI/텍스처 파일 스캔 및 경로 헬퍼
 */

export function toElement(widgetOrEl) {
  if (!widgetOrEl) return null;
  if (widgetOrEl instanceof HTMLElement) return widgetOrEl;
  if (typeof widgetOrEl.getElement === 'function') return widgetOrEl.getElement();
  if (widgetOrEl.element instanceof HTMLElement) return widgetOrEl.element;
  if (widgetOrEl.container instanceof HTMLElement) return widgetOrEl.container;
  if (widgetOrEl.row instanceof HTMLElement) return widgetOrEl.row;
  return null;
}

export function generateId(prefix = 'set') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 워크스페이스 내 INI 파일 목록 스캔
 */
export async function scanIniFiles(context) {
  const results = [];
  const seen = new Set();

  const addFile = (path, name) => {
    if (!path) return;
    const norm = path.replace(/\\/g, '/').toLowerCase();
    if (seen.has(norm)) return;
    seen.add(norm);
    results.push({
      path,
      name: name || path.replace(/\\/g, '/').split('/').pop() || path,
    });
  };

  // 현재 활성 파일 우선 추가
  const currentFile = context.workspace?.getCurrentFile?.();
  if (currentFile?.path && /\.ini$/i.test(currentFile.path)) {
    addFile(currentFile.path, currentFile.name);
  }

  const folder = context.workspace?.getCurrentFolder?.();
  if (folder && typeof context.workspace?.findFiles === 'function') {
    try {
      const found = await context.workspace.findFiles('**/*.ini');
      if (Array.isArray(found)) {
        const sorted = [...found].sort((a, b) => a.localeCompare(b));
        const normFolder = folder.replace(/\\/g, '/').replace(/\/+$/, '');
        for (const filePath of sorted) {
          const base = filePath.replace(/\\/g, '/').split('/').pop() || '';
          if (/^disabled/i.test(base)) continue;
          const normPath = filePath.replace(/\\/g, '/');
          const rel = normPath.toLowerCase().startsWith(normFolder.toLowerCase() + '/')
            ? normPath.slice(normFolder.length + 1)
            : base;
          addFile(filePath, rel);
        }
      }
    } catch (err) {
      context.logger?.warn('findFiles(*.ini) 실패:', err);
    }
  }

  return results;
}

const TEXTURE_EXTENSIONS = /\.(dds|png|tga|jpg|jpeg|bmp)$/i;
const HLSL_EXTENSIONS = /\.hlsl$/i;

/**
 * 두 절대 경로 사이에서 fromFilePath의 디렉터리 기준 상대 경로 계산 (INI filename 용)
 */
export function computeRelativePath(fromFilePath, targetFilePath) {
  if (!targetFilePath) return '';
  const normTarget = targetFilePath.replace(/\\/g, '/');
  if (!fromFilePath) {
    return normTarget.split('/').pop() || normTarget;
  }
  const normFrom = fromFilePath.replace(/\\/g, '/');
  const fromDir = normFrom.includes('/') ? normFrom.slice(0, normFrom.lastIndexOf('/')) : '';
  if (!fromDir) return normTarget;

  const fromParts = fromDir.split('/').filter(Boolean);
  const targetParts = normTarget.split('/').filter(Boolean);

  // 드라이브가 다르면 파일명만 반환
  if (
    fromParts.length > 0 &&
    targetParts.length > 0 &&
    fromParts[0].endsWith(':') &&
    targetParts[0].endsWith(':') &&
    fromParts[0].toLowerCase() !== targetParts[0].toLowerCase()
  ) {
    return targetParts[targetParts.length - 1] || normTarget;
  }

  let common = 0;
  while (
    common < fromParts.length &&
    common < targetParts.length &&
    fromParts[common].toLowerCase() === targetParts[common].toLowerCase()
  ) {
    common++;
  }

  const upCount = fromParts.length - common;
  const relParts = [];
  for (let i = 0; i < upCount; i++) relParts.push('..');
  for (let i = common; i < targetParts.length; i++) relParts.push(targetParts[i]);

  return relParts.join('\\');
}

/**
 * 워크스페이스(모드 폴더) 내 텍스처 파일(.dds, .png 등) 스캔
 */
export async function scanTextureFiles(context, currentIniPath) {
  const results = [];
  const seen = new Set();

  const addTex = filePath => {
    if (!filePath || !TEXTURE_EXTENSIONS.test(filePath)) return;
    const norm = filePath.replace(/\\/g, '/').toLowerCase();
    if (seen.has(norm)) return;
    seen.add(norm);

    const relPath = computeRelativePath(currentIniPath, filePath);
    const fileName = filePath.replace(/\\/g, '/').split('/').pop() || filePath;
    results.push({
      path: filePath,
      relativePath: relPath,
      name: fileName,
    });
  };

  const folder = context.workspace?.getCurrentFolder?.();
  if (folder && typeof context.workspace?.findFiles === 'function') {
    const patterns = ['**/*.dds', '**/*.png', '**/*.tga', '**/*.jpg', '**/*.jpeg'];
    for (const pat of patterns) {
      try {
        const found = await context.workspace.findFiles(pat);
        if (Array.isArray(found)) {
          for (const f of found) addTex(f);
        }
      } catch (err) {
        context.logger?.debug?.(`findFiles(${pat}) 실패:`, err);
      }
    }
  } else if (folder && typeof context.workspace?.readDirectory === 'function') {
    try {
      const walk = entries => {
        for (const entry of entries || []) {
          if (entry.isDir || entry.isDirectory) {
            walk(entry.children);
          } else if (entry.path) {
            addTex(entry.path);
          }
        }
      };
      const entries = await context.workspace.readDirectory(folder);
      walk(entries);
    } catch (err) {
      context.logger?.warn('readDirectory 텍스처 스캔 실패:', err);
    }
  }

  results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return results;
}

/**
 * 워크스페이스(모드 폴더) 내 HLSL 셰이더 파일(.hlsl) 스캔
 */
export async function scanHlslFiles(context, currentIniPath) {
  const results = [];
  const seen = new Set();

  const addFile = filePath => {
    if (!filePath || !HLSL_EXTENSIONS.test(filePath)) return;
    const norm = filePath.replace(/\\/g, '/').toLowerCase();
    if (seen.has(norm)) return;
    seen.add(norm);

    const relPath = computeRelativePath(currentIniPath, filePath);
    const fileName = filePath.replace(/\\/g, '/').split('/').pop() || filePath;
    results.push({
      path: filePath,
      relativePath: relPath,
      name: fileName,
    });
  };

  const folder = context.workspace?.getCurrentFolder?.();
  if (folder && typeof context.workspace?.findFiles === 'function') {
    try {
      const found = await context.workspace.findFiles('**/*.hlsl');
      if (Array.isArray(found)) {
        for (const f of found) addFile(f);
      }
    } catch (err) {
      context.logger?.debug?.('findFiles(**/*.hlsl) 실패:', err);
    }
  } else if (folder && typeof context.workspace?.readDirectory === 'function') {
    try {
      const walk = entries => {
        for (const entry of entries || []) {
          if (entry.isDir || entry.isDirectory) {
            walk(entry.children);
          } else if (entry.path) {
            addFile(entry.path);
          }
        }
      };
      const entries = await context.workspace.readDirectory(folder);
      walk(entries);
    } catch (err) {
      context.logger?.warn('readDirectory HLSL 스캔 실패:', err);
    }
  }

  results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return results;
}

/**
 * 파일 경로로부터 안전한 INI [Resource...] 섹션 이름 생성
 */
export function buildResourceNameFromFile(relativePath, existingSectionNames = new Set()) {
  const baseName = (relativePath || 'Transparency')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/\.[^.]+$/, '');

  // 영문자/숫자/언더스코어만 유지
  const sanitized = baseName.replace(/[^a-zA-Z0-9_]/g, '') || 'Mask';
  let candidate = /^Resource/i.test(sanitized) ? sanitized : `ResourceTTL${sanitized}`;

  if (!existingSectionNames.has(candidate.toLowerCase())) {
    return candidate;
  }

  let idx = 2;
  while (existingSectionNames.has(`${candidate}${idx}`.toLowerCase())) {
    idx++;
  }
  return `${candidate}${idx}`;
}

/**
 * 섹션명에서 TextureOverride 접두사를 제거한 짧은 표시명 반환
 */
export function getShortSectionName(sectionName) {
  if (!sectionName) return '';
  return sectionName.replace(/^TextureOverride/i, '') || sectionName;
}

/**
 * 숫자 값을 깔끔한 문자열로 포맷 (예: 0.800 -> "0.8", 1.000 -> "1")
 */
export function formatNumber(val, fallback = 0.8) {
  const num = Number(val);
  if (!Number.isFinite(num)) return String(fallback);
  const clamped = Math.max(0, Math.min(1, num));
  const rounded = Math.round(clamped * 1000) / 1000;
  return String(rounded);
}

/**
 * 안전한 섹션 접두사 정제 (공백/특수문자 제거)
 */
export function sanitizeSectionPrefix(raw, fallback = 'CustomShaderTransparency') {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9_]/g, '').trim();
  if (!cleaned) return fallback;
  return /^CustomShader/i.test(cleaned) ? cleaned : `CustomShader${cleaned}`;
}

/**
 * HTML 특수문자 이스케이프
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 문자열의 줄바꿈 스타일 감지 (\r\n vs \n)
 */
export function detectLineEnding(text) {
  if (typeof text === 'string' && text.includes('\r\n')) return '\r\n';
  return '\n';
}
