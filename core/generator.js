/**
 * core/generator.js
 * 반투명 세트 유효성 검사, 코드 프리뷰 생성, 전체 INI 재조립 엔진
 * - CustomShader (blend_factor): 개별 [CustomShader...01] 섹션 생성 + 기존 섹션 제자리 갱신/미사용 제거
 * - TTL 단일 투명도 (ZZMI 전용): $\TTL\alpha, $\TTL\_1, $\TTL\_2, run = CommandList\TTL\Draw
 * - TTL 텍스처 마스크 (ZZMI 전용): Resource\TTL\TransparencyTex, mask_channel, mask_invert, alpha, _1, _2, Draw
 *   (+ 파일 선택 시 [Resource...] 섹션 자동 생성)
 */

import {
  formatNumber,
  sanitizeSectionPrefix,
  buildResourceNameFromFile,
} from './utils.js';

/**
 * drawindexed 값("1245, 11799, 0")을 [p1, p2, p3]로 분해
 */
export function parseDrawIndexedParams(drawValue) {
  const parts = String(drawValue || '')
    .split(',')
    .map(p => p.trim())
    .filter(Boolean);
  return {
    p1: parts[0] || '',
    p2: parts[1] || '0',
    p3: parts[2] || '0',
  };
}

/**
 * 세트 설정 유효성 검사 (에러 메시지 배열 반환)
 */
export function validateSet(set, doc = null) {
  const errors = [];
  if (!set) return ['세트 정보가 없습니다.'];

  const selectedIds = set.selectedDrawIds || [];
  if (selectedIds.length === 0) {
    errors.push('적용할 drawindexed 구문을 1개 이상 선택해 주세요.');
  }

  if (set.mode === 'custom_shader') {
    const r = Number(set.blendR);
    const g = Number(set.blendUniform ? set.blendR : set.blendG);
    const b = Number(set.blendUniform ? set.blendR : set.blendB);
    const a = Number(set.blendA);
    if (![r, g, b, a].every(v => Number.isFinite(v) && v >= 0 && v <= 1)) {
      errors.push('blend_factor 값은 0.0 ~ 1.0 사이여야 합니다.');
    }
  } else if (set.mode === 'ttl_alpha') {
    const alpha = Number(set.ttlAlpha);
    if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
      errors.push('TTL 투명도($\\TTL\\alpha)는 0.0 ~ 1.0 사이여야 합니다.');
    }
    if (doc) {
      const hasAuto = selectedIds.some(id => doc.drawItemsById.get(id)?.isAuto);
      if (hasAuto) {
        errors.push('TTL 방식은 drawindexed = auto 구문에 사용할 수 없습니다.');
      }
    }
  } else if (set.mode === 'ttl_texture') {
    const alpha = Number(set.ttlAlpha);
    if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
      errors.push('TTL 투명도($\\TTL\\alpha)는 0.0 ~ 1.0 사이여야 합니다.');
    }
    if (set.textureSourceType === 'file') {
      if (!set.textureFilePath) {
        errors.push('마스크로 사용할 텍스처 파일을 선택해 주세요.');
      }
    } else {
      if (!set.textureResource) {
        errors.push('마스크로 사용할 기존 [Resource...] 섹션을 선택해 주세요.');
      }
    }
    if (doc) {
      const hasAuto = selectedIds.some(id => doc.drawItemsById.get(id)?.isAuto);
      if (hasAuto) {
        errors.push('TTL 방식은 drawindexed = auto 구문에 사용할 수 없습니다.');
      }
    }
  } else if (set.mode === 'zzmi_hybrid') {
    const alpha = Number(set.ttlAlpha);
    if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
      errors.push('하이브리드 투명도(alpha)는 0.0 ~ 1.0 사이여야 합니다.');
    }
    if (doc) {
      const hasAuto = selectedIds.some(id => doc.drawItemsById.get(id)?.isAuto);
      if (hasAuto) {
        errors.push('ZZMI 하이브리드 방식은 drawindexed = auto 구문에 사용할 수 없습니다.');
      }
    }
  } else {
    errors.push('알 수 없는 반투명 방식입니다.');
  }

  return errors;
}

/**
 * CustomShader 섹션 본문 라인 생성
 */
