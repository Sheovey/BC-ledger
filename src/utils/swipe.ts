/**
 * 横向滑动判定，供「流水」「图表」两页切换筛选档位。
 *
 * 只认「横向位移足够大、且明显大于纵向」的手势。页面本身要纵向滚动，
 * 不设这个比例的话，稍微斜着划一下就会误切换 —— 用户以为自己只是在滑页面。
 *
 * 返回值：1 = 左滑（切到后一项），-1 = 右滑（前一项），0 = 不算滑动。
 */

export interface SwipeOrigin {
  x: number;
  y: number;
}

/** 从 touchstart 取起点。取不到返回 null，后续判定一律按「没滑动」处理 */
export function swipeStart(event: unknown): SwipeOrigin | null {
  const e = event as { touches?: Array<Record<string, number>> };
  const touch = e?.touches?.[0];
  if (!touch || typeof touch.clientX !== 'number' || typeof touch.clientY !== 'number') return null;
  return { x: touch.clientX, y: touch.clientY };
}

export function swipeEnd(event: unknown, origin: SwipeOrigin | null, threshold = 50): -1 | 0 | 1 {
  if (!origin) return 0;
  const e = event as { changedTouches?: Array<Record<string, number>> };
  const touch = e?.changedTouches?.[0];
  if (!touch || typeof touch.clientX !== 'number' || typeof touch.clientY !== 'number') return 0;

  const dx = touch.clientX - origin.x;
  const dy = touch.clientY - origin.y;

  // 横向不够远，或者纵向分量压过横向（用户在滚页面），都不算切换
  if (Math.abs(dx) < threshold) return 0;
  if (Math.abs(dx) < Math.abs(dy) * 1.5) return 0;

  return dx < 0 ? 1 : -1;
}
