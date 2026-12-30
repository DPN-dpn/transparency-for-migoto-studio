/**
 * core/parser.js
 * 3DMigoto / XXMI / ZZMI INI 파서 (반투명 주입기 전용)
 * - 모든 섹션 구조 및 기존 [Resource...] 텍스처 리소스 목록 추출
 * - 기존 반투명 [CustomShader...] 섹션 감지
 * - 각 섹션별 drawindexed / 기존 CustomShader 호출 / 기존 TTL 블록 탐지
 * - 이미 적용된 반투명 구문을 세트 단위로 자동 그룹화(detectedSets)
 */

import { detectLineEnding, generateId, formatNumber } from './utils.js';

const BUFFER_EXT_RE = /\.(buf|ib|vb\d*)$/i;
const TEXTURE_EXT_RE = /\.(dds|png|tga|jpg|jpeg|bmp)$/i;

function isControlFlowLine(trimmed) {
  return (
    /^if\s+/i.test(trimmed) ||
    /^(?:else\s+if|elif)\s+/i.test(trimmed) ||
    /^else\b/i.test(trimmed) ||
    /^endif\b/i.test(trimmed)
  );
}

function parseCommentedDrawIndexed(trimmed) {
  const m = trimmed.match(/^[;#]\s*drawindexed\s*=\s*(.+?)(?:\s*[;#].*)?$/i);
  return m ? m[1].trim() : null;
}

function isTtlPropertyLine(trimmed) {
  return (
    /^\$?\\?TTL\\/i.test(trimmed) ||
    /^Resource[\\/]TTL[\\/]TransparencyTex\s*=/i.test(trimmed)
  );
}

/**
 * CustomShader 섹션이 반투명 셰이더인지 검사하고 파라미터 추출
 */
function parseTransparencyCustomShader(sec, lines) {
  if (!/^CustomShader/i.test(sec.name)) return null;

  let blendMode = '';
  let alphaMode = '';
  let psFile = '';
  const blendFactors = [0.8, 0.8, 0.8, 1.0];
  let handlingSkip = false;
  let cullNone = false;
  let depthWriteZero = false;
  let depthFunc = '';
  let alphaToCoverageFalse = false;
  let stencilDisable = false;
  let skipShadowDepth = false;
  let drawIndexedValue = null;
  let drawComment = '';

  for (let i = sec.startLine + 1; i <= sec.endLine; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    if (trimmed.startsWith(';') || trimmed.startsWith('#')) {
      continue;
    }

    const blendMatch = trimmed.match(/^blend(?:\[\d+\])?\s*=\s*(.+?)(?:\s*[;#].*)?$/i);
    if (blendMatch) {
      blendMode = blendMatch[1].trim().replace(/\s+/g, ' ').toUpperCase();
      continue;
    }

    const alphaMatch = trimmed.match(/^alpha(?:\[\d+\])?\s*=\s*(.+?)(?:\s*[;#].*)?$/i);
    if (alphaMatch) {
      alphaMode = alphaMatch[1].trim().replace(/\s+/g, ' ').toUpperCase();
      continue;
    }

    const psMatch = trimmed.match(/^ps\s*=\s*(.+?)(?:\s*[;#].*)?$/i);
    if (psMatch) {
      psFile = psMatch[1].trim();
      continue;
    }

    const bfMatch = trimmed.match(/^blend_factor\[([0-3])\]\s*=\s*(.+?)(?:\s*[;#].*)?$/i);
    if (bfMatch) {
      const idx = Number(bfMatch[1]);
      const rawExpr = bfMatch[2].trim();
      const formulaMatch = rawExpr.match(/^1\s*-\s*\(\s*1\s*-\s*([0-9.]+)\s*\)\s*\*\s*([0-9.]+)$/);
      let val = NaN;
      if (formulaMatch) {
        val = Math.max(0, Math.min(1, 1 - (1 - parseFloat(formulaMatch[1])) * parseFloat(formulaMatch[2])));
      } else {
        val = parseFloat(rawExpr);
      }
      if (Number.isFinite(val)) {
        blendFactors[idx] = val;
      }
      continue;
    }

    if (/^handling\s*=\s*skip\b/i.test(trimmed)) {
      handlingSkip = true;
      continue;
    }

    if (/^cull\s*=\s*none\b/i.test(trimmed)) {
      cullNone = true;
      continue;
    }

    if (/^depth_write_mask\s*=\s*zero\b/i.test(trimmed)) {
      depthWriteZero = true;
      continue;
    }

    const dfMatch = trimmed.match(/^depth_func\s*=\s*([^\s;#]+)/i);
    if (dfMatch) {
      depthFunc = dfMatch[1].trim().toLowerCase();
      continue;
    }

    if (/^alpha_to_coverage\s*=\s*false\b/i.test(trimmed)) {
      alphaToCoverageFalse = true;
      continue;
    }

    if (/^stencil_enable\s*=\s*false\b/i.test(trimmed)) {
      stencilDisable = true;
      continue;
    }

    if (/^if\s+ps\s*!=\s*770079\b/i.test(trimmed)) {
      skipShadowDepth = true;
      continue;
    }

    const drawMatch = trimmed.match(/^drawindexed\s*=\s*(.+?)(?:\s*[;#].*)?$/i);
    if (drawMatch) {
      drawIndexedValue = drawMatch[1].trim();
      // 바로 윗줄 주석 확인
      if (i - 1 > sec.startLine) {
        const prev = lines[i - 1].trim();
        if ((prev.startsWith(';') || prev.startsWith('#')) && !parseCommentedDrawIndexed(prev)) {
          drawComment = prev.replace(/^[;#]\s?/, '').trim();
        }
      }
    }
  }

  if (!blendMode || !drawIndexedValue) return null;

  return {
    sectionName: sec.name,
    startLine: sec.startLine,
    endLine: sec.endLine,
    blendMode,
    alphaMode,
    psFile,
    blendFactors,
    handlingSkip,
    cullNone,
    depthWriteZero,
    depthFunc,
    alphaToCoverageFalse,
    stencilDisable,
    skipShadowDepth,
    drawIndexedValue,
    drawComment,
  };
}

/**
 * [Resource...] 섹션에서 텍스처 리소스 정보 추출
 */
function parseTextureResourceSection(sec, lines) {
  if (!/^Resource/i.test(sec.name)) return null;

  let filename = null;
  let type = null;
  for (let i = sec.startLine + 1; i <= sec.endLine; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('#')) continue;

    const fnMatch = trimmed.match(/^filename\s*=\s*(.+?)(?:\s*[;#].*)?$/i);
    if (fnMatch) {
      filename = fnMatch[1].trim();
      continue;
    }
    const typeMatch = trimmed.match(/^type\s*=\s*(.+?)(?:\s*[;#].*)?$/i);
    if (typeMatch) {
      type = typeMatch[1].trim();
    }
  }

  if (!filename) return null;
  // 버퍼 파일(.buf, .ib, .vb)은 제외
  if (BUFFER_EXT_RE.test(filename)) return null;
  if (type && /^Buffer$/i.test(type)) return null;

  return {
    name: sec.name,
    filename,
    isTextureExt: TEXTURE_EXT_RE.test(filename),
    startLine: sec.startLine,
    endLine: sec.endLine,
  };
}

/**
 * 특정 라인 위쪽의 일반 주석(최대 2줄) 수집 (메쉬 이름 라벨용)
 */
function collectPrecedingComment(lines, beforeLine, minLine) {
  const comments = [];
  let j = beforeLine - 1;
  while (j >= minLine) {
    const trimmed = lines[j].trim();
    if (!trimmed) break;
    if (trimmed.startsWith(';') || trimmed.startsWith('#')) {
      if (parseCommentedDrawIndexed(trimmed)) break;
      const cleaned = trimmed.replace(/^[;#]\s?/, '').trim();
      if (cleaned) comments.unshift(cleaned);
      j--;
      if (comments.length >= 2) break;
      continue;
    }
    break;
  }
  return comments.join(' / ');
}

/**
 * 여러 CustomShader 섹션명으로부터 공통 접두사 추론
 * 예: CustomShaderTransparencyMesh01, CustomShaderTransparencyMesh02 -> CustomShaderTransparencyMesh
 */
function inferCommonShaderPrefix(names) {
  if (!names || names.length === 0) return 'CustomShaderTransparency';
  const stripped = names.map(n => n.replace(/\d+$/, ''));
  let prefix = stripped[0] || 'CustomShaderTransparency';
  for (let i = 1; i < stripped.length; i++) {
    const cur = stripped[i];
    let k = 0;
    while (k < prefix.length && k < cur.length && prefix[k].toLowerCase() === cur[k].toLowerCase()) {
      k++;
    }
    prefix = prefix.slice(0, k);
  }
  prefix = prefix.replace(/[_-]+$/, '');
  if (!/^CustomShader/i.test(prefix) || prefix.length < 'CustomShader'.length) {
    return 'CustomShaderTransparency';
  }
  return prefix;
}

/**
 * 단일 drawindexed용 ZZMI 하이브리드 블록 감지 (신규 그림자 최상단 구조 + 구버전 DRAW_TYPE 최상단 구조 모두 호환):
 * [신규]
 * if !@o0 && @oD && ps != 770079
 *   $in_world = 1
 *   drawindexed = ...
 * elif DRAW_TYPE == 4 || $in_world == 1
 *   (if @ps-t3 -> run = CustomShader... / 또는 drawindexed = ...)
 * else
 *   $\TTL\alpha = ...
 *   run = CommandList\TTL\Draw
 * endif
 */
function tryParseHybridBlock(lines, ifLine, maxLine, customShadersByName) {
  const ifTrim = lines[ifLine].trim();
  const isNewShadowFirst = /^if\s+!@o0\s*&&\s*@oD\s*&&\s*ps\s*!=\s*770079\b/i.test(ifTrim);
  const isOldWorldFirst = /^if\s+DRAW_TYPE\s*==\s*4\b/i.test(ifTrim);
  if (!isNewShadowFirst && !isOldWorldFirst) return null;

  let elifLine = -1;
  let elseLine = -1;
  let endifLine = -1;
  let depth = 0;

  for (let k = ifLine + 1; k <= maxLine; k++) {
    const t = lines[k].trim();
    if (!t || t.startsWith(';') || t.startsWith('#')) continue;
    if (/^if\s+/i.test(t)) {
      depth++;
      continue;
    }
    if (/^endif\b/i.test(t)) {
      if (depth === 0) {
        endifLine = k;
        break;
      }
      depth--;
      continue;
    }
    if (depth === 0) {
      if (/^(?:elif|else\s+if)\s+/i.test(t) && elifLine === -1) {
        const validElif = isNewShadowFirst
          ? /DRAW_TYPE\s*==\s*4/i.test(t)
          : /770079/.test(t);
        if (validElif) elifLine = k;
      } else if (/^else\b/i.test(t) && elseLine === -1) {
        elseLine = k;
      }
    }
  }

  if (elifLine === -1 || elseLine === -1 || endifLine === -1) return null;

  const worldStart = isNewShadowFirst ? elifLine + 1 : ifLine + 1;
  const worldEnd = isNewShadowFirst ? elseLine : elifLine;
  const shadowStart = isNewShadowFirst ? ifLine + 1 : elifLine + 1;
  const shadowEnd = isNewShadowFirst ? elifLine : elseLine;

  // 1) 월드 분기 확인 (단일 항목만 매칭, if @ps-t3 래핑 허용)
  let shaderSectionName = '';
  let worldDrawValue = '';
  let worldActionCount = 0;

  for (let k = worldStart; k < worldEnd; k++) {
    const t = lines[k].trim();
    if (!t || t.startsWith(';') || t.startsWith('#')) continue;
    if (/^if\s+@ps-t3\b/i.test(t) || /^endif\b/i.test(t)) {
      continue;
    }
    const csM = t.match(/^run\s*=\s*(CustomShader[^\s;#]+)/i);
    if (csM) {
      shaderSectionName = csM[1].trim();
      worldActionCount++;
      continue;
    }
    const dM = t.match(/^drawindexed\s*=\s*(.+?)(?:\s*[;#].*)?$/i);
    if (dM) {
      worldDrawValue = dM[1].trim();
      worldActionCount++;
      continue;
    }
    return null;
  }
  if (worldActionCount !== 1) return null;

  // 2) 그림자 패스 분기 확인 ($in_world = 1 허용)
  let shadowDrawValue = '';
  for (let k = shadowStart; k < shadowEnd; k++) {
    const t = lines[k].trim();
    if (!t || t.startsWith(';') || t.startsWith('#')) continue;
    if (/^\$in_world\s*=\s*1\b/i.test(t)) continue;
    const dM = t.match(/^drawindexed\s*=\s*(.+?)(?:\s*[;#].*)?$/i);
    if (dM) {
      shadowDrawValue = dM[1].trim();
    } else {
      return null;
    }
  }

  // 3) else 캐선창 TTL 분기 확인
  let hasTtlRun = false;
  let alpha = 0.85;
  let p1 = '';
  let p2 = '0';
  let p3 = '0';

  for (let k = elseLine + 1; k < endifLine; k++) {
    const t = lines[k].trim();
    if (!t || t.startsWith(';') || t.startsWith('#')) continue;
    if (/^run\s*=\s*CommandList[\\/]TTL[\\/]Draw\b/i.test(t)) {
      if (hasTtlRun) return null; // 다중 TTL 블록은 단일 항목이 아님
      hasTtlRun = true;
      continue;
    }
    const aM = t.match(/^\$?\\?TTL\\alpha\s*=\s*([0-9.+-]+)/i);
    if (aM) {
      const v = parseFloat(aM[1]);
      if (Number.isFinite(v)) alpha = v;
      continue;
    }
    const p1M = t.match(/^\$?\\?TTL\\_1\s*=\s*([^\s;#]+)/i);
    if (p1M) { p1 = p1M[1].trim(); continue; }
    const p2M = t.match(/^\$?\\?TTL\\_2\s*=\s*([^\s;#]+)/i);
    if (p2M) { p2 = p2M[1].trim(); continue; }
    const p3M = t.match(/^\$?\\?TTL\\_3\s*=\s*([^\s;#]+)/i);
    if (p3M) { p3 = p3M[1].trim(); continue; }
    return null;
  }
  if (!hasTtlRun) return null;

  const csInfo = shaderSectionName
    ? customShadersByName.get(shaderSectionName.toLowerCase()) || null
    : null;

  let replaceEndLine = endifLine;
  let commentedDraw = null;
  if (endifLine + 1 <= maxLine) {
    const cDrawBelow = parseCommentedDrawIndexed(lines[endifLine + 1].trim());
    if (cDrawBelow) {
      commentedDraw = cDrawBelow;
      replaceEndLine = endifLine + 1;
    }
  }

  const drawValue =
    commentedDraw ||
    csInfo?.drawIndexedValue ||
    worldDrawValue ||
    shadowDrawValue ||
    (p1 ? `${p1}, ${p2 || '0'}, ${p3 || '0'}` : 'auto');

  return {
    replaceStartLine: ifLine,
    replaceEndLine,
    drawValue,
    alpha,
    shaderSectionName: csInfo ? csInfo.sectionName : shaderSectionName,
    isOpaqueHybrid: !shaderSectionName && alpha >= 1,
    hadDrawComment: Boolean(commentedDraw),
  };
}

/**
 * INI 텍스트 전체를 반투명 주입기용 구조로 파싱
 */
export function parseIniForTransparency(rawText) {
  const text = typeof rawText === 'string' ? rawText : '';
  const lineEnding = detectLineEnding(text);
  const lines = text.split(/\r?\n/);

  // 1. 섹션 경계 파싱
  const sections = [];
  let currentSec = null;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const headerMatch = trimmed.match(/^\[([^\]]+)\]/);
    if (headerMatch) {
      if (currentSec) {
        currentSec.endLine = i - 1;
      }
      currentSec = {
        name: headerMatch[1].trim(),
        startLine: i,
        endLine: lines.length - 1,
      };
      sections.push(currentSec);
    }
  }

  const allSectionNamesLower = new Set(sections.map(s => s.name.toLowerCase()));

  // 2. 반투명 CustomShader 섹션 & 텍스처 [Resource...] 섹션 수집
  const customShadersByName = new Map(); // lowerName -> shaderInfo
  const textureResources = [];
  const customShaderSectionNamesLower = new Set();

  for (const sec of sections) {
    const cs = parseTransparencyCustomShader(sec, lines);
    if (cs) {
      customShadersByName.set(sec.name.toLowerCase(), cs);
      customShaderSectionNamesLower.add(sec.name.toLowerCase());
      continue;
    }

    const texRes = parseTextureResourceSection(sec, lines);
    if (texRes) {
      textureResources.push(texRes);
    }
  }

  // 텍스처 확장자 우선 정렬
  textureResources.sort((a, b) => {
    if (a.isTextureExt !== b.isTextureExt) return a.isTextureExt ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  // 3. 각 대상 섹션 내 drawindexed / 기존 반투명 항목 스캔
  const targetSections = [];
  const drawItemsById = new Map();
  const allDrawItems = [];

  for (const sec of sections) {
    // 반투명 CustomShader 자체 섹션이나 Resource/Constants/Key/Present 섹션은 제외
    if (customShaderSectionNamesLower.has(sec.name.toLowerCase())) continue;
    if (/^(Resource|Constants|Key|Present|ShaderOverride|ShaderRegex)/i.test(sec.name)) continue;

    const condStack = [];
    const items = [];

    for (let i = sec.startLine + 1; i <= sec.endLine; i++) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      // 조건문 스택 추적
      if (/^if\s+/i.test(trimmed)) {
        // ZZMI 하이브리드 블록인지 우선 확인
        const hybrid = tryParseHybridBlock(lines, i, sec.endLine, customShadersByName);
        if (hybrid) {
          const indentMatch = rawLine.match(/^(\s*)/);
          const indent = indentMatch ? indentMatch[1] : '';
          const conditionText = condStack.length > 0 ? condStack.join(' > ') : '';
          const comment = collectPrecedingComment(lines, hybrid.replaceStartLine, sec.startLine + 1);

          const item = {
            id: `${sec.name}::${items.length}`,
            sectionName: sec.name,
            indexInSection: items.length,
            drawValue: hybrid.drawValue,
            isAuto: /^auto$/i.test(hybrid.drawValue.trim()),
            comment: comment || (hybrid.isOpaqueHybrid ? `Hybrid 불투명 (${hybrid.drawValue})` : `Hybrid (${hybrid.drawValue})`),
            hasComment: Boolean(comment),
            conditionText,
            indent,
            replaceStartLine: hybrid.replaceStartLine,
            replaceEndLine: hybrid.replaceEndLine,
            existingTransparency: {
              mode: 'zzmi_hybrid',
              alpha: hybrid.alpha,
              shaderSectionName: hybrid.shaderSectionName,
              isOpaqueHybrid: hybrid.isOpaqueHybrid,
              hadDrawComment: hybrid.hadDrawComment,
            },
          };
          items.push(item);
          drawItemsById.set(item.id, item);
          allDrawItems.push(item);
          i = hybrid.replaceEndLine;
          continue;
        }
        condStack.push(trimmed);
        continue;
      }
      if (/^(?:else\s+if|elif)\s+/i.test(trimmed)) {
        if (condStack.length > 0) condStack[condStack.length - 1] = trimmed;
        continue;
      }
      if (/^else\b/i.test(trimmed)) {
        if (condStack.length > 0) condStack[condStack.length - 1] = 'else';
        continue;
      }
      if (/^endif\b/i.test(trimmed)) {
        condStack.pop();
        continue;
      }

      if (trimmed.startsWith(';') || trimmed.startsWith('#')) continue;

      const indentMatch = rawLine.match(/^(\s*)/);
      const indent = indentMatch ? indentMatch[1] : '';
      const conditionText = condStack.length > 0 ? condStack.join(' > ') : '';

      // Case A: 기존 TTL 드로우 (run = CommandList\TTL\Draw)
      if (/^run\s*=\s*CommandList[\\/]TTL[\\/]Draw\b/i.test(trimmed)) {
        let replaceStartLine = i;
        let alpha = 0.8;
        let hasAlpha = false;
        let p1 = '';
        let p2 = '0';
        let p3 = '0';
        let textureResource = null;
        let maskChannel = 3;
        let maskInvert = 0;
        let commentedDraw = null;

        let j = i - 1;
        while (j > sec.startLine) {
          const prevRaw = lines[j];
          const prevTrim = prevRaw.trim();
          if (!prevTrim || isControlFlowLine(prevTrim)) break;

          if (isTtlPropertyLine(prevTrim)) {
            replaceStartLine = j;

            const texMatch = prevTrim.match(/^Resource[\\/]TTL[\\/]TransparencyTex\s*=\s*(?:ref\s+)?([^\s;#]+)/i);
            if (texMatch) {
              textureResource = texMatch[1].trim();
            }
            const alphaMatch = prevTrim.match(/^\$?\\?TTL\\alpha\s*=\s*([0-9.+-]+)/i);
            if (alphaMatch) {
              const v = parseFloat(alphaMatch[1]);
              if (Number.isFinite(v)) {
                alpha = v;
                hasAlpha = true;
              }
            }
            const chMatch = prevTrim.match(/^\$?\\?TTL\\mask_channel\s*=\s*(\d+)/i);
            if (chMatch) maskChannel = parseInt(chMatch[1], 10);

            const invMatch = prevTrim.match(/^\$?\\?TTL\\mask_invert\s*=\s*(\d+)/i);
            if (invMatch) maskInvert = parseInt(invMatch[1], 10);

            const p1Match = prevTrim.match(/^\$?\\?TTL\\_1\s*=\s*([^\s;#]+)/i);
            if (p1Match) p1 = p1Match[1].trim();

            const p2Match = prevTrim.match(/^\$?\\?TTL\\_2\s*=\s*([^\s;#]+)/i);
            if (p2Match) p2 = p2Match[1].trim();

            const p3Match = prevTrim.match(/^\$?\\?TTL\\_3\s*=\s*([^\s;#]+)/i);
            if (p3Match) p3 = p3Match[1].trim();

            j--;
            continue;
          }

          const cDraw = parseCommentedDrawIndexed(prevTrim);
          if (cDraw) {
            commentedDraw = cDraw;
            replaceStartLine = j;
            j--;
            continue;
          }

          break;
        }

        let replaceEndLine = i;
        if (i + 1 <= sec.endLine) {
          const nextTrim = lines[i + 1].trim();
          const cDrawBelow = parseCommentedDrawIndexed(nextTrim);
          if (cDrawBelow) {
            commentedDraw = commentedDraw || cDrawBelow;
            replaceEndLine = i + 1;
          }
        }

        const comment = collectPrecedingComment(lines, replaceStartLine, sec.startLine + 1);
        const drawValue = commentedDraw || (p1 ? `${p1}, ${p2 || '0'}, ${p3 || '0'}` : 'auto');
        const mode = textureResource ? 'ttl_texture' : 'ttl_alpha';

        const item = {
          id: `${sec.name}::${items.length}`,
          sectionName: sec.name,
          indexInSection: items.length,
          drawValue,
          isAuto: /^auto$/i.test(drawValue.trim()),
          comment: comment || `TTL (${drawValue})`,
          hasComment: Boolean(comment),
          conditionText,
          indent,
          replaceStartLine,
          replaceEndLine,
          existingTransparency: {
            mode,
            alpha: hasAlpha ? alpha : (mode === 'ttl_texture' ? 1 : 0.8),
            textureResource: textureResource || '',
            maskChannel,
            maskInvert,
            hadDrawComment: Boolean(commentedDraw),
          },
        };
        items.push(item);
        drawItemsById.set(item.id, item);
        allDrawItems.push(item);
        continue;
      }

      // Case B: 기존 CustomShader 반투명 호출 (run = CustomShader...)
      const runCsMatch = trimmed.match(/^run\s*=\s*(CustomShader[^\s;#]+)/i);
      if (runCsMatch) {
        const shaderName = runCsMatch[1].trim();
        const csInfo = customShadersByName.get(shaderName.toLowerCase());
        if (csInfo) {
          let replaceStartLine = i;
          let replaceEndLine = i;
          let commentedDraw = null;

          if (i - 1 > sec.startLine) {
            const prevTrim = lines[i - 1].trim();
            const cDraw = parseCommentedDrawIndexed(prevTrim);
            if (cDraw) {
              commentedDraw = cDraw;
              replaceStartLine = i - 1;
            }
          }

          if (i + 1 <= sec.endLine) {
            const nextTrim = lines[i + 1].trim();
            const cDrawBelow = parseCommentedDrawIndexed(nextTrim);
            if (cDrawBelow) {
              commentedDraw = commentedDraw || cDrawBelow;
              replaceEndLine = i + 1;
            }
          }

          const comment =
            collectPrecedingComment(lines, replaceStartLine, sec.startLine + 1) ||
            csInfo.drawComment ||
            '';
          const drawValue = csInfo.drawIndexedValue || commentedDraw || 'auto';

          const item = {
            id: `${sec.name}::${items.length}`,
            sectionName: sec.name,
            indexInSection: items.length,
            drawValue,
            isAuto: /^auto$/i.test(drawValue.trim()),
            comment: comment || shaderName,
            hasComment: Boolean(comment),
            conditionText,
            indent,
            replaceStartLine,
            replaceEndLine,
            existingTransparency: {
              mode: 'custom_shader',
              shaderSectionName: csInfo.sectionName,
              blendMode: csInfo.blendMode,
              alphaMode: csInfo.alphaMode,
              psFile: csInfo.psFile,
              blendFactors: [...csInfo.blendFactors],
              handlingSkip: csInfo.handlingSkip,
              cullNone: csInfo.cullNone,
              depthWriteZero: csInfo.depthWriteZero,
              depthFunc: csInfo.depthFunc,
              alphaToCoverageFalse: csInfo.alphaToCoverageFalse,
              stencilDisable: csInfo.stencilDisable,
              skipShadowDepth: csInfo.skipShadowDepth,
              hadDrawComment: Boolean(commentedDraw),
            },
          };
          items.push(item);
          drawItemsById.set(item.id, item);
          allDrawItems.push(item);
          continue;
        }
      }

      // Case C: 일반 drawindexed = ...
      const drawMatch = trimmed.match(/^drawindexed\s*=\s*(.+?)(?:\s*[;#].*)?$/i);
      if (drawMatch) {
        const drawValue = drawMatch[1].trim();
        const comment = collectPrecedingComment(lines, i, sec.startLine + 1);
        const item = {
          id: `${sec.name}::${items.length}`,
          sectionName: sec.name,
          indexInSection: items.length,
          drawValue,
          isAuto: /^auto$/i.test(drawValue.trim()),
          comment: comment || `drawindexed = ${drawValue}`,
          hasComment: Boolean(comment),
          conditionText,
          indent,
          replaceStartLine: i,
          replaceEndLine: i,
          existingTransparency: null,
        };
        items.push(item);
        drawItemsById.set(item.id, item);
        allDrawItems.push(item);
      }
    }

    if (items.length > 0) {
      targetSections.push({
        name: sec.name,
        startLine: sec.startLine,
        endLine: sec.endLine,
        items,
      });
    }
  }

  // 4. 기존 반투명 항목들을 동일 설정 기준으로 세트 자동 그룹화
  const detectedSets = buildDetectedSets(allDrawItems);

  return {
    rawText: text,
    lineEnding,
    lines,
    sections,
    allSectionNamesLower,
    customShadersByName,
    textureResources,
    targetSections,
    allDrawItems,
    drawItemsById,
    detectedSets,
  };
}

function buildDetectedSets(allDrawItems) {
  const groups = new Map();
  const sectionsWithSemiHybrid = new Set();
  const sectionsWithOpaqueHybrid = new Set();

  for (const item of allDrawItems) {
    const ext = item.existingTransparency;
    if (!ext || ext.mode !== 'zzmi_hybrid') continue;
    if (ext.isOpaqueHybrid) {
      sectionsWithOpaqueHybrid.add(item.sectionName);
    } else {
      sectionsWithSemiHybrid.add(item.sectionName);
    }
  }

  for (const item of allDrawItems) {
    const ext = item.existingTransparency;
    if (!ext) continue;

    // 같은 섹션에 반투명 하이브리드 항목이 함께 있는 불투명 하이브리드 항목은
    // includeOpaqueInTtl=true 옵션으로 자동 복원되므로 별도 세트로 분리하지 않음
    if (
      ext.mode === 'zzmi_hybrid' &&
      ext.isOpaqueHybrid &&
      sectionsWithSemiHybrid.has(item.sectionName)
    ) {
      continue;
    }

    let key = '';
    if (ext.mode === 'custom_shader') {
      const bfKey = ext.blendFactors.map(v => formatNumber(v)).join(',');
      key = [
        'cs',
        ext.blendMode || 'ADD BLEND_FACTOR INV_BLEND_FACTOR',
        ext.alphaMode || '',
        (ext.psFile || '').toLowerCase(),
        bfKey,
        ext.handlingSkip ? 1 : 0,
        ext.cullNone ? 1 : 0,
        ext.depthWriteZero ? 1 : 0,
        ext.depthFunc || '',
        ext.alphaToCoverageFalse ? 1 : 0,
        ext.stencilDisable ? 1 : 0,
        ext.skipShadowDepth ? 1 : 0,
      ].join('|');
    } else if (ext.mode === 'ttl_alpha') {
      key = `ttl_a|${formatNumber(ext.alpha)}`;
    } else if (ext.mode === 'ttl_texture') {
      key = `ttl_t|${ext.textureResource.toLowerCase()}|${ext.maskChannel}|${ext.maskInvert}|${formatNumber(ext.alpha)}`;
    } else if (ext.mode === 'zzmi_hybrid') {
      key = `hybrid|${formatNumber(ext.alpha)}`;
    }

    if (!groups.has(key)) {
      groups.set(key, { ext, items: [] });
    }
    groups.get(key).items.push(item);
  }

  const detectedSets = [];
  let idx = 1;

  for (const { ext, items } of groups.values()) {
    const selectedDrawIds = items.map(it => it.id);

    if (ext.mode === 'custom_shader') {
      const [r, g, b, a] = ext.blendFactors;
      const isUniform =
        formatNumber(r) === formatNumber(g) && formatNumber(g) === formatNumber(b);
      const shaderNames = items.map(it => it.existingTransparency.shaderSectionName);
      const prefix = inferCommonShaderPrefix(shaderNames);
      const label = isUniform
        ? `CustomShader (${formatNumber(r)})`
        : `CustomShader (${formatNumber(r)}, ${formatNumber(g)}, ${formatNumber(b)})`;

      const isAdvanced = Boolean(
        (ext.blendMode && ext.blendMode !== 'ADD BLEND_FACTOR INV_BLEND_FACTOR') ||
          ext.alphaMode ||
          ext.psFile ||
          ext.cullNone ||
          ext.depthWriteZero ||
          ext.alphaToCoverageFalse ||
          ext.stencilDisable ||
          ext.skipShadowDepth
      );

      detectedSets.push({
        id: generateId(`det_${idx++}`),
        name: label,
        isDetected: true,
        mode: 'custom_shader',
        isAdvanced,
        selectedDrawIds,
        shaderPrefix: prefix,
        blendMode: ext.blendMode || 'ADD BLEND_FACTOR INV_BLEND_FACTOR',
        alphaMode: ext.alphaMode || '',
        psFile: ext.psFile || '',
        blendUniform: isUniform,
        blendR: r,
        blendG: g,
        blendB: b,
        blendA: a,
        handlingSkip: ext.handlingSkip,
        cullNone: Boolean(ext.cullNone),
        depthWriteZero: Boolean(ext.depthWriteZero),
        depthFunc: ext.depthFunc || '',
        alphaToCoverageFalse: Boolean(ext.alphaToCoverageFalse),
        stencilDisable: Boolean(ext.stencilDisable),
        skipShadowDepth: Boolean(ext.skipShadowDepth),
        keepDrawComment: items.some(it => it.existingTransparency.hadDrawComment),
        ttlAlpha: 0.8,
        keepTtlDrawComment: true,
        includeOpaqueInTtl: true,
        textureSourceType: 'existing',
        textureResource: '',
        textureFilePath: '',
        maskChannel: 3,
        maskInvert: 0,
      });
    } else if (ext.mode === 'ttl_alpha') {
      detectedSets.push({
        id: generateId(`det_${idx++}`),
        name: `TTL 단일 투명도 (${formatNumber(ext.alpha)})`,
        isDetected: true,
        mode: 'ttl_alpha',
        isAdvanced: false,
        selectedDrawIds,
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
        ttlAlpha: ext.alpha,
        keepTtlDrawComment: items.some(it => it.existingTransparency.hadDrawComment),
        includeOpaqueInTtl: true,
        textureSourceType: 'existing',
        textureResource: '',
        textureFilePath: '',
        maskChannel: 3,
        maskInvert: 0,
      });
    } else if (ext.mode === 'ttl_texture') {
      detectedSets.push({
        id: generateId(`det_${idx++}`),
        name: `TTL 텍스처 (${ext.textureResource})`,
        isDetected: true,
        mode: 'ttl_texture',
        isAdvanced: false,
        selectedDrawIds,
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
        ttlAlpha: ext.alpha,
        keepTtlDrawComment: items.some(it => it.existingTransparency.hadDrawComment),
        includeOpaqueInTtl: true,
        textureSourceType: 'existing',
        textureResource: ext.textureResource,
        textureFilePath: '',
        maskChannel: ext.maskChannel,
        maskInvert: ext.maskInvert,
      });
    } else if (ext.mode === 'zzmi_hybrid') {
      const shaderNames = items
        .map(it => it.existingTransparency.shaderSectionName)
        .filter(Boolean);
      const prefix =
        shaderNames.length > 0
          ? inferCommonShaderPrefix(shaderNames)
          : 'CustomShaderHybrid';
      const hasOpaqueSibling = items.some(it => sectionsWithOpaqueHybrid.has(it.sectionName));

      detectedSets.push({
        id: generateId(`det_${idx++}`),
        name: `ZZMI 하이브리드 (${formatNumber(ext.alpha)})`,
        isDetected: true,
        mode: 'zzmi_hybrid',
        isAdvanced: false,
        selectedDrawIds,
        shaderPrefix: prefix,
        blendMode: 'ADD BLEND_FACTOR INV_BLEND_FACTOR',
        alphaMode: '',
        psFile: '',
        blendUniform: true,
        blendR: ext.alpha,
        blendG: ext.alpha,
        blendB: ext.alpha,
        blendA: 1.0,
        handlingSkip: true,
        cullNone: false,
        depthWriteZero: false,
        depthFunc: '',
        alphaToCoverageFalse: false,
        stencilDisable: false,
        skipShadowDepth: false,
        keepDrawComment: true,
        ttlAlpha: ext.alpha,
        keepTtlDrawComment: items.some(it => it.existingTransparency.hadDrawComment),
        includeOpaqueInTtl: hasOpaqueSibling,
        textureSourceType: 'existing',
        textureResource: '',
        textureFilePath: '',
        maskChannel: 3,
        maskInvert: 0,
      });
    }
  }

  return detectedSets;
}