function buildCustomShaderSectionLines(shaderName, set, drawItem) {
  const isAdvanced = Boolean(set.isAdvanced);
  const blendMode = isAdvanced
    ? (set.blendMode || 'ADD BLEND_FACTOR INV_BLEND_FACTOR').trim()
    : 'ADD BLEND_FACTOR INV_BLEND_FACTOR';
  const alphaMode = isAdvanced ? (set.alphaMode || '').trim() : '';
  const psFile = isAdvanced ? (set.psFile || '').trim() : '';
  const usesBlendFactor =
    !isAdvanced || /BLEND_FACTOR/i.test(blendMode) || /BLEND_FACTOR/i.test(alphaMode);

  const lines = [`[${shaderName}]`];

  if (psFile) {
    lines.push(`ps = ${psFile}`);
  }

  if (alphaMode) {
    lines.push(`blend[0] = ${blendMode}`);
    lines.push(`alpha[0] = ${alphaMode}`);
  } else {
    lines.push(`blend = ${blendMode}`);
  }

  if (usesBlendFactor) {
    const r = formatNumber(set.blendR, 0.8);
    const g = formatNumber(set.blendUniform ? set.blendR : set.blendG, 0.8);
    const b = formatNumber(set.blendUniform ? set.blendR : set.blendB, 0.8);
    const a = formatNumber(set.blendA, 1.0);
    lines.push(`blend_factor[0] = ${r}`);
    lines.push(`blend_factor[1] = ${g}`);
    lines.push(`blend_factor[2] = ${b}`);
    lines.push(`blend_factor[3] = ${a}`);
  }

  if (isAdvanced) {
    if (set.alphaToCoverageFalse) {
      lines.push('alpha_to_coverage = false');
    }
    if (set.depthWriteZero) {
      lines.push('depth_enable = true');
      if (set.depthFunc) {
        lines.push(`depth_func = ${set.depthFunc}`);
      }
      lines.push('depth_write_mask = zero');
    }
    if (set.stencilDisable) {
      lines.push('stencil_enable = false');
    }
    if (set.cullNone) {
      lines.push('cull = none');
    }
  }

  if (set.handlingSkip) {
    lines.push('handling = skip');
  }

  if (isAdvanced && set.skipShadowDepth) {
    lines.push('if ps != 770079');
    lines.push(`\tdrawindexed = ${drawItem.drawValue}`);
    lines.push('endif');
  } else {
    lines.push(`drawindexed = ${drawItem.drawValue}`);
  }
  return lines;
}

/**
 * ZZMI 하이브리드: TTL alpha 값으로부터 인게임 네이티브 blend_factor 계산
 * 공식: 1 - (1 - alpha) * 3 (0.0 ~ 1.0 클램프)
 */
export function computeHybridNativeBlendFactor(ttlAlpha) {
  const a = Number(ttlAlpha);
  if (!Number.isFinite(a)) return 0.85;
  const bf = 1 - (1 - a) * 3;
  return Math.max(0, Math.min(1, Math.round(bf * 1000) / 1000));
}

/**
 * ZZMI 하이브리드: 인게임 네이티브 blend_factor로부터 TTL alpha 역산
 * 공식: 1 - (1 - bf) / 3 (0.0 ~ 1.0 클램프)
 */
export function computeHybridTtlAlphaFromNative(nativeBf) {
  const bf = Number(nativeBf);
  if (!Number.isFinite(bf)) return 0.95;
  const a = 1 - (1 - bf) / 3;
  return Math.max(0, Math.min(1, Math.round(a * 1000) / 1000));
}

/**
 * ZZMI 하이브리드 전용 네이티브 CustomShader 섹션 생성
 * - blend_factor = 1 - (1 - alpha) * 3.0 계산된 고정 숫자 기입
 * - 근접 카메라 대응 Reverse-Z 깊이(greater_equal, write=all) 및 스텐실(ref=128) 복원 필수 포함
 */
function buildHybridCustomShaderLines(shaderName, alpha, drawItem) {
  const nativeBf = formatNumber(computeHybridNativeBlendFactor(alpha), 0.85);
  return [
    `[${shaderName}]`,
    'blend = ADD BLEND_FACTOR INV_BLEND_FACTOR',
    `blend_factor[0] = ${nativeBf}`,
    `blend_factor[1] = ${nativeBf}`,
    `blend_factor[2] = ${nativeBf}`,
    'blend_factor[3] = 1',
    'depth_enable = true',
    'depth_func = greater_equal',
    'depth_write_mask = all',
    'stencil_enable = true',
    'stencil_read_mask = 0xff',
    'stencil_write_mask = 0xff',
    'stencil_ref = 128',
    'stencil_front = always replace keep keep',
    'stencil_back = always replace keep keep',
    'handling = skip',
    `drawindexed = ${drawItem.drawValue}`,
  ];
}

