import { useMemo, useRef } from 'react';
import { View, Text } from '@tarojs/components';
import Taro from '@tarojs/taro';
import type { StatItem } from '@/store/selectors';
import { formatMoney, formatPercent } from '@/utils/money';

/**
 * 环形图。
 *
 * 2026-12-04 从 Canvas 2D 改为 CSS conic-gradient。
 *
 * 换实现的原因很具体：Canvas 的绘制命令要走独立渲染通道，且 `useEffect`
 * 在渲染提交之后才执行 —— 切换「支出/收入」时下方排行列表已经刷新，
 * 圆环却要等下一帧才画出来，肉眼就是「慢半拍」。
 * 先后试过两个优化都无效：①空态不再卸载 Canvas（避免重新走 selectorQuery
 * +50ms）；②画布分辨率从设备 dpr 降到 2x（绘制量减半）。两者都排除之后，
 * 说明瓶颈在 Canvas 自身的提交链路，只能换掉它。
 *
 * 现在圆环是一个普通 View：背景用 conic-gradient 按比例拼色，中心用
 * radial-gradient 的 mask 挖空。它与排行列表同属一层，切换时同一帧更新。
 *
 * 代价：
 * - 放弃「选中扇区加粗」，改用「其余扇区淡化 42%」表达选中（视觉意图不变）
 * - 放弃扇区之间 2px 的空隙，环变成连续的
 * - conic-gradient 需要较新的 WebView；不支持时 background-color 会露出
 *   灰色底环，不会整块消失
 *
 * 点击命中仍然自己算角度 —— conic-gradient 同样拿不到「第几段被点了」。
 */

const SIZE = 232;
const STROKE = 26;
const RADIUS = 78;

/** 挖空中心：内径 65 / 容器半径 116 ≈ 56%，外径 91 / 116 ≈ 78.4% */
const MASK =
  'radial-gradient(circle closest-side, transparent 55.9%, #000 56.1%, #000 78.3%, transparent 78.6%)';

interface DonutChartProps {
  items: StatItem[];
  activeKey: string | null;
  onSelect: (key: string) => void;
  total: number;
  centerLabel: string;
  currency: string;
  size?: number;
}

