# transparency-for-migoto-studio

Migoto Studio용 **반투명 주입기 (Transparency Injector)** 플러그인입니다.

3DMigoto / XXMI(ZZMI 등) 모드 INI 파일에서 특정 `drawindexed` 구문에 반투명 효과를 세트 단위로 손쉽게 주입·수정·원복할 수 있습니다.

## 주요 기능

- **다중 반투명 세트 관리**: 여러 개의 반투명 세트를 추가·수정·삭제할 수 있습니다.
- **기존 반투명 구문 자동 감지**: 이미 `CustomShader` 또는 `TTL` 반투명이 적용된 INI를 열면 기존 주입 블록을 자동으로 인식해 세트로 불러옵니다. 세트를 삭제하거나 항목을 해제하면 원래 `drawindexed` 구문으로 깔끔하게 원복됩니다.
- **섹션별 `drawindexed` 탐지**: 각 섹션의 주석, `drawindexed` 값, 조건문(`if / elif / else / endif`) 컨텍스트를 자동으로 탐지해 검색·필터링하며 선택할 수 있습니다.
- **4가지 반투명 방식 지원**:
  1. **CustomShader [범용] (기본 반투명 / 고급 반투명)**: 모든 3DMigoto/XXMI 게임 호환. 선택한 `drawindexed`마다 개별 `[CustomShader...01]` 섹션을 생성합니다.
     - **기본 반투명**: `blend = ADD BLEND_FACTOR INV_BLEND_FACTOR` + 불투명도(`blend_factor`)만 간단하게 설정.
     - **고급 반투명**: `blend`/`alpha[0]`의 D3D11 키워드(`Op` / `Src` / `Dest`) 직접 조합, `cull = none`, `depth_write_mask = zero`, `depth_func`, `alpha_to_coverage = false`, `stencil_enable = false`, `if ps != 770079`(ZZMI 그림자 뎁스 제외) 및 모드 폴더 내 커스텀 픽셀 셰이더(`ps = *.hlsl`) 선택 지원.
  2. **TTL 단일 투명도 [ZZMI 전용]**: `$\TTL\alpha`, `$\TTL\_1`, `$\TTL\_2`, `run = CommandList\TTL\Draw` 구문을 생성합니다.
  3. **TTL 텍스처 마스크 [ZZMI 전용]**: INI의 기존 `[Resource...]` 선택 또는 모드 폴더의 텍스처 파일(`.dds`, `.png` 등) 선택(자동으로 `[Resource...]` 섹션 생성)과 `mask_channel`, `mask_invert`, `$\TTL\alpha`를 설정합니다.
  4. **ZZMI 하이브리드 [ZZMI + TTLib 전용]**: `[Constants]`(`global $in_world = 0`)·`[Present]`(`post $in_world = 0`) 프레임 플래그를 자동 관리하며, 최상단 그림자 패스(`if !@o0 && @oD && ps != 770079`)에서 `$in_world = 1` 기록 + 일반 `drawindexed`, 월드(`elif DRAW_TYPE == 4 || $in_world == 1`)에서 `if @ps-t3` 내부 네이티브 `CustomShader` 블렌딩(Reverse-Z `depth_func = greater_equal`, `depth_write_mask = all`, `stencil_ref = 128` 복원 포함), 캐선창(`else`)에서 TTL로 자동 분기합니다. 월드 `blend_factor`는 `1 - (1 - α) × 3` 고정 숫자로 자동 환산되며, 같은 섹션의 미선택 불투명 파츠도 캐선창 TTL(`alpha = 1`)에 자동 포함(1px 틈 방지)합니다.
- **메모리 편집 & 인라인 코드 비교 적용**: 모든 편집은 메모리에서만 진행되며, **적용** 버튼 클릭 시 Migoto Studio의 인라인 Diff 비교(`proposeChanges`)로 변경 내용을 직접 검토하고 수락/취소할 수 있습니다.