/**
 * ZZMI 하이브리드 호출 블록 생성 (그림자 패스 최상단 순서 중요)
 * - 그림자 패스(!@o0 && @oD && ps != 770079): $in_world = 1 기록 + 일반 drawindexed
 * - 월드(DRAW_TYPE == 4 || $in_world == 1): 불투명은 일반 drawindexed, 반투명은 if @ps-t3 내부에서 CustomShader 호출
 * - 캐선창/UI(else): TTL 드로우
 */
function buildHybridCallLines(drawItem, { alpha, shaderName, keepDrawComment }) {
  const indent = drawItem.indent || '';
  const inner = `${indent}\t`;
  const inner2 = `${indent}\t\t`;
  const { p1, p2, p3 } = parseDrawIndexedParams(drawItem.drawValue);
  const isOpaque = !shaderName || Number(alpha) >= 1;
  const aStr = isOpaque ? '1' : formatNumber(alpha, 0.95);

  const lines = [
    `${indent}if !@o0 && @oD && ps != 770079`,
    `${inner}$in_world = 1`,
    `${inner}drawindexed = ${drawItem.drawValue}`,
    `${indent}elif DRAW_TYPE == 4 || $in_world == 1`,
  ];
  if (isOpaque) {
    lines.push(`${inner}drawindexed = ${drawItem.drawValue}`);
  } else {
    lines.push(`${inner}if @ps-t3`);
    lines.push(`${inner2}run = ${shaderName}`);
    lines.push(`${inner}endif`);
  }
  lines.push(`${indent}else`, `${inner}$\\TTL\\alpha = ${aStr}`);
  if (p1) lines.push(`${inner}$\\TTL\\_1 = ${p1}`);
  lines.push(`${inner}$\\TTL\\_2 = ${p2 || '0'}`);
  if (p3 && p3 !== '0') {
    lines.push(`${inner}$\\TTL\\_3 = ${p3}`);
  }
  lines.push(`${inner}run = CommandList\\TTL\\Draw`);
  lines.push(`${indent}endif`);

  if (keepDrawComment) {
    lines.push(`${indent}; drawindexed = ${drawItem.drawValue}`);
  }
  return lines;
}

/**
 * [Constants] / [Present]의 $in_world 프레임 플래그 자동 주입 또는 정리
 */
function syncInWorldFlagSections(lines, needInWorld, hadHybridBefore) {
  const result = [...lines];

  const findSectionRange = sectionNameLower => {
    let start = -1;
    for (let i = 0; i < result.length; i++) {
      const m = result[i].trim().match(/^\[([^\]]+)\]/);
      if (!m) continue;
      if (start !== -1) return { start, end: i - 1 };
      if (m[1].trim().toLowerCase() === sectionNameLower) start = i;
    }
    if (start !== -1) return { start, end: result.length - 1 };
    return null;
  };

  if (needInWorld) {
    // 1) [Constants]에 global $in_world = 0 보장
    let constRange = findSectionRange('constants');
    if (constRange) {
      let hasDecl = false;
      for (let i = constRange.start + 1; i <= constRange.end; i++) {
        if (/^global\b.*\b\$in_world\b/i.test(result[i].trim())) {
          hasDecl = true;
          break;
        }
      }
      if (!hasDecl) {
        result.splice(constRange.start + 1, 0, 'global $in_world = 0');
      }
    } else {
      // 첫 섹션 헤더 직전(namespace/상단 주석 아래)에 [Constants] 삽입
      let insertAt = result.findIndex(l => /^\[[^\]]+\]/.test(l.trim()));
      if (insertAt === -1) insertAt = 0;
      const block = ['[Constants]', 'global $in_world = 0', ''];
      result.splice(insertAt, 0, ...block);
    }

    // 2) [Present]에 post $in_world = 0 보장
    const presentRange = findSectionRange('present');
    if (presentRange) {
      let hasPost = false;
      for (let i = presentRange.start + 1; i <= presentRange.end; i++) {
        if (/^post\s+\$in_world\s*=\s*0\b/i.test(result[i].trim())) {
          hasPost = true;
          break;
        }
      }
      if (!hasPost) {
        result.splice(presentRange.start + 1, 0, 'post $in_world = 0');
      }
    } else {
      constRange = findSectionRange('constants');
      const insertAt = constRange ? constRange.end + 1 : 0;
      const block = ['', '[Present]', 'post $in_world = 0', ''];
      result.splice(insertAt, 0, ...block);
    }
  } else if (hadHybridBefore) {
    // 하이브리드 세트가 모두 제거된 경우 자동 삽입했던 $in_world 라인 정리
    const removeLineAndEmptySection = (sectionNameLower, lineRegex) => {
      const range = findSectionRange(sectionNameLower);
      if (!range) return;
      for (let i = range.end; i > range.start; i--) {
        if (lineRegex.test(result[i].trim())) {
          result.splice(i, 1);
        }
      }
      const updated = findSectionRange(sectionNameLower);
      if (!updated) return;
      let hasOtherContent = false;
      for (let i = updated.start + 1; i <= updated.end; i++) {
        if (result[i].trim() !== '') {
          hasOtherContent = true;
          break;
        }
      }
      if (!hasOtherContent) {
        result.splice(updated.start, updated.end - updated.start + 1);
      }
    };

    removeLineAndEmptySection('present', /^post\s+\$in_world\s*=\s*0\b/i);
    removeLineAndEmptySection('constants', /^global\s+\$in_world\s*=\s*0\b/i);
  }

  return result;
}

