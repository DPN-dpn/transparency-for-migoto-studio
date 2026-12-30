/**
 * ui/set_list.js
 * 좌측 반투명 세트 목록 패널 (세트 추가 / 선택 / 삭제)
 */
import { toElement, escapeHtml, formatNumber } from '../core/utils.js';
import { validateSet, computeHybridNativeBlendFactor } from '../core/generator.js';

function getModeSummary(set) {
  if (set.mode === 'custom_shader') {
    if (!set.isAdvanced) {
      const val = set.blendUniform
        ? `alpha ${formatNumber(set.blendR)}`
        : `RGB(${formatNumber(set.blendR)}, ${formatNumber(set.blendG)}, ${formatNumber(set.blendB)})`;
      return {
        badge: '기본 반투명',
        badgeClass: 'accent',
        isZzmi: false,
        sub: `blend_factor · ${val}`,
      };
    }
    const blend = (set.blendMode || 'ADD BLEND_FACTOR INV_BLEND_FACTOR').toUpperCase();
    const extras = [];
    if (set.psFile) extras.push(set.psFile);
    if (set.cullNone) extras.push('양면');
    return {
      badge: '고급 반투명',
      badgeClass: 'accent',
      isZzmi: false,
      sub: `${blend}${extras.length ? ` · ${extras.join(', ')}` : ''}`,
    };
  }
  if (set.mode === 'ttl_alpha') {
    return {
      badge: 'TTL 단일',
      badgeClass: 'purple',
      isZzmi: true,
      sub: `$\\TTL\\alpha = ${formatNumber(set.ttlAlpha)}`,
    };
  }
  if (set.mode === 'zzmi_hybrid') {
    const ttlA = Number(set.ttlAlpha ?? 0.95);
    const nativeBf = computeHybridNativeBlendFactor(ttlA);
    return {
      badge: 'ZZMI 하이브리드',
      badgeClass: 'success',
      isZzmi: true,
      sub: `TTL ${formatNumber(ttlA, 0.95)} / 네이티브 ${formatNumber(nativeBf, 0.85)}${set.includeOpaqueInTtl ? ' · 틈 방지' : ''}`,
    };
  }
  const texLabel =
    set.textureSourceType === 'file'
      ? set.textureFilePath || '(파일 미선택)'
      : set.textureResource || '(리소스 미선택)';
  return {
    badge: 'TTL 텍스처',
    badgeClass: 'teal',
    isZzmi: true,
    sub: `${texLabel} · ch${set.maskChannel ?? 3}`,
  };
}

export function createSetListPane({ context, state, onSelectSet, onAddSet, onDeleteSet }) {
  const root = document.createElement('div');
  root.className = 'trp-left-pane';

  const header = document.createElement('div');
  header.className = 'trp-pane-header';

  const titleEl = document.createElement('span');
  titleEl.className = 'trp-pane-title';
  titleEl.textContent = '반투명 세트';

  const btnAdd = context.ui.createButton({
    text: '세트 추가',
    icon: 'plus',
    variant: 'small',
    onClick: () => {
      if (typeof onAddSet === 'function') onAddSet();
    },
  });

  header.append(titleEl, toElement(btnAdd));
  root.append(header);

  const scroll = context.ui.createScrollContainer({ direction: 'vertical' });
  const listEl = document.createElement('div');
  listEl.className = 'trp-set-list';
  scroll.append(listEl);
  root.append(toElement(scroll));

  function render() {
    const sets = state.sets || [];
    titleEl.textContent = `반투명 세트 (${sets.length})`;
    listEl.innerHTML = '';

    if (sets.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'trp-empty-state';
      empty.innerHTML = `
        <div style="font-size: 22px;">💎</div>
        <div style="font-weight: 600;">등록된 반투명 세트가 없습니다</div>
        <div style="font-size: 12px;">상단의 <b>[세트 추가]</b> 버튼을 눌러<br/>반투명 주입 세트를 만들어 보세요.</div>
      `;
      listEl.append(empty);
      return;
    }

    for (const s of sets) {
      const item = document.createElement('div');
      item.className = 'trp-set-item' + (s.id === state.selectedSetId ? ' active' : '');

      const info = getModeSummary(s);
      const drawCount = (s.selectedDrawIds || []).length;
      const errors = validateSet(s, state.doc);

      const topRow = document.createElement('div');
      topRow.className = 'trp-set-item-top';

      const nameEl = document.createElement('span');
      nameEl.className = 'trp-set-item-name';
      nameEl.textContent = s.name || '이름 없는 세트';
      nameEl.title = s.name || '';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'trp-del-btn';
      delBtn.title = '세트 삭제';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', e => {
        e.stopPropagation();
        if (typeof onDeleteSet === 'function') onDeleteSet(s.id);
      });

      topRow.append(nameEl, delBtn);

      const subEl = document.createElement('div');
      subEl.className = 'trp-set-item-sub';
      subEl.textContent = info.sub;
      subEl.title = info.sub;

      const metaEl = document.createElement('div');
      metaEl.className = 'trp-set-item-meta';

      const tags = [];
      tags.push(`<span class="trp-tag ${info.badgeClass}">${info.badge}</span>`);
      if (info.isZzmi) {
        tags.push(`<span class="trp-tag warn">ZZMI</span>`);
      }
      if (s.isDetected) {
        tags.push(`<span class="trp-tag success">기존 감지</span>`);
      }
      tags.push(`<span class="trp-tag">${drawCount}개 메쉬</span>`);
      if (errors.length > 0) {
        tags.push(`<span class="trp-tag warn" title="${escapeHtml(errors.join(' / '))}">설정 필요</span>`);
      }
      metaEl.innerHTML = tags.join('');

      item.append(topRow, subEl, metaEl);
      item.addEventListener('click', () => {
        if (typeof onSelectSet === 'function') onSelectSet(s.id);
      });

      listEl.append(item);
    }
  }

  return {
    element: root,
    render,
  };
}
