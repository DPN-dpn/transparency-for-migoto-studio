/**
 * ui/set_editor.js
 * 우측 반투명 세트 상세 편집 패널
 * - 세트 이름
 * - 반투명 방식 선택 (CustomShader / TTL 단일 투명도 / TTL 텍스처 마스크)
 * - 방식별 옵션 설정 (슬라이더/숫자, 기존 리소스 or 모드 폴더 텍스처 파일 선택)
 * - 섹션별 drawindexed 탐지 및 체크박스 선택
 * - 실시간 생성 코드 프리뷰
 */
import {
  toElement,
  escapeHtml,
  getShortSectionName,
  formatNumber,
  buildResourceNameFromFile,
  computeRelativePath,
} from '../core/utils.js';
import {
  generateSetPreview,
  validateSet,
  computeHybridNativeBlendFactor,
  computeHybridTtlAlphaFromNative,
} from '../core/generator.js';

const MODE_DEFS = [
  {
    id: 'custom_shader',
    title: 'CustomShader (범용)',
    badge: '공용',
    badgeClass: 'accent',
    desc: 'blend_factor 기반 반투명. 모든 XXMI/3DMigoto 게임 호환 (개별 CustomShader 섹션 생성).',
  },
  {
    id: 'ttl_alpha',
    title: 'TTL 단일 투명도',
    badge: 'ZZMI 전용',
    badgeClass: 'warn',
    desc: '$\\TTL\\alpha 값으로 간편하게 반투명 적용. 코드가 짧고 그림자 겹침 버그 없음.',
  },
  {
    id: 'ttl_texture',
    title: 'TTL 텍스처 마스크',
    badge: 'ZZMI 전용',
    badgeClass: 'warn',
    desc: '텍스처 채널(R/G/B/A)로 파츠 분리 없이 세밀한 반투명 마스크 적용.',
  },
  {
    id: 'zzmi_hybrid',
    title: 'ZZMI 하이브리드',
    badge: 'ZZMI 추천',
    badgeClass: 'success',
    desc: '인게임 월드=네이티브 블렌딩(특수효과·안개 유지), 캐선창=TTL로 자동 분기.',
  },
];

const MASK_CHANNEL_OPTIONS = [
  { value: '0', label: '0 — Red (R)' },
  { value: '1', label: '1 — Green (G)' },
  { value: '2', label: '2 — Blue (B)' },
  { value: '3', label: '3 — Alpha (A)' },
];

const BLEND_OP_OPTIONS = [
  'ADD',
  'SUBTRACT',
  'REV_SUBTRACT',
  'MIN',
  'MAX',
].map(v => ({ value: v, label: v }));

const BLEND_FACTOR_OPTIONS = [
  'ZERO',
  'ONE',
  'SRC_COLOR',
  'INV_SRC_COLOR',
  'SRC_ALPHA',
  'INV_SRC_ALPHA',
  'DEST_ALPHA',
  'INV_DEST_ALPHA',
  'DEST_COLOR',
  'INV_DEST_COLOR',
  'SRC_ALPHA_SAT',
  'BLEND_FACTOR',
  'INV_BLEND_FACTOR',
].map(v => ({ value: v, label: v }));

const DEPTH_FUNC_OPTIONS = [
  { value: '', label: '게임 기본값 유지' },
  { value: 'greater_equal', label: 'greater_equal (Reverse-Z: SRMI·ZZMI 등)' },
  { value: 'less_equal', label: 'less_equal (표준 Z)' },
  { value: 'greater', label: 'greater' },
  { value: 'less', label: 'less' },
  { value: 'always', label: 'always' },
  { value: 'never', label: 'never' },
];

function parseBlendTriplet(expr, fallback = ['ADD', 'BLEND_FACTOR', 'INV_BLEND_FACTOR']) {
  const parts = String(expr || '')
    .trim()
    .toUpperCase()
    .split(/\s+/)
    .filter(Boolean);
  return [
    parts[0] || fallback[0],
    parts[1] || fallback[1],
    parts[2] || fallback[2],
  ];
}

function withCurrentOption(baseOptions, currentVal) {
  if (!currentVal || baseOptions.some(o => o.value === currentVal)) {
    return baseOptions;
  }
  return [...baseOptions, { value: currentVal, label: currentVal }];
}

/**
 * 슬라이더(0.0 ~ 1.0) + 숫자 입력 조합 위젯
 */
function createOpacitySliderRow({ label, value, onChange }) {
  const row = document.createElement('div');
  row.className = 'trp-slider-row';

  const lbl = document.createElement('span');
  lbl.className = 'trp-slider-label';
  lbl.textContent = label;

  const range = document.createElement('input');
  range.type = 'range';
  range.className = 'trp-range';
  range.min = '0';
  range.max = '1';
  range.step = '0.01';
  range.value = String(Number.isFinite(Number(value)) ? Number(value) : 0.8);

  const num = document.createElement('input');
  num.type = 'number';
  num.className = 'trp-num-inline';
  num.min = '0';
  num.max = '1';
  num.step = '0.05';
  num.value = formatNumber(value, 0.8);

  range.addEventListener('input', () => {
    const v = parseFloat(range.value);
    if (Number.isFinite(v)) {
      num.value = formatNumber(v, 0.8);
      onChange(v);
    }
  });

  num.addEventListener('change', () => {
    let v = parseFloat(num.value);
    if (!Number.isFinite(v)) v = 0.8;
    v = Math.max(0, Math.min(1, v));
    range.value = String(v);
    num.value = formatNumber(v, 0.8);
    onChange(v);
  });

  row.append(lbl, range, num);
  return row;
}