/**
 * TTL 단일 투명도 라인 생성
 */
function buildTtlAlphaLines(set, drawItem) {
  const indent = drawItem.indent || '';
  const { p1, p2, p3 } = parseDrawIndexedParams(drawItem.drawValue);
  const lines = [];

  lines.push(`${indent}$\\TTL\\alpha = ${formatNumber(set.ttlAlpha, 0.8)}`);
  if (p1) lines.push(`${indent}$\\TTL\\_1 = ${p1}`);
  lines.push(`${indent}$\\TTL\\_2 = ${p2 || '0'}`);
  if (p3 && p3 !== '0') {
    lines.push(`${indent}$\\TTL\\_3 = ${p3}`);
  }
  lines.push(`${indent}run = CommandList\\TTL\\Draw`);
  if (set.keepTtlDrawComment) {
    lines.push(`${indent}; drawindexed = ${drawItem.drawValue}`);
  }
  return lines;
}

/**
 * TTL 텍스처 마스크 라인 생성
 */
function buildTtlTextureLines(set, drawItem, resolvedResourceName) {
  const indent = drawItem.indent || '';
  const { p1, p2, p3 } = parseDrawIndexedParams(drawItem.drawValue);
  const lines = [];

  lines.push(`${indent}Resource\\TTL\\TransparencyTex = ref ${resolvedResourceName}`);
  lines.push(`${indent}$\\TTL\\mask_channel = ${Number(set.maskChannel ?? 3)}`);
  lines.push(`${indent}$\\TTL\\mask_invert = ${Number(set.maskInvert ?? 0)}`);
  lines.push(`${indent}$\\TTL\\alpha = ${formatNumber(set.ttlAlpha, 1)}`);
  if (p1) lines.push(`${indent}$\\TTL\\_1 = ${p1}`);
  lines.push(`${indent}$\\TTL\\_2 = ${p2 || '0'}`);
  if (p3 && p3 !== '0') {
    lines.push(`${indent}$\\TTL\\_3 = ${p3}`);
  }
  lines.push(`${indent}run = CommandList\\TTL\\Draw`);
  if (set.keepTtlDrawComment) {
    lines.push(`${indent}; drawindexed = ${drawItem.drawValue}`);
  }
  return lines;
}

/**
 * 파일 기반 텍스처에 대해 기존 동일 filename 리소스를 찾거나 새 리소스명 결정
 */