/** #rrggbb → rgba(...)，用于选中时淡化其余扇区 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '');
  const full =
    value.length === 3
      ? value
          .split('')
          .map((c) => `${c}${c}`)
          .join('')
      : value;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return hex;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function DonutChart({
  items,
  activeKey,
  onSelect,
  total,
  centerLabel,
  currency,
  size = SIZE,
}: DonutChartProps) {
  const ringId = useRef(`donut-${Math.random().toString(36).slice(2, 8)}`).current;

  /** 每段的起点与跨度，背景拼接和命中判定共用同一份，避免两处算法漂移 */
  const segments = useMemo(() => {
    let startRatio = 0;
    return items.map((item) => {
      const ratio = total > 0 ? item.amount / total : 0;
      const segment = { ...item, ratio, startRatio };
      startRatio += ratio;
      return segment;
    });
  }, [items, total]);

  /**
   * 按比例拼出的 conic-gradient。从 12 点方向顺时针（`from 0deg`），
   * 与原 Canvas 版的绘制起点一致，命中判定算角度时不用另做补偿。
   */
  const ringBackground = useMemo(() => {
    if (!segments.length || total <= 0) return undefined;
    let acc = 0;
    const stops: string[] = [];
    for (const segment of segments) {
      if (segment.ratio <= 0) continue;
      const from = acc * 100;
      acc += segment.ratio;
      const to = acc * 100;
      const faded = activeKey !== null && activeKey !== segment.key;
      const color = faded ? withAlpha(segment.color, 0.42) : segment.color;
      stops.push(`${color} ${from.toFixed(2)}% ${to.toFixed(2)}%`);
    }
    return stops.length ? `conic-gradient(from 0deg, ${stops.join(', ')})` : undefined;
  }, [segments, total, activeKey]);

  /**
   * 中心显示什么，取决于「有没有选中某一段」。
   *
   * 金额永远在第一行，切换选中时不动，只有下面那行小字在变：
   * 默认是「总支出/总收入」，选中时是「分类名 · 占比」。
   * 未选中时 activeKey 为 null，自然回落到总额，不需要额外的默认分支。
   */
  const activeSegment = segments.find((segment) => segment.key === activeKey) ?? null;
  const centerAmount = activeSegment ? activeSegment.amount : total;
  const centerSub = activeSegment
    ? `${activeSegment.name} · ${formatPercent(activeSegment.percent, 1)}`
    : centerLabel;

  const isEmpty = !items.length || total <= 0;

  /** 点在环上哪一段：靠角度判断，半径不匹配时返回 null */
  const hitTest = (x: number, y: number): string | null => {
    const center = size / 2;
    const dx = x - center;
    const dy = y - center;
    const distance = Math.sqrt(dx * dx + dy * dy);
    // 允许 ±14px 的手抖余量，环外面一点点也算命中
    if (distance < RADIUS - STROKE / 2 - 14 || distance > RADIUS + STROKE / 2 + 14) return null;

    // atan2 的 0 在 3 点方向，+90° 挪到 12 点，再归一化到 [0, 2π)
    let angle = Math.atan2(dy, dx) + Math.PI / 2;
    if (angle < 0) angle += Math.PI * 2;

    let cursor = 0;
    for (const segment of segments) {
      const next = cursor + segment.ratio * Math.PI * 2;
      if (angle >= cursor && angle < next) return segment.key;
      cursor = next;
    }
    return segments[segments.length - 1]?.key ?? null;
  };

  /**
   * 触摸点换算成「相对环左上角」的坐标。
   *
   * 小程序 View 的 touch 给的是 clientX/clientY（相对页面），统一查一次
   * boundingClientRect 再减掉；自动化注入的事件同样走这条路径。
   */
  const resolvePoint = (
    touch: Record<string, unknown>,
  ): { x: number; y: number } | Promise<{ x: number; y: number } | null> | null => {
    const viewportX = typeof touch.clientX === 'number' ? touch.clientX : touch.pageX;
    const viewportY = typeof touch.clientY === 'number' ? touch.clientY : touch.pageY;
    if (typeof viewportX !== 'number' || typeof viewportY !== 'number') return null;

    return new Promise((resolve) => {
      Taro.createSelectorQuery()
        .select(`#${ringId}`)
        .boundingClientRect()
        .exec((res) => {
          const rect = (res?.[0] ?? null) as { left: number; top: number } | null;
          if (!rect) {
            resolve(null);
            return;
          }
          resolve({ x: viewportX - rect.left, y: viewportY - rect.top });
        });
    });
  };

  const handleTouch = (event: unknown) => {
    const e = event as {
      touches?: Array<Record<string, unknown>>;
      changedTouches?: Array<Record<string, unknown>>;
    };
    const touch = e.touches?.[0] ?? e.changedTouches?.[0];
    if (!touch) return;

    const apply = (point: { x: number; y: number } | null) => {
      if (!point) return;
      const key = hitTest(point.x, point.y);
      if (key) onSelect(key);
    };

    const resolved = resolvePoint(touch);
    if (resolved && typeof (resolved as Promise<unknown>).then === 'function') {
      void (resolved as Promise<{ x: number; y: number } | null>).then(apply);
    } else {
      apply(resolved as { x: number; y: number } | null);
    }
  };

  return (
    <View className='donut-canvas-wrap' style={{ width: `${size}px`, height: `${size}px` }}>
      <View
        id={ringId}
        className='donut-ring'
        style={{
          width: `${size}px`,
          height: `${size}px`,
          backgroundImage: ringBackground,
          WebkitMaskImage: MASK,
          maskImage: MASK,
        }}
        onTouchStart={handleTouch}
      />
      {isEmpty ? (
        <View className='donut-empty-mask' style={{ width: `${size}px`, height: `${size}px` }}>
          该时间段暂无数据
        </View>
      ) : (
        <View className='donut-center'>
          <View className='donut-center__value num'>
            {currency}
            {formatMoney(centerAmount, { digits: 2 })}
          </View>
          {/* 用 Text 而不是 View：分类名可能较长，需要 text-overflow 生效 */}
          <Text className='donut-center__label'>{centerSub}</Text>
        </View>
      )}
    </View>
  );
}