export function createSetEditorPane({ context, state, onChange, onRefreshTextures }) {
  const root = document.createElement('div');
  root.className = 'trp-right-pane';

  const scroll = context.ui.createScrollContainer({ direction: 'vertical' });
  const inner = document.createElement('div');
  inner.className = 'trp-editor-scroll-inner';
  scroll.append(inner);
  root.append(toElement(scroll));

  // 필터 상태 (렌더 간 유지)
  let sectionFilter = '__all__';
  let searchQuery = '';

  function getSelectedSet() {
    return (state.sets || []).find(s => s.id === state.selectedSetId) || null;
  }

  function getOwnerMap(excludeSetId) {
    const map = new Map(); // drawId -> setName
    for (const s of state.sets || []) {
      if (s.id === excludeSetId) continue;
      for (const id of s.selectedDrawIds || []) {
        map.set(id, s.name || '다른 세트');
      }
    }
    return map;
  }

  function render() {
    const set = getSelectedSet();
    const doc = state.doc;
    inner.innerHTML = '';

    if (!set) {
      const empty = document.createElement('div');
      empty.className = 'trp-empty-state';
      empty.innerHTML = `
        <div style="font-size: 26px;">💎</div>
        <div style="font-weight: 600; font-size: 14px;">편집할 반투명 세트를 선택하거나 추가하세요</div>
        <div style="font-size: 12px;">
          좌측의 <b>[세트 추가]</b> 버튼으로 새 반투명 세트를 만든 뒤,<br/>
          적용할 <code>drawindexed</code> 구문과 반투명 방식을 설정할 수 있습니다.
        </div>
      `;
      inner.append(empty);
      return;
    }

    // 실시간 미리보기 엘리먼트 참조 (부분 갱신용)
    let previewPre = null;
    let validationWrap = null;

    const refreshPreviewOnly = () => {
      if (previewPre) {
        previewPre.textContent = generateSetPreview(set, doc);
      }
      if (validationWrap) {
        renderValidationBox(validationWrap, set, doc);
      }
      if (typeof onChange === 'function') onChange({ soft: true });
    };

    // =================================================================
    // 1. 세트 기본 정보
    // =================================================================
    const basicBox = document.createElement('div');
    basicBox.className = 'trp-section-box';

    const basicHeader = document.createElement('div');
    basicHeader.className = 'trp-section-title-row';
    basicHeader.innerHTML = `<span class="trp-section-title">1. 세트 이름</span>`;

    const nameInput = context.ui.createInput({
      placeholder: '예: 고글 반투명, 스타킹 시스루',
      value: set.name || '',
      onInput: val => {
        set.name = val;
        if (typeof onChange === 'function') onChange({ soft: true });
      },
    });

    basicBox.append(basicHeader, toElement(nameInput));
    inner.append(basicBox);

    // =================================================================
    // 2. 반투명 방식 선택
    // =================================================================
    const modeBox = document.createElement('div');
    modeBox.className = 'trp-section-box';

    const modeHeader = document.createElement('div');
    modeHeader.className = 'trp-section-title-row';
    modeHeader.innerHTML = `<span class="trp-section-title">2. 반투명 방식 선택</span>`;
    modeBox.append(modeHeader);

    const modeGrid = document.createElement('div');
    modeGrid.className = 'trp-mode-grid';

    for (const def of MODE_DEFS) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'trp-mode-card' + (set.mode === def.id ? ' active' : '');
      card.innerHTML = `
        <div class="trp-mode-card-header">
          <span class="trp-mode-card-title">${escapeHtml(def.title)}</span>
          <span class="trp-tag ${def.badgeClass}">${escapeHtml(def.badge)}</span>
        </div>
        <div class="trp-mode-card-desc">${escapeHtml(def.desc)}</div>
      `;
      card.addEventListener('click', () => {
        if (set.mode === def.id) return;
        set.mode = def.id;
        // TTL 텍스처로 처음 전환 시 기본 alpha=1 및 첫 리소스 자동 선택 편의 제공
        if (def.id === 'ttl_texture') {
          if (!set.textureResource && doc?.textureResources?.length > 0) {
            set.textureResource = doc.textureResources[0].name;
          }
          if (set.ttlAlpha === 0.8 && !set.isDetected) {
            set.ttlAlpha = 1.0;
          }
        }
        // 하이브리드 모드로 처음 전환 시 기본 접두사 및 alpha 0.95 (네이티브 0.85) 설정
        if (def.id === 'zzmi_hybrid' && !set.isDetected) {
          if (!set.shaderPrefix || set.shaderPrefix === 'CustomShaderTransparency') {
            set.shaderPrefix = 'CustomShaderHybrid';
          }
          if (set.ttlAlpha === 0.8) {
            set.ttlAlpha = 0.95;
          }
          if (set.includeOpaqueInTtl === undefined) {
            set.includeOpaqueInTtl = true;
          }
        }
        render();
        if (typeof onChange === 'function') onChange({ soft: true });
      });
      modeGrid.append(card);
    }
    modeBox.append(modeGrid);

    if (set.mode === 'ttl_alpha' || set.mode === 'ttl_texture' || set.mode === 'zzmi_hybrid') {
      const zzmiWarn = document.createElement('div');
      zzmiWarn.className = 'trp-notice warn';
      zzmiWarn.innerHTML =
        set.mode === 'zzmi_hybrid'
          ? `<span>⚠️</span><span><b>ZZMI + TTLib 전용 기능:</b> 최상단 그림자 패스(<code>!@o0 &amp;&amp; @oD &amp;&amp; ps != 770079</code>)에서 <code>$in_world = 1</code>을 기록하고, 월드(<code>DRAW_TYPE == 4 || $in_world == 1</code>)는 네이티브 블렌딩, 캐선창은 TTL로 분기합니다.</span>`
          : `<span>⚠️</span><span><b>ZZMI 전용 기능:</b> TTL(Transparency Texture Lib)은 ZZMI 환경에서만 동작합니다. 원신(GIMI), 스타레일(SRMI) 등 다른 게임에서는 <b>CustomShader (범용)</b> 방식을 사용해 주세요.</span>`;
      modeBox.append(zzmiWarn);
    }

    inner.append(modeBox);

    // =================================================================
    // 3. 방식별 세부 설정
    // =================================================================
    const optBox = document.createElement('div');
    optBox.className = 'trp-section-box';

    const optHeader = document.createElement('div');
    optHeader.className = 'trp-section-title-row';
    optHeader.innerHTML = `<span class="trp-section-title">3. 세부 설정</span>`;
    optBox.append(optHeader);

    if (set.mode === 'custom_shader') {
      // 기본 반투명 / 고급 반투명 전환 탭
      const csSegBar = document.createElement('div');
      csSegBar.className = 'trp-seg-bar';

      const btnBasic = document.createElement('button');
      btnBasic.type = 'button';
      btnBasic.className = 'trp-seg-btn' + (!set.isAdvanced ? ' active' : '');
      btnBasic.textContent = '기본 반투명';
      btnBasic.addEventListener('click', () => {
        if (!set.isAdvanced) return;
        set.isAdvanced = false;
        render();
        if (typeof onChange === 'function') onChange({ soft: true });
      });

      const btnAdv = document.createElement('button');
      btnAdv.type = 'button';
      btnAdv.className = 'trp-seg-btn' + (set.isAdvanced ? ' active' : '');
      btnAdv.textContent = '고급 반투명';
      btnAdv.addEventListener('click', () => {
        if (set.isAdvanced) return;
        set.isAdvanced = true;
        render();
        if (typeof onChange === 'function') onChange({ soft: true });
      });

      csSegBar.append(btnBasic, btnAdv);
      optBox.append(csSegBar);

      const renderBlendFactorControls = () => {
        const uniformCb = context.ui.createCheckbox({
          label: 'RGB 불투명도 일괄 설정 (blend_factor[0..2] 동일)',
          checked: Boolean(set.blendUniform),
          onChange: checked => {
            set.blendUniform = checked;
            if (checked) {
              set.blendG = set.blendR;
              set.blendB = set.blendR;
            }
            render();
            if (typeof onChange === 'function') onChange({ soft: true });
          },
        });
        optBox.append(toElement(uniformCb));

        if (set.blendUniform) {
          optBox.append(
            createOpacitySliderRow({
              label: '불투명도 (RGB)',
              value: set.blendR,
              onChange: v => {
                set.blendR = v;
                set.blendG = v;
                set.blendB = v;
                refreshPreviewOnly();
              },
            })
          );
        } else {
          const grid4 = document.createElement('div');
          grid4.className = 'trp-inline-grid-4';
          const channels = [
            { key: 'blendR', label: 'factor[0] (R)' },
            { key: 'blendG', label: 'factor[1] (G)' },
            { key: 'blendB', label: 'factor[2] (B)' },
            { key: 'blendA', label: 'factor[3] (A)' },
          ];
          for (const ch of channels) {
            const inp = context.ui.createNumberInput({
              label: ch.label,
              value: Number(set[ch.key] ?? 0.8),
              min: 0,
              max: 1,
              step: 0.05,
              precision: 3,
              onChange: val => {
                set[ch.key] = val;
                refreshPreviewOnly();
              },
            });
            grid4.append(toElement(inp));
          }
          optBox.append(grid4);
        }
      };

      if (!set.isAdvanced) {
        // ---- 기본 반투명 ----
        renderBlendFactorControls();
      } else {
        // ---- 고급 반투명 ----
        // 1) 블렌드 모드 (blend / blend[0]) 키워드 3분할 선택
        const [bOp, bSrc, bDst] = parseBlendTriplet(set.blendMode, [
          'ADD',
          'BLEND_FACTOR',
          'INV_BLEND_FACTOR',
        ]);
        const blendCard = document.createElement('div');
        blendCard.className = 'trp-sub-card';
        blendCard.innerHTML = `<div class="trp-sub-card-title">블렌드 모드 (blend${set.alphaMode ? '[0]' : ''})</div>`;

        const blendGrid = document.createElement('div');
        blendGrid.className = 'trp-blend-grid-3';

        const updateBlendTriplet = (nextOp, nextSrc, nextDst) => {
          const prevUsesBf =
            /BLEND_FACTOR/i.test(set.blendMode || '') ||
            /BLEND_FACTOR/i.test(set.alphaMode || '');
          set.blendMode = `${nextOp} ${nextSrc} ${nextDst}`;
          const nextUsesBf =
            /BLEND_FACTOR/i.test(set.blendMode) ||
            /BLEND_FACTOR/i.test(set.alphaMode || '');
          if (prevUsesBf !== nextUsesBf) {
            render();
            if (typeof onChange === 'function') onChange({ soft: true });
          } else {
            refreshPreviewOnly();
          }
        };

        const bOpSel = context.ui.createSelect({
          label: '연산 (Op)',
          options: withCurrentOption(BLEND_OP_OPTIONS, bOp),
          value: bOp,
          onChange: v => updateBlendTriplet(v, parseBlendTriplet(set.blendMode)[1], parseBlendTriplet(set.blendMode)[2]),
        });
        const bSrcSel = context.ui.createSelect({
          label: '소스 (Src)',
          options: withCurrentOption(BLEND_FACTOR_OPTIONS, bSrc),
          value: bSrc,
          onChange: v => updateBlendTriplet(parseBlendTriplet(set.blendMode)[0], v, parseBlendTriplet(set.blendMode)[2]),
        });
        const bDstSel = context.ui.createSelect({
          label: '대상 (Dest)',
          options: withCurrentOption(BLEND_FACTOR_OPTIONS, bDst),
          value: bDst,
          onChange: v => updateBlendTriplet(parseBlendTriplet(set.blendMode)[0], parseBlendTriplet(set.blendMode)[1], v),
        });

        blendGrid.append(toElement(bOpSel), toElement(bSrcSel), toElement(bDstSel));
        blendCard.append(blendGrid);
        optBox.append(blendCard);

        // 2) 알파 채널 블렌드 (alpha[0]) 키워드 3분할 선택
        const alphaCard = document.createElement('div');
        alphaCard.className = 'trp-sub-card';

        const useAlphaCb = context.ui.createCheckbox({
          label: '알파 채널 블렌드 (alpha[0]) 지정',
          checked: Boolean(set.alphaMode),
          onChange: checked => {
            set.alphaMode = checked ? 'ADD ONE INV_SRC_ALPHA' : '';
            render();
            if (typeof onChange === 'function') onChange({ soft: true });
          },
        });
        alphaCard.append(toElement(useAlphaCb));

        if (set.alphaMode) {
          const [aOp, aSrc, aDst] = parseBlendTriplet(set.alphaMode, [
            'ADD',
            'ONE',
            'INV_SRC_ALPHA',
          ]);
          const alphaGrid = document.createElement('div');
          alphaGrid.className = 'trp-blend-grid-3';

          const updateAlphaTriplet = (nextOp, nextSrc, nextDst) => {
            const prevUsesBf =
              /BLEND_FACTOR/i.test(set.blendMode || '') ||
              /BLEND_FACTOR/i.test(set.alphaMode || '');
            set.alphaMode = `${nextOp} ${nextSrc} ${nextDst}`;
            const nextUsesBf =
              /BLEND_FACTOR/i.test(set.blendMode || '') ||
              /BLEND_FACTOR/i.test(set.alphaMode);
            if (prevUsesBf !== nextUsesBf) {
              render();
              if (typeof onChange === 'function') onChange({ soft: true });
            } else {
              refreshPreviewOnly();
            }
          };

          const aOpSel = context.ui.createSelect({
            label: '연산 (Op)',
            options: withCurrentOption(BLEND_OP_OPTIONS, aOp),
            value: aOp,
            onChange: v =>
              updateAlphaTriplet(
                v,
                parseBlendTriplet(set.alphaMode, ['ADD', 'ONE', 'INV_SRC_ALPHA'])[1],
                parseBlendTriplet(set.alphaMode, ['ADD', 'ONE', 'INV_SRC_ALPHA'])[2]
              ),
          });
          const aSrcSel = context.ui.createSelect({
            label: '소스 (Src)',
            options: withCurrentOption(BLEND_FACTOR_OPTIONS, aSrc),
            value: aSrc,
            onChange: v =>
              updateAlphaTriplet(
                parseBlendTriplet(set.alphaMode, ['ADD', 'ONE', 'INV_SRC_ALPHA'])[0],
                v,
                parseBlendTriplet(set.alphaMode, ['ADD', 'ONE', 'INV_SRC_ALPHA'])[2]
              ),
          });
          const aDstSel = context.ui.createSelect({
            label: '대상 (Dest)',
            options: withCurrentOption(BLEND_FACTOR_OPTIONS, aDst),
            value: aDst,
            onChange: v =>
              updateAlphaTriplet(
                parseBlendTriplet(set.alphaMode, ['ADD', 'ONE', 'INV_SRC_ALPHA'])[0],
                parseBlendTriplet(set.alphaMode, ['ADD', 'ONE', 'INV_SRC_ALPHA'])[1],
                v
              ),
          });

          alphaGrid.append(toElement(aOpSel), toElement(aSrcSel), toElement(aDstSel));
          alphaCard.append(alphaGrid);
        }
        optBox.append(alphaCard);

        // 3) blend_factor 컨트롤 (BLEND_FACTOR 키워드가 포함된 경우에만 표시)
        const usesBlendFactor =
          /BLEND_FACTOR/i.test(set.blendMode || '') ||
          /BLEND_FACTOR/i.test(set.alphaMode || '');
        if (usesBlendFactor) {
          renderBlendFactorControls();
        } else {
          const noBfHint = document.createElement('div');
          noBfHint.className = 'trp-notice info';
          noBfHint.innerHTML =
            '<span>ℹ️</span><span>현재 블렌드 조합에 <code>BLEND_FACTOR</code>가 포함되어 있지 않아 <code>blend_factor</code> 구문이 생략됩니다.</span>';
          optBox.append(noBfHint);
        }

        // 4) 렌더 스테이트 옵션
        const advCheckGrid = document.createElement('div');
        advCheckGrid.className = 'trp-inline-grid-2';

        const cullCb = context.ui.createCheckbox({
          label: '양면 렌더링 (cull = none)',
          checked: Boolean(set.cullNone),
          onChange: checked => {
            set.cullNone = checked;
            refreshPreviewOnly();
          },
        });
        const depthCb = context.ui.createCheckbox({
          label: '깊이 쓰기 끄기 (depth_write_mask = zero)',
          checked: Boolean(set.depthWriteZero),
          onChange: checked => {
            set.depthWriteZero = checked;
            render();
            if (typeof onChange === 'function') onChange({ soft: true });
          },
        });
        const atcCb = context.ui.createCheckbox({
          label: '디더링 끄기 (alpha_to_coverage = false)',
          checked: Boolean(set.alphaToCoverageFalse),
          onChange: checked => {
            set.alphaToCoverageFalse = checked;
            refreshPreviewOnly();
          },
        });
        const stencilCb = context.ui.createCheckbox({
          label: '스텐실 끄기 (stencil_enable = false)',
          checked: Boolean(set.stencilDisable),
          onChange: checked => {
            set.stencilDisable = checked;
            refreshPreviewOnly();
          },
        });
        const shadowDepthCb = context.ui.createCheckbox({
          label: '그림자 뎁스 패스 제외 (if ps != 770079 · ZZMI TTL)',
          checked: Boolean(set.skipShadowDepth),
          onChange: checked => {
            set.skipShadowDepth = checked;
            refreshPreviewOnly();
          },
        });
        advCheckGrid.append(
          toElement(cullCb),
          toElement(depthCb),
          toElement(atcCb),
          toElement(stencilCb)
        );
        optBox.append(advCheckGrid, toElement(shadowDepthCb));

        if (set.depthWriteZero) {
          const curDepthFunc = set.depthFunc || '';
          const dfOptions = withCurrentOption(DEPTH_FUNC_OPTIONS, curDepthFunc);
          const dfSelect = context.ui.createSelect({
            label: '깊이 비교 함수 (depth_func)',
            options: dfOptions,
            value: curDepthFunc,
            onChange: val => {
              set.depthFunc = val;
              refreshPreviewOnly();
            },
          });
          optBox.append(toElement(dfSelect));
        }

        // 5) 커스텀 픽셀 셰이더 (.hlsl) 선택 (모드 폴더 자동 스캔)
        const hlslFiles = state.hlslFiles || [];
        const hlslOptions = [
          { value: '', label: '(사용 안 함 — 게임 기본 픽셀 셰이더 유지)' },
          ...hlslFiles.map(f => ({
            value: f.relativePath,
            label: f.relativePath,
          })),
        ];
        if (set.psFile && !hlslOptions.some(o => o.value === set.psFile)) {
          hlslOptions.push({ value: set.psFile, label: set.psFile });
        }

        const hlslSelect = context.ui.createSelect({
          label: '커스텀 픽셀 셰이더 (ps = *.hlsl)',
          options: hlslOptions,
          value: set.psFile || '',
          onChange: val => {
            set.psFile = val;
            render();
            if (typeof onChange === 'function') onChange({ soft: true });
          },
        });
        optBox.append(toElement(hlslSelect));
      }

      const commentCb = context.ui.createCheckbox({
        label: '원본 ; drawindexed 주석 보존',
        checked: Boolean(set.keepDrawComment),
        onChange: checked => {
          set.keepDrawComment = checked;
          refreshPreviewOnly();
        },
      });
      optBox.append(toElement(commentCb));
    } else if (set.mode === 'ttl_alpha') {
      optBox.append(
        createOpacitySliderRow({
          label: '투명도 ($\\TTL\\alpha)',
          value: set.ttlAlpha,
          onChange: v => {
            set.ttlAlpha = v;
            refreshPreviewOnly();
          },
        })
      );

      const commentCb = context.ui.createCheckbox({
        label: '원본 ; drawindexed 주석 보존',
        checked: Boolean(set.keepTtlDrawComment),
        onChange: checked => {
          set.keepTtlDrawComment = checked;
          refreshPreviewOnly();
        },
      });
      optBox.append(toElement(commentCb));
    } else if (set.mode === 'ttl_texture') {
      // 텍스처 소스 전환 (기존 리소스 선택 vs 모드 폴더 텍스처 파일 선택) — 직접 입력 제외
      const segBar = document.createElement('div');
      segBar.className = 'trp-seg-bar';

      const btnExisting = document.createElement('button');
      btnExisting.type = 'button';
      btnExisting.className = 'trp-seg-btn' + (set.textureSourceType !== 'file' ? ' active' : '');
      btnExisting.textContent = '기존 [Resource...] 선택';
      btnExisting.addEventListener('click', () => {
        set.textureSourceType = 'existing';
        if (!set.textureResource && doc?.textureResources?.length > 0) {
          set.textureResource = doc.textureResources[0].name;
        }
        render();
        if (typeof onChange === 'function') onChange({ soft: true });
      });

      const btnFile = document.createElement('button');
      btnFile.type = 'button';
      btnFile.className = 'trp-seg-btn' + (set.textureSourceType === 'file' ? ' active' : '');
      btnFile.textContent = '텍스처 파일 선택 (리소스 자동 생성)';
      btnFile.addEventListener('click', () => {
        set.textureSourceType = 'file';
        if (!set.textureFilePath && state.textureFiles?.length > 0) {
          set.textureFilePath = state.textureFiles[0].relativePath;
        }
        render();
        if (typeof onChange === 'function') onChange({ soft: true });
      });

      segBar.append(btnExisting, btnFile);
      optBox.append(segBar);

      if (set.textureSourceType !== 'file') {
        const resources = doc?.textureResources || [];
        if (resources.length === 0) {
          const hint = document.createElement('div');
          hint.className = 'trp-hint-box';
          hint.textContent =
            '현재 INI에서 감지된 텍스처 [Resource...] 섹션이 없습니다. "텍스처 파일 선택"을 이용해 새 리소스를 자동 생성해 보세요.';
          optBox.append(hint);
        } else {
          const resOptions = [
            { value: '', label: '(리소스를 선택하세요)' },
            ...resources.map(r => ({
              value: r.name,
              label: `${r.name} (${r.filename})`,
            })),
          ];
          const resSelect = context.ui.createSelect({
            label: 'TransparencyTex 리소스',
            options: resOptions,
            value: set.textureResource || '',
            onChange: val => {
              set.textureResource = val;
              refreshPreviewOnly();
            },
          });
          optBox.append(toElement(resSelect));
        }
      } else {
        const texFiles = state.textureFiles || [];
        const fileRow = document.createElement('div');
        fileRow.style.display = 'flex';
        fileRow.style.alignItems = 'flex-end';
        fileRow.style.gap = '8px';

        const texOptions =
          texFiles.length > 0
            ? [
                { value: '', label: '(모드 폴더 내 텍스처 파일 선택)' },
                ...texFiles.map(f => ({
                  value: f.relativePath,
                  label: f.relativePath,
                })),
              ]
            : [{ value: '', label: '(모드 폴더에서 감지된 텍스처 파일 없음)' }];

        // pickFile로 선택한 파일이 목록에 없으면 임시 항목 추가
        if (
          set.textureFilePath &&
          !texOptions.some(o => o.value === set.textureFilePath)
        ) {
          texOptions.push({
            value: set.textureFilePath,
            label: set.textureFilePath,
          });
        }

        const fileSelect = context.ui.createSelect({
          label: '마스크 텍스처 파일 (.dds / .png 등)',
          options: texOptions,
          value: set.textureFilePath || '',
          onChange: val => {
            set.textureFilePath = val;
            render();
            if (typeof onChange === 'function') onChange({ soft: true });
          },
        });
        const fileSelectEl = toElement(fileSelect);
        if (fileSelectEl?.style) {
          fileSelectEl.style.flex = '1 1 auto';
          fileSelectEl.style.minWidth = '0';
        }
        fileRow.append(fileSelectEl);

        if (typeof context.workspace?.pickFile === 'function') {
          const btnBrowse = context.ui.createButton({
            text: '찾아보기',
            variant: 'secondary',
            onClick: async () => {
              try {
                const picked = await context.workspace.pickFile({
                  title: '반투명 마스크 텍스처 파일 선택',
                  extensions: ['dds', 'png', 'tga', 'jpg', 'jpeg'],
                });
                if (picked) {
                  set.textureFilePath = computeRelativePath(state.currentIniPath, picked);
                  if (typeof onRefreshTextures === 'function') {
                    await onRefreshTextures();
                  }
                  render();
                  if (typeof onChange === 'function') onChange({ soft: true });
                }
              } catch (err) {
                context.logger?.warn('pickFile 실패:', err);
              }
            },
          });
          fileRow.append(toElement(btnBrowse));
        }

        optBox.append(fileRow);

        if (set.textureFilePath) {
          const normRel = set.textureFilePath.replace(/\\/g, '/').toLowerCase();
          const matchedExisting = (doc?.textureResources || []).find(
            r => (r.filename || '').replace(/\\/g, '/').toLowerCase() === normRel
          );
          const hint = document.createElement('div');
          hint.className = 'trp-notice info';
          if (matchedExisting) {
            hint.innerHTML = `<span>ℹ️</span><span>이미 INI에 등록된 <code>[${escapeHtml(matchedExisting.name)}]</code> 리소스를 자동으로 재사용합니다.</span>`;
          } else {
            const genName = buildResourceNameFromFile(
              set.textureFilePath,
              doc?.allSectionNamesLower || new Set()
            );
            hint.innerHTML = `<span>✨</span><span>적용 시 <code>[${escapeHtml(genName)}]</code> 섹션(<code>filename = ${escapeHtml(set.textureFilePath)}</code>)이 INI에 자동 생성됩니다.</span>`;
          }
          optBox.append(hint);
        }
      }

      const chGrid = document.createElement('div');
      chGrid.className = 'trp-inline-grid-2';

      const channelSelect = context.ui.createSelect({
        label: '마스크 채널 ($\\TTL\\mask_channel)',
        options: MASK_CHANNEL_OPTIONS,
        value: String(set.maskChannel ?? 3),
        onChange: val => {
          set.maskChannel = parseInt(val, 10);
          refreshPreviewOnly();
        },
      });

      const invertWrap = document.createElement('div');
      invertWrap.style.display = 'flex';
      invertWrap.style.alignItems = 'flex-end';
      invertWrap.style.paddingBottom = '4px';
      const invertCb = context.ui.createCheckbox({
        label: '마스크 반전 ($\\TTL\\mask_invert = 1)',
        checked: Number(set.maskInvert) === 1,
        onChange: checked => {
          set.maskInvert = checked ? 1 : 0;
          refreshPreviewOnly();
        },
      });
      invertWrap.append(toElement(invertCb));

      chGrid.append(toElement(channelSelect), invertWrap);
      optBox.append(chGrid);

      optBox.append(
        createOpacitySliderRow({
          label: '투명도 ($\\TTL\\alpha)',
          value: set.ttlAlpha,
          onChange: v => {
            set.ttlAlpha = v;
            refreshPreviewOnly();
          },
        })
      );

      const commentCb = context.ui.createCheckbox({
        label: '원본 ; drawindexed 주석 보존',
        checked: Boolean(set.keepTtlDrawComment),
        onChange: checked => {
          set.keepTtlDrawComment = checked;
          refreshPreviewOnly();
        },
      });
      optBox.append(toElement(commentCb));
    } else if (set.mode === 'zzmi_hybrid') {
      const curTtlAlpha = Number(set.ttlAlpha ?? 0.95);
      const curNativeBf = computeHybridNativeBlendFactor(curTtlAlpha);

      const ttlRow = createOpacitySliderRow({
        label: '캐선창 TTL (α)',
        value: curTtlAlpha,
        onChange: v => {
          set.ttlAlpha = v;
          const bf = computeHybridNativeBlendFactor(v);
          set.blendR = bf;
          set.blendG = bf;
          set.blendB = bf;
          const nativeRange = nativeRow.querySelector('input[type="range"]');
          const nativeNum = nativeRow.querySelector('input[type="number"]');
          if (nativeRange) nativeRange.value = String(bf);
          if (nativeNum) nativeNum.value = formatNumber(bf, 0.85);
          refreshPreviewOnly();
        },
      });

      const nativeRow = createOpacitySliderRow({
        label: '월드 네이티브',
        value: curNativeBf,
        onChange: bf => {
          const ttl = computeHybridTtlAlphaFromNative(bf);
          set.ttlAlpha = ttl;
          set.blendR = bf;
          set.blendG = bf;
          set.blendB = bf;
          const ttlRange = ttlRow.querySelector('input[type="range"]');
          const ttlNum = ttlRow.querySelector('input[type="number"]');
          if (ttlRange) ttlRange.value = String(ttl);
          if (ttlNum) ttlNum.value = formatNumber(ttl, 0.95);
          refreshPreviewOnly();
        },
      });

      optBox.append(ttlRow, nativeRow);

      const opaqueCb = context.ui.createCheckbox({
        label: '같은 섹션의 미선택 불투명 파츠도 캐선창 TTL(alpha=1)에 자동 포함 (1px 틈 방지)',
        checked: Boolean(set.includeOpaqueInTtl),
        onChange: checked => {
          set.includeOpaqueInTtl = checked;
          refreshPreviewOnly();
        },
      });
      optBox.append(toElement(opaqueCb));

      const commentCb = context.ui.createCheckbox({
        label: '원본 ; drawindexed 주석 보존',
        checked: Boolean(set.keepTtlDrawComment),
        onChange: checked => {
          set.keepTtlDrawComment = checked;
          refreshPreviewOnly();
        },
      });
      optBox.append(toElement(commentCb));

      const hybridHint = document.createElement('div');
      hybridHint.className = 'trp-notice info';
      hybridHint.innerHTML =
        '<span>ℹ️</span><span><code>[Constants]</code> / <code>[Present]</code>의 <code>$in_world</code> 프레임 플래그가 자동 관리되며, <code>blend_factor = 1 - (1 - α) × 3</code> 고정 숫자 환산과 근접 카메라 대응(<code>if @ps-t3</code> + Reverse-Z 깊이·스텐실 <code>ref = 128</code> 복원)이 자동 포함됩니다.</span>';
      optBox.append(hybridHint);
    }

    inner.append(optBox);

    // =================================================================
    // 4. 적용할 drawindexed 선택 (섹션별 탐지)
    // =================================================================
    const drawBox = document.createElement('div');
    drawBox.className = 'trp-section-box';

    const selectedCount = (set.selectedDrawIds || []).length;
    const drawHeader = document.createElement('div');
    drawHeader.className = 'trp-section-title-row';
    drawHeader.innerHTML = `
      <span class="trp-section-title">4. 적용할 drawindexed 선택 (${selectedCount}개 선택됨)</span>
    `;
    drawBox.append(drawHeader);

    const targetSections = doc?.targetSections || [];
    if (targetSections.length === 0) {
      const emptyDraw = document.createElement('div');
      emptyDraw.className = 'trp-hint-box';
      emptyDraw.textContent = '현재 INI에서 drawindexed 구문이 포함된 섹션을 찾지 못했습니다.';
      drawBox.append(emptyDraw);
    } else {
      // 필터 바 (섹션 드롭다운 + 검색)
      const filterBar = document.createElement('div');
      filterBar.className = 'trp-filter-bar';

      if (sectionFilter !== '__all__' && !targetSections.some(s => s.name === sectionFilter)) {
        sectionFilter = '__all__';
      }

      const secFilterOpts = [
        { value: '__all__', label: `전체 섹션 (${targetSections.length}개)` },
        ...targetSections.map(sec => ({
          value: sec.name,
          label: `[${getShortSectionName(sec.name)}] (${sec.items.length}개)`,
        })),
      ];

      const secSelect = context.ui.createSelect({
        options: secFilterOpts,
        value: sectionFilter,
        onChange: val => {
          sectionFilter = val;
          renderDrawList();
        },
      });
      const secSelectEl = toElement(secSelect);
      if (secSelectEl?.style) {
        secSelectEl.style.flex = '0 1 240px';
        secSelectEl.style.minWidth = '150px';
      }

      const searchInput = document.createElement('input');
      searchInput.type = 'text';
      searchInput.className = 'trp-search-input';
      searchInput.placeholder = '주석 / 파츠명 / drawindexed 검색...';
      searchInput.value = searchQuery;
      searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value;
        renderDrawList();
      });

      filterBar.append(secSelectEl, searchInput);
      drawBox.append(filterBar);

      const drawListContainer = document.createElement('div');
      drawListContainer.className = 'trp-draw-container';
      drawBox.append(drawListContainer);

      const renderDrawList = () => {
        drawListContainer.innerHTML = '';
        const ownerMap = getOwnerMap(set.id);
        const selectedSet = new Set(set.selectedDrawIds || []);
        const q = searchQuery.trim().toLowerCase();

        const visibleSections = targetSections.filter(
          sec => sectionFilter === '__all__' || sec.name === sectionFilter
        );

        let renderedAny = false;

        for (const sec of visibleSections) {
          const filteredItems = sec.items.filter(it => {
            if (!q) return true;
            return (
              it.comment.toLowerCase().includes(q) ||
              it.drawValue.toLowerCase().includes(q) ||
              it.conditionText.toLowerCase().includes(q) ||
              sec.name.toLowerCase().includes(q)
            );
          });

          if (filteredItems.length === 0) continue;
          renderedAny = true;

          const group = document.createElement('div');
          group.className = 'trp-sec-group';

          const gHeader = document.createElement('div');
          gHeader.className = 'trp-sec-group-header';

          const gTitle = document.createElement('span');
          gTitle.textContent = `[${sec.name}]`;
          gTitle.title = sec.name;

          const gActions = document.createElement('div');
          gActions.className = 'trp-sec-group-actions';

          const btnSelAll = document.createElement('button');
          btnSelAll.type = 'button';
          btnSelAll.className = 'trp-mini-btn';
          btnSelAll.textContent = '전체 선택';
          btnSelAll.addEventListener('click', () => {
            const cur = new Set(set.selectedDrawIds || []);
            for (const it of filteredItems) {
              if (!ownerMap.has(it.id)) cur.add(it.id);
            }
            set.selectedDrawIds = Array.from(cur);
            render();
            if (typeof onChange === 'function') onChange({ soft: true });
          });

          const btnClearAll = document.createElement('button');
          btnClearAll.type = 'button';
          btnClearAll.className = 'trp-mini-btn';
          btnClearAll.textContent = '해제';
          btnClearAll.addEventListener('click', () => {
            const removeIds = new Set(filteredItems.map(it => it.id));
            set.selectedDrawIds = (set.selectedDrawIds || []).filter(id => !removeIds.has(id));
            render();
            if (typeof onChange === 'function') onChange({ soft: true });
          });

          gActions.append(btnSelAll, btnClearAll);
          gHeader.append(gTitle, gActions);
          group.append(gHeader);

          for (const it of filteredItems) {
            const otherOwner = ownerMap.get(it.id);
            const isChecked = selectedSet.has(it.id);

            const row = document.createElement('label');
            row.className =
              'trp-draw-item' +
              (isChecked ? ' selected' : '') +
              (otherOwner ? ' disabled-other' : '');

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = isChecked;
            cb.disabled = Boolean(otherOwner);
            cb.addEventListener('change', () => {
              const cur = new Set(set.selectedDrawIds || []);
              if (cb.checked) cur.add(it.id);
              else cur.delete(it.id);
              set.selectedDrawIds = Array.from(cur);
              drawHeader.innerHTML = `<span class="trp-section-title">4. 적용할 drawindexed 선택 (${set.selectedDrawIds.length}개 선택됨)</span>`;
              row.classList.toggle('selected', cb.checked);
              refreshPreviewOnly();
            });

            const info = document.createElement('div');
            info.className = 'trp-draw-info';

            const labelRow = document.createElement('div');
            labelRow.className = 'trp-draw-label-row';

            const commentSpan = document.createElement('span');
            commentSpan.className = 'trp-draw-comment';
            commentSpan.textContent = it.comment;
            labelRow.append(commentSpan);

            if (it.conditionText) {
              const condSpan = document.createElement('span');
              condSpan.className = 'trp-cond-badge';
              condSpan.textContent = it.conditionText;
              condSpan.title = it.conditionText;
              labelRow.append(condSpan);
            }

            if (it.existingTransparency) {
              const extSpan = document.createElement('span');
              extSpan.className = 'trp-tag success';
              extSpan.textContent =
                it.existingTransparency.mode === 'custom_shader'
                  ? '기존 CS'
                  : it.existingTransparency.mode === 'ttl_alpha'
                  ? '기존 TTL'
                  : it.existingTransparency.mode === 'zzmi_hybrid'
                  ? it.existingTransparency.isOpaqueHybrid
                    ? '기존 하이브리드(불투명)'
                    : '기존 하이브리드'
                  : '기존 TTL텍스처';
              labelRow.append(extSpan);
            }

            if (otherOwner) {
              const ownSpan = document.createElement('span');
              ownSpan.className = 'trp-tag warn';
              ownSpan.textContent = `사용 중: ${otherOwner}`;
              labelRow.append(ownSpan);
            }

            const codeSpan = document.createElement('div');
            codeSpan.className = 'trp-draw-code';
            codeSpan.textContent = `drawindexed = ${it.drawValue}`;

            info.append(labelRow, codeSpan);
            row.append(cb, info);
            group.append(row);
          }

          drawListContainer.append(group);
        }

        if (!renderedAny) {
          const noMatch = document.createElement('div');
          noMatch.className = 'trp-hint-box';
          noMatch.textContent = '검색 조건과 일치하는 drawindexed 구문이 없습니다.';
          drawListContainer.append(noMatch);
        }
      };

      renderDrawList();
    }

    inner.append(drawBox);

    // =================================================================
    // 5. 유효성 안내 & 실시간 코드 프리뷰
    // =================================================================
    validationWrap = document.createElement('div');
    renderValidationBox(validationWrap, set, doc);
    inner.append(validationWrap);

    const previewBox = document.createElement('div');
    previewBox.className = 'trp-section-box';
    const previewHeader = document.createElement('div');
    previewHeader.className = 'trp-section-title-row';
    previewHeader.innerHTML = `<span class="trp-section-title">5. 생성 코드 미리보기</span>`;

    previewPre = document.createElement('pre');
    previewPre.className = 'trp-code-preview';
    previewPre.textContent = generateSetPreview(set, doc);

    previewBox.append(previewHeader, previewPre);
    inner.append(previewBox);
  }

  function renderValidationBox(container, set, doc) {
    container.innerHTML = '';
    const errors = validateSet(set, doc);
    if (errors.length === 0) return;

    const box = document.createElement('div');
    box.className = 'trp-notice warn';
    box.innerHTML = `<span>⚠️</span><span>${errors.map(e => escapeHtml(e)).join('<br/>')}</span>`;
    container.append(box);
  }

  return {
    element: root,
    render,
  };
}