function resolveTextureResourceForSet(set, doc, extraResourceNamesLower, pendingNewResources) {
  if (set.textureSourceType !== 'file') {
    return set.textureResource || '';
  }

  const relPath = (set.textureFilePath || '').trim();
  if (!relPath) return '';
  const normRel = relPath.replace(/\\/g, '/').toLowerCase();

  // 1. 이미 INI에 같은 filename을 가리키는 [Resource...]가 있으면 재사용
  for (const res of doc.textureResources || []) {
    if ((res.filename || '').replace(/\\/g, '/').toLowerCase() === normRel) {
      return res.name;
    }
  }

  // 2. 이번 생성 과정에서 이미 같은 파일로 예약된 리소스가 있으면 재사용
  for (const item of pendingNewResources) {
    if (item.filename.replace(/\\/g, '/').toLowerCase() === normRel) {
      return item.name;
    }
  }

  // 3. 새 [Resource...] 섹션 이름 할당
  const name = buildResourceNameFromFile(relPath, extraResourceNamesLower);
  extraResourceNamesLower.add(name.toLowerCase());
  pendingNewResources.push({ name, filename: relPath });
  return name;
}

/**
 * 우측 패널 코드 미리보기용 스니펫 생성
 */
export function generateSetPreview(set, doc) {
  if (!set || !doc) return '; 미리볼 내용이 없습니다.';

  const selectedItems = (set.selectedDrawIds || [])
    .map(id => doc.drawItemsById.get(id))
    .filter(Boolean);

  const sampleItem = selectedItems[0] || {
    drawValue: '1245, 11799, 0',
    indent: '',
    comment: 'SampleMesh',
    sectionName: 'TextureOverrideSample',
    existingTransparency: null,
  };

  if (set.mode === 'custom_shader') {
    const prefix = sanitizeSectionPrefix(set.shaderPrefix);
    const shaderName = selectedItems.length > 1 ? `${prefix}01` : `${prefix}01`;
    const callLines = [`run = ${shaderName}`];
    if (set.keepDrawComment) {
      callLines.push(`; drawindexed = ${sampleItem.drawValue}`);
    }

    const sectionLines = buildCustomShaderSectionLines(shaderName, set, sampleItem);
    const extraNote =
      selectedItems.length > 1
        ? `\n\n; ... 외 ${selectedItems.length - 1}개 항목도 개별 [${prefix}02] 등으로 생성됩니다.`
        : '';

    return [
      `; [적용 위치: ${sampleItem.sectionName}]`,
      ...callLines,
      '',
      ...sectionLines,
    ].join('\n') + extraNote;
  }

  if (set.mode === 'ttl_alpha') {
    const ttlLines = buildTtlAlphaLines(set, { ...sampleItem, indent: '' });
    return [
      `; [적용 위치: ${sampleItem.sectionName}] (ZZMI 전용)`,
      ...ttlLines,
    ].join('\n');
  }

  if (set.mode === 'ttl_texture') {
    const tempNames = new Set(doc.allSectionNamesLower || []);
    const tempPending = [];
    const resName =
      resolveTextureResourceForSet(set, doc, tempNames, tempPending) || '(리소스 미선택)';
    const ttlLines = buildTtlTextureLines(set, { ...sampleItem, indent: '' }, resName);

    const out = [
      `; [적용 위치: ${sampleItem.sectionName}] (ZZMI 전용)`,
      ...ttlLines,
    ];
    if (tempPending.length > 0) {
      out.push('', '; [자동 생성될 텍스처 리소스 섹션]');
      out.push(`[${tempPending[0].name}]`);
      out.push(`filename = ${tempPending[0].filename}`);
    }
    return out.join('\n');
  }

  if (set.mode === 'zzmi_hybrid') {
    const alpha = Number(set.ttlAlpha ?? 0.95);
    const isOpaque = alpha >= 1;
    const shaderName = isOpaque ? '' : 'CustomShaderHybrid01';
    const callLines = buildHybridCallLines(
      { ...sampleItem, indent: '' },
      { alpha, shaderName, keepDrawComment: Boolean(set.keepTtlDrawComment) }
    );
    const out = [
      '; [상단 자동 추가: Constants / Present]',
      '[Constants]',
      'global $in_world = 0',
      '',
      '[Present]',
      'post $in_world = 0',
      '',
      `; [적용 위치: ${sampleItem.sectionName}] (ZZMI 하이브리드)`,
      ...callLines,
    ];
    if (!isOpaque) {
      out.push('', ...buildHybridCustomShaderLines(shaderName, alpha, sampleItem));
    }
    if (set.includeOpaqueInTtl) {
      out.push(
        '',
        '; ※ 같은 섹션의 미선택 불투명 파츠도 캐선창 1px 틈 방지를 위해 TTL(alpha=1) 하이브리드 블록으로 자동 감싸집니다.'
      );
    }
    return out.join('\n');
  }

  return '';
}

/**
 * 전체 세트 설정을 바탕으로 수정된 전체 INI 텍스트 생성
 */
export function generateModifiedIni(doc, sets) {
  if (!doc) return '';

  const validSets = (sets || []).filter(s => validateSet(s, doc).length === 0);

  // itemId -> set 매핑 (유효 세트만 반영)
  const itemToSet = new Map();
  for (const s of validSets) {
    for (const id of s.selectedDrawIds || []) {
      if (doc.drawItemsById.has(id) && !itemToSet.has(id)) {
        itemToSet.set(id, s);
      }
    }
  }

  // 비-반투명 섹션 이름 집합 (충돌 방지용)
  const usedSectionNamesLower = new Set();
  for (const sec of doc.sections) {
    if (!doc.customShadersByName.has(sec.name.toLowerCase())) {
      usedSectionNamesLower.add(sec.name.toLowerCase());
    }
  }

  // 기존 CustomShader 중 이번에 재사용될 섹션 및 신규 생성될 섹션 계획
  const itemAssignedShaderName = new Map(); // itemId -> shaderSectionName
  const shaderSectionDefs = new Map(); // lowerShaderName -> { name, lines, ownerSectionName, existingSec }
  const prefixCounters = new Map(); // lowerPrefix -> nextInt

  const allocateShaderName = (prefix, preferredExistingName = null) => {
    const cleanPrefix = sanitizeSectionPrefix(prefix);
    // 기존 섹션명이 같은 접두사로 시작하고 아직 미사용이면 제자리 재사용 (최소 Diff)
    if (
      preferredExistingName &&
      preferredExistingName.toLowerCase().startsWith(cleanPrefix.toLowerCase()) &&
      !usedSectionNamesLower.has(preferredExistingName.toLowerCase())
    ) {
      usedSectionNamesLower.add(preferredExistingName.toLowerCase());
      return preferredExistingName;
    }

    const pKey = cleanPrefix.toLowerCase();
    let num = prefixCounters.get(pKey) || 1;
    while (true) {
      const suffix = String(num).padStart(2, '0');
      const candidate = `${cleanPrefix}${suffix}`;
      if (!usedSectionNamesLower.has(candidate.toLowerCase())) {
        usedSectionNamesLower.add(candidate.toLowerCase());
        prefixCounters.set(pKey, num + 1);
        return candidate;
      }
      num++;
    }
  };

  // 1차 패스: 기존 섹션명 재사용 우선 예약 (CustomShader & ZZMI 하이브리드)
  for (const item of doc.allDrawItems) {
    const set = itemToSet.get(item.id);
    if (!set) continue;
    const isCs = set.mode === 'custom_shader';
    const isHybridSemi = set.mode === 'zzmi_hybrid' && Number(set.ttlAlpha ?? 0.95) < 1;
    if (!isCs && !isHybridSemi) continue;

    const ext = item.existingTransparency;
    if (ext && (ext.mode === 'custom_shader' || ext.mode === 'zzmi_hybrid') && ext.shaderSectionName) {
      const targetPrefix = isCs
        ? set.shaderPrefix || 'CustomShaderTransparency'
        : set.shaderPrefix || 'CustomShaderHybrid';
      const cleanPrefix = sanitizeSectionPrefix(targetPrefix, isCs ? 'CustomShaderTransparency' : 'CustomShaderHybrid');
      if (
        ext.shaderSectionName.toLowerCase().startsWith(cleanPrefix.toLowerCase()) &&
        !usedSectionNamesLower.has(ext.shaderSectionName.toLowerCase())
      ) {
        usedSectionNamesLower.add(ext.shaderSectionName.toLowerCase());
        itemAssignedShaderName.set(item.id, ext.shaderSectionName);
      }
    }
  }

  // 2차 패스: 나머지 CustomShader / ZZMI 하이브리드 항목 이름 할당 + 섹션 본문 생성
  for (const item of doc.allDrawItems) {
    const set = itemToSet.get(item.id);
    if (!set) continue;
    const isCs = set.mode === 'custom_shader';
    const isHybridSemi = set.mode === 'zzmi_hybrid' && Number(set.ttlAlpha ?? 0.95) < 1;
    if (!isCs && !isHybridSemi) continue;

    let shaderName = itemAssignedShaderName.get(item.id);
    if (!shaderName) {
      const fallbackPrefix = isCs ? 'CustomShaderTransparency' : 'CustomShaderHybrid';
      shaderName = allocateShaderName(set.shaderPrefix || fallbackPrefix);
      itemAssignedShaderName.set(item.id, shaderName);
    }

    const existingSec = doc.customShadersByName.get(shaderName.toLowerCase()) || null;
    shaderSectionDefs.set(shaderName.toLowerCase(), {
      name: shaderName,
      lines: isCs
        ? buildCustomShaderSectionLines(shaderName, set, item)
        : buildHybridCustomShaderLines(shaderName, set.ttlAlpha, item),
      ownerSectionName: item.sectionName,
      existingSec,
    });
  }

  // 같은 섹션의 미선택 불투명 파츠를 TTL(alpha=1) 하이브리드에 자동 포함할 섹션 집합
  const sectionsWithAutoOpaqueHybrid = new Map(); // sectionName -> keepDrawComment
  for (const item of doc.allDrawItems) {
    const set = itemToSet.get(item.id);
    if (set && set.mode === 'zzmi_hybrid' && set.includeOpaqueInTtl) {
      sectionsWithAutoOpaqueHybrid.set(item.sectionName, Boolean(set.keepTtlDrawComment));
    }
  }

  // 신규 텍스처 [Resource...] 섹션 예약 (TTL 텍스처 파일 모드)
  const pendingNewResources = [];
  const setResolvedTextureResource = new Map(); // set.id -> resourceName
  for (const set of validSets) {
    if (set.mode !== 'ttl_texture') continue;
    const resName = resolveTextureResourceForSet(
      set,
      doc,
      usedSectionNamesLower,
      pendingNewResources
    );
    setResolvedTextureResource.set(set.id, resName);
  }

  // 라인 치환 작업 목록 수집: { startLine, endLine, newLines }
  const replacements = [];

  // A. 각 drawItem 위치 치환 (주입 / 갱신 / 원복)
  for (const item of doc.allDrawItems) {
    const set = itemToSet.get(item.id);
    const ext = item.existingTransparency;

    if (set) {
      let newLines = [];
      if (set.mode === 'custom_shader') {
        const shaderName = itemAssignedShaderName.get(item.id);
        newLines.push(`${item.indent}run = ${shaderName}`);
        if (set.keepDrawComment) {
          newLines.push(`${item.indent}; drawindexed = ${item.drawValue}`);
        }
      } else if (set.mode === 'ttl_alpha') {
        newLines = buildTtlAlphaLines(set, item);
      } else if (set.mode === 'ttl_texture') {
        const resName = setResolvedTextureResource.get(set.id);
        newLines = buildTtlTextureLines(set, item, resName);
      } else if (set.mode === 'zzmi_hybrid') {
        const alpha = Number(set.ttlAlpha ?? 0.95);
        const shaderName = alpha < 1 ? itemAssignedShaderName.get(item.id) : '';
        newLines = buildHybridCallLines(item, {
          alpha,
          shaderName,
          keepDrawComment: Boolean(set.keepTtlDrawComment),
        });
      }

      replacements.push({
        startLine: item.replaceStartLine,
        endLine: item.replaceEndLine,
        newLines,
      });
    } else if (!item.isAuto && sectionsWithAutoOpaqueHybrid.has(item.sectionName)) {
      // 하이브리드 섹션의 미선택 불투명 파츠 -> 캐선창 1px 틈 방지용 불투명(alpha=1) 하이브리드 블록 적용
      const keepComment = sectionsWithAutoOpaqueHybrid.get(item.sectionName);
      replacements.push({
        startLine: item.replaceStartLine,
        endLine: item.replaceEndLine,
        newLines: buildHybridCallLines(item, {
          alpha: 1,
          shaderName: '',
          keepDrawComment: keepComment,
        }),
      });
    } else if (ext) {
      // 이전에 반투명이 적용되어 있었지만 현재 어떤 세트에도 속하지 않음 -> 원래 drawindexed로 원복
      replacements.push({
        startLine: item.replaceStartLine,
        endLine: item.replaceEndLine,
        newLines: [`${item.indent}drawindexed = ${item.drawValue}`],
      });
    }
  }

  // B. 기존 반투명 [CustomShader...] 섹션 갱신 또는 삭제
  for (const [lowerName, oldCs] of doc.customShadersByName.entries()) {
    const newDef = shaderSectionDefs.get(lowerName);
    if (newDef) {
      // 기존 섹션의 뒤따르는 빈 줄 유지
      let contentEnd = oldCs.endLine;
      while (contentEnd > oldCs.startLine && doc.lines[contentEnd].trim() === '') {
        contentEnd--;
      }
      replacements.push({
        startLine: oldCs.startLine,
        endLine: contentEnd,
        newLines: newDef.lines,
      });
    } else {
      // 더 이상 사용되지 않는 기존 반투명 CustomShader 섹션 제거 (뒤따르는 빈 줄 1개까지 정리)
      let removeEnd = oldCs.endLine;
      replacements.push({
        startLine: oldCs.startLine,
        endLine: removeEnd,
        newLines: [],
      });
    }
  }

  // C. 새로 추가해야 할 [CustomShader...] 섹션들을 소유 섹션 바로 뒤에 삽입
  const newShadersByOwner = new Map(); // ownerSectionName -> def[]
  for (const def of shaderSectionDefs.values()) {
    if (def.existingSec) continue; // 이미 제자리 갱신됨
    if (!newShadersByOwner.has(def.ownerSectionName)) {
      newShadersByOwner.set(def.ownerSectionName, []);
    }
    newShadersByOwner.get(def.ownerSectionName).push(def);
  }

  const insertionsAfterLine = new Map(); // lineIndex -> string[]
  for (const [ownerName, defs] of newShadersByOwner.entries()) {
    const ownerSec = doc.sections.find(s => s.name === ownerName);
    const insertLine = ownerSec ? ownerSec.endLine : doc.lines.length - 1;
    const block = [];
    for (const def of defs) {
      block.push('');
      block.push(...def.lines);
    }
    const existing = insertionsAfterLine.get(insertLine) || [];
    insertionsAfterLine.set(insertLine, [...existing, ...block]);
  }

  // 라인별 적용 (위에서 아래로 순회하며 새 라인 배열 구성)
  replacements.sort((a, b) => a.startLine - b.startLine);

  const outLines = [];
  let repIdx = 0;

  for (let i = 0; i < doc.lines.length; ) {
    if (repIdx < replacements.length && i === replacements[repIdx].startLine) {
      const rep = replacements[repIdx];
      outLines.push(...rep.newLines);
      // 해당 범위 끝 라인에 삽입 예약이 있으면 함께 추가
      for (let k = rep.startLine; k <= rep.endLine; k++) {
        if (insertionsAfterLine.has(k)) {
          outLines.push(...insertionsAfterLine.get(k));
        }
      }
      i = rep.endLine + 1;
      repIdx++;
      continue;
    }

    outLines.push(doc.lines[i]);
    if (insertionsAfterLine.has(i)) {
      outLines.push(...insertionsAfterLine.get(i));
    }
    i++;
  }

  // D. 신규 텍스처 [Resource...] 섹션 추가 (문서 끝)
  if (pendingNewResources.length > 0) {
    if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== '') {
      outLines.push('');
    }
    for (const res of pendingNewResources) {
      outLines.push(`[${res.name}]`);
      outLines.push(`filename = ${res.filename}`);
      outLines.push('');
    }
  }

  // E. ZZMI 하이브리드용 [Constants] / [Present] $in_world 플래그 동기화
  const hasActiveHybrid = validSets.some(s => s.mode === 'zzmi_hybrid');
  const hadHybridBefore = doc.allDrawItems.some(
    it => it.existingTransparency?.mode === 'zzmi_hybrid'
  );
  const syncedLines = syncInWorldFlagSections(outLines, hasActiveHybrid, hadHybridBefore);

  // 과도한 연속 빈 줄(3줄 이상)을 최대 2줄로 정리
  const cleaned = [];
  let blankRun = 0;
  for (const line of syncedLines) {
    if (line.trim() === '') {
      blankRun++;
      if (blankRun <= 2) cleaned.push(line);
    } else {
      blankRun = 0;
      cleaned.push(line);
    }
  }

  return cleaned.join(doc.lineEnding);
}
