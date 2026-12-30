import { useMemo, useRef, useState } from 'react';
import { useDidShow } from '@tarojs/taro';
import { View, Text } from '@tarojs/components';
import { swipeEnd, swipeStart, type SwipeOrigin } from '@/utils/swipe';
import type { DateRange, RangeKind, StatDimension } from '@/types';
import { useStore } from '@/store/useStore';
import { useUiStore } from '@/store/ui';
import { Icon } from '@/components/Icon';
import { DonutChart } from '@/components/DonutChart';
import { EmptyState, TxRow } from '@/components/TxRow';
import { useNavMetrics } from '@/hooks/useNavMetrics';
import { useProgressiveList } from '@/hooks/useProgressiveList';
import {
  getBook,
  groupByDimension,
  monthlySeries,
  rangeTransactions,
  sortTxsDesc,
  summarize,
  txsOfGroup,
} from '@/store/selectors';
import { resolveRange, shiftRange, todayStr } from '@/utils/date';
import { formatMoney, formatPercent } from '@/utils/money';
import { navigate } from '@/router';
import { flushPendingUpdatePrompt } from '@/utils/update';
import { requestBackupPrompt } from '@/utils/backupPrompt';
import { BackupPrompt } from '@/components/BackupPrompt';
import './index.scss';

/**
 * 统计图表页（小程序版）。对应 Web 版 StatsPage.tsx。
 *
 * 改写点：
 * 1. 环形图换实现（DonutChart 从 SVG 改 Canvas），这是唯一必须重写的可视化。
 * 2. 顶部自绘导航栏：Web 版有副标题「账本 · 区间」和右侧饼图/条形图切换按钮。
 * 3. div/span/button → View/Text；内联 style 尽量抽成类，
 *    减少小程序 setData 里的样式对象比较开销。
 * 4. chip-row 换行布局：Web 版是横向滚动，小程序横向滚动容器手感差。
 */

const DIMENSIONS: Array<{ key: StatDimension; label: string }> = [
  { key: 'category', label: '分类' },
  { key: 'account', label: '账户' },
  { key: 'project', label: '项目' },
  { key: 'merchant', label: '商家' },
];

const RANGE_TABS: Array<{ key: RangeKind; label: string }> = [
  { key: 'day', label: '日' },
  { key: 'week', label: '周' },
  { key: 'month', label: '月' },
  { key: 'year', label: '年' },
];

/**
 * 圆环两侧箭头下的标注：显示「点它会跳到哪一段」的短标签。
 *
 * 刻意不用 range.label（「12月1日 - 12月31日」太长，44px 的箭头位放不下），
 * 而且标注的目标本身就是用户下一步要去的地方 —— 让人先看到结果再点。
 */
function shortRange(range: DateRange): string {
  const [, month, day] = range.start.split('-');
  switch (range.kind) {
    case 'day':
    case 'week':
      return `${Number(month)}/${Number(day)}`;
    case 'month':
      return `${Number(month)}月`;
    case 'year':
      return `${range.start.slice(0, 4)}年`;
    default:
      return range.label;
  }
}

export default function StatsPage() {
  const data = useStore((s) => s.data);
  const setActiveTab = useUiStore((s) => s.setActiveTab);
  const nav = useNavMetrics();
  const book = getBook(data);

  // 告知底部导航当前是图表页（导航由框架渲染，见 src/custom-tab-bar）
  useDidShow(() => {
    setActiveTab('stats');
    if (!flushPendingUpdatePrompt()) requestBackupPrompt();
  });

  const [dimension, setDimension] = useState<StatDimension>('category');
  const [flow, setFlow] = useState<'expense' | 'income'>('expense');

  /** 滑动起点：touchstart 记录，touchend 判定后清空 */
  const swipeOrigin = useRef<SwipeOrigin | null>(null);
  const [rangeKind, setRangeKind] = useState<RangeKind>('month');
  const [range, setRange] = useState<DateRange>(() =>
    resolveRange('month', todayStr(), data.settings.monthStartDay),
  );
  /**
   * 当前选中的分组。
   *
   * 1.1.9 之前这里还有独立的 detailOpen，结果「列表展开」和「圆环高亮」能各走各的
   * （点列表展开、圆环却没反应）。既然圆环与列表是同一个选中的两面，就只留这一个
   * 状态：非空 = 该组高亮且明细展开，null = 圆环全亮、列表全收起。
   */
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [view, setView] = useState<'pie' | 'bar'>('pie');
  /**
   * 趋势图上选中的月份（`YYYY-MM`），null = 六根柱子同等亮度。
   *
   * 「默认当月」不预选：默认态是概览，没有任何一根该被突出（老板 2026-12-30）。
   * 翻页（箭头/滑动）时高亮跟随当前区间；只有「月」粒度且在近 6 个月内才有对应柱子。
   */
  const [pickedMonth, setPickedMonth] = useState<string | null>(null);

  const { items, total, totals, series, flowTxs } = useMemo(() => {
    // 先排序：明细面板要按时间倒序展示，groupByDimension 本身不关心顺序
    const bookTxs = sortTxsDesc(data.txs.filter((tx) => tx.bookId === book?.id));
    const inRange = rangeTransactions(bookTxs, range);
    const flowTxs = inRange.filter((tx) => tx.type === flow);
    const grouped = groupByDimension(flowTxs, dimension, data, 10);
    return {
      items: grouped,
      total: flowTxs.reduce((acc, tx) => acc + tx.amount, 0),
      totals: summarize(inRange),
      series: monthlySeries(bookTxs, 6, data.settings),
      // 暴露出去给明细用：原来是 memo 内部局部变量，外面拿不到
      flowTxs,
    };
  }, [data, book, range, flow, dimension]);

  /**
   * 只有真正选中时才有值。原来这里回落到 items[0]，结果是「默认选中第一项」这个
   * 语义泄漏到圆环与列表上：圆环一开始就像被点过，列表第一行也默认展开。
   */
  const active = activeKey ? (items.find((item) => item.key === activeKey) ?? null) : null;

  /** 选中分组下的全部流水。`__rest__` 靠 restKeys 才能筛出来 */
  const detailTxs = useMemo(
    () => (active ? txsOfGroup(flowTxs, dimension, data, active.key, active.restKeys) : []),
    [flowTxs, dimension, data, active],
  );

  const detail = useProgressiveList(
    detailTxs.length,
    10,
    `${active?.key ?? ''}|${range.start}|${range.end}|${dimension}|${flow}`,
  );

  /**
   * 圆环某段与排行某行共用这一个入口 —— 它们代表同一个选中：
   * 点新的一项 = 高亮该段并展开它的明细；再点已选中的那一项 = 取消，
   * 圆环回到全亮、列表全部收起。
   */
  const toggleItem = (key: string) => {
    setActiveKey((prev) => (prev === key ? null : key));
  };

  /** 换视角（维度 / 收支 / 区间 / 翻页）时复位到「圆环全亮 + 列表全收起」 */
  const resetSelection = () => {
    setActiveKey(null);
  };

  const currency = data.settings.currency;
  const maxAmount = items.reduce((acc, item) => Math.max(acc, item.amount), 0);
  const maxMonth = series.reduce((acc, item) => Math.max(acc, item.income, item.expense), 0);

  /**
   * 某个区间对应趋势图的哪根柱子。
   * 只有「月」粒度、且落在近 6 个月里才有对应 —— 「年」或翻出范围就回全亮。
   */
  const seriesMonthOf = (target: DateRange): string | null => {
    if (target.kind !== 'month') return null;
    const hit = series.find(
      (point) =>
        resolveRange('month', `${point.month}-01`, data.settings.monthStartDay).start === target.start,
    );
    return hit ? hit.month : null;
  };

  const changeRangeKind = (kind: RangeKind) => {
    setRangeKind(kind);
    setRange(resolveRange(kind, todayStr(), data.settings.monthStartDay));
    // 切回「月」= 回到当月，属于默认态：趋势图恢复全亮，不预选当月
    setPickedMonth(null);
    resetSelection();
  };

  /**
   * 左右滑动翻时间区间（与圆环两侧箭头等价），按当前粒度翻：
   * 月视图翻月、周视图翻周。收支切换改为点击分段控件，不再响应滑动。
   */
  const move = (direction: -1 | 1) => {
    const next = shiftRange(range, direction, data.settings.monthStartDay);
    setRange(next);
    // 高亮跟随当前区间：翻到某个月就标出那根柱，翻出 6 个月范围就回到全亮
    setPickedMonth(seriesMonthOf(next));
    resetSelection();
  };

  /**
   * 点趋势图某根柱子：整页数据切到那个月并高亮它。
   * 再点同一根 = 取消：回到「全部月份同等亮度 + 上方显示当月」。
   */
  const pickMonth = (month: string) => {
    if (pickedMonth === month) {
      setPickedMonth(null);
      setRangeKind('month');
      setRange(resolveRange('month', todayStr(), data.settings.monthStartDay));
      resetSelection();
      return;
    }
    setPickedMonth(month);
    setRangeKind('month');
    setRange(resolveRange('month', `${month}-01`, data.settings.monthStartDay));
    resetSelection();
  };

  if (!book) {
    return (
      <View className='shell'>
        <EmptyState description='请先创建账本' title='暂无数据' />
      </View>
    );
  }

  const dimensionLabel = DIMENSIONS.find((d) => d.key === dimension)?.label ?? '分类';
  // 两侧箭头下的标注：各看向前 / 向后的那一段，让人点之前就知道会跳到哪
  const prevShort = shortRange(shiftRange(range, -1, data.settings.monthStartDay));
  const nextShort = shortRange(shiftRange(range, 1, data.settings.monthStartDay));

  return (
    <View
      className='shell'
      onTouchStart={(event) => {
        swipeOrigin.current = swipeStart(event);
      }}
      onTouchEnd={(event) => {
        const dir = swipeEnd(event, swipeOrigin.current);
        swipeOrigin.current = null;
        // 左右滑动 = 翻时间区间（与两侧箭头等价）；收支切换改由点击分段控件
        if (dir) move(dir);
      }}
    >
      <View style={{ height: `${nav.statusBar}px` }} />
      <View className='stats-head' style={{ paddingRight: `${nav.rightInset}px` }}>
        <View className='stats-head__main'>
          <Text className='stats-head__title'>统计图表</Text>
          <Text className='stats-head__sub'>
            {book.name} · {range.label}
          </Text>
        </View>
        <View className='icon-btn' hoverClass='icon-btn--hover' onClick={() => setView(view === 'pie' ? 'bar' : 'pie')}>
          <Icon name={view === 'pie' ? 'chart' : 'pie'} size={19} />
        </View>
      </View>

      <View className='stats-filters'>
        <View className='chip-row stats-chip-row'>
          {DIMENSIONS.map((item) => (
            <View
              className={`chip ${dimension === item.key ? 'chip--active' : ''}`}
              key={item.key}
              onClick={() => {
                setDimension(item.key);
                resetSelection();
              }}
            >
              {item.label}
            </View>
          ))}
        </View>

        <View className='segmented stats-segmented'>
          <View
            className={`segmented__item ${flow === 'expense' ? 'segmented__item--active' : ''}`}
            onClick={() => {
              setFlow('expense');
              resetSelection();
            }}
          >
            支出
          </View>
          <View
            className={`segmented__item ${flow === 'income' ? 'segmented__item--active' : ''}`}
            onClick={() => {
              setFlow('income');
              resetSelection();
            }}
          >
            收入
          </View>
        </View>
      </View>

      {/* 只留粒度切换；左右箭头已移到圆环两侧（见 .donut-stage），
          顶部那行不再放「区间文字」，所以 .stats-head 的文字能放大了 */}
      <View className='stats-tabs'>
        {RANGE_TABS.map((tab) => (
          <View
            className={`chip chip--sm ${rangeKind === tab.key ? 'chip--active' : ''}`}
            key={tab.key}
            onClick={() => changeRangeKind(tab.key)}
          >
            {tab.label}
          </View>
        ))}
      </View>

      {/* 翻页箭头贴在圆环两侧，标注「点它会去哪一段」。
          圆环为空态时箭头也必须在 —— 翻页是找数据的手段，不能跟着数据一起消失 */}
      <View className='donut-stage'>
        <View
          className='donut-nav donut-nav--prev'
          hoverClass='donut-nav--hover'
          onClick={() => move(-1)}
        >
          <Icon name='back' size={16} />
          <Text className='donut-nav__label'>{prevShort}</Text>
        </View>

        <View className={`donut-stage__core ${view === 'bar' ? 'donut-stage__core--bar' : ''}`}>
          {total > 0 ? (
            view === 'pie' ? (
              <DonutChart
                /* 传 activeKey 本身，不能写 active?.key ?? null：
                   active 未选中时是 null，这里必须一致，否则圆环与列表会各自为政 */
                activeKey={activeKey}
                centerLabel={flow === 'expense' ? '总支出' : '总收入'}
                currency={currency}
                items={items}
                onSelect={toggleItem}
                total={total}
              />
            ) : (
              <View className='bar-list'>
                {items.map((item) => (
                  <View className='bar-item' key={item.key}>
                    <View className='bar-item__head'>
                      <View className='bar-item__name'>
                        <Text>{item.name}</Text>
                        <Text className='bar-item__percent'>{formatPercent(item.percent, 1)}</Text>
                      </View>
                      <Text className='bar-item__value num'>
                        {currency}
                        {formatMoney(item.amount, { digits: 2 })}
                      </Text>
                    </View>
                    <View className='bar-track'>
                      <View
                        className='bar-fill'
                        style={{
                          background: item.color,
                          width: `${maxAmount ? (item.amount / maxAmount) * 100 : 0}%`,
                        }}
                      />
                    </View>
                  </View>
                ))}
              </View>
            )
          ) : (
            <View className='card donut-stage__empty'>
              <EmptyState
                description={`${range.label}没有${flow === 'expense' ? '支出' : '收入'}记录`}
                icon='chart'
                title='暂无统计数据'
              />
            </View>
          )}
        </View>

        <View
          className='donut-nav donut-nav--next'
          hoverClass='donut-nav--hover'
          onClick={() => move(1)}
        >
          <Icon name='forward' size={16} />
          <Text className='donut-nav__label'>{nextShort}</Text>
        </View>
      </View>

      {/* 圆环某段与排行某行共用 activeKey —— 点圆环高亮该段并展开其明细，
          点列表行圆环同步切到对应段，再点一次取消。空数据时不渲染排行。 */}
      {total > 0 ? (
        <View className='section'>
          <View className='section__head'>
            <Text className='section__title'>{dimensionLabel}排行</Text>
            <Text className='section__hint'>
              共 {currency}
              {formatMoney(total, { digits: 2 })}
            </Text>
          </View>
          <View className='card card--clip'>
            {items.map((item, index) => (
              <View className='rank-group' key={item.key}>
                <View
                  className={`rank-row ${activeKey === item.key ? 'rank-row--open' : ''}`}
                  hoverClass='rank-row--hover'
                  onClick={() => toggleItem(item.key)}
                >
                  <Text className='rank-index num'>{index + 1}</Text>
                  <View className='legend-dot' style={{ background: item.color }} />
                  <View className='legend-name'>
                    <Text>{item.name}</Text>
                    <Text className='legend-name__count'>{item.count} 笔</Text>
                  </View>
                  <Text className='legend-percent'>{formatPercent(item.percent, 1)}</Text>
                  <Text className='legend-amount num'>{formatMoney(item.amount, { digits: 2 })}</Text>
                </View>

                {/* 明细面板：类名刻意避开 .rank-row / .rank-row--open，
                    否则排行行数断言与「展开态唯一」断言都会失准 */}
                {activeKey === item.key && detailTxs.length ? (
                  <View className='rank-detail'>
                    {detailTxs.slice(0, detail.count).map((tx) => (
                      <TxRow
                        data={data}
                        key={tx.id}
                        onClick={() => navigate({ name: 'record', txId: tx.id })}
                        stampStyle='date'
                        tx={tx}
                      />
                    ))}
                    {detail.hasMore ? (
                      <View
                        className='rank-detail__more'
                        hoverClass='rank-detail__more--hover'
                        onClick={detail.loadMore}
                      >
                        展开更多（还有 {detailTxs.length - detail.count} 笔）
                      </View>
                    ) : (
                      <View className='rank-detail__end'>已显示全部 {detailTxs.length} 笔</View>
                    )}
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        </View>
      ) : null}

      <View className='section'>
        <View className='section__head'>
          <Text className='section__title'>近 6 个月趋势</Text>
          <View className='section__hint stats-legend'>
            <Text className='amount-expense'>■</Text>
            <Text className='stats-legend__label'>支出</Text>
            <Text className='amount-income'>■</Text>
            <Text className='stats-legend__label'>收入</Text>
          </View>
        </View>
        <View className='chart-card'>
          <View className='month-bars'>
            {series.map((item) => {
              const picked = pickedMonth === item.month;
              // 有选中时其余月份整体压暗，一眼看出「现在看的是哪个月」
              const dimmed = pickedMonth !== null && !picked;
              return (
                <View
                  className={`month-bar ${picked ? 'month-bar--picked' : ''} ${
                    dimmed ? 'month-bar--dimmed' : ''
                  }`}
                  hoverClass='month-bar--hover'
                  key={item.month}
                  onClick={() => pickMonth(item.month)}
                >
                  <View className='month-bar__col'>
                    <View
                      className='month-bar__fill'
                      style={{
                        background: 'var(--expense)',
                        height: `${maxMonth ? (item.expense / maxMonth) * 100 : 0}%`,
                      }}
                    />
                    <View
                      className='month-bar__fill'
                      style={{
                        background: 'var(--income)',
                        height: `${maxMonth ? (item.income / maxMonth) * 100 : 0}%`,
                      }}
                    />
                  </View>
                  <Text className='month-bar__label'>{item.label}</Text>
                </View>
              );
            })}
          </View>
          <View className='month-bars__foot'>
            合计支出 {currency}
            {formatMoney(totals.expense, { digits: 2 })} · 收入 {currency}
            {formatMoney(totals.income, { digits: 2 })}
          </View>
        </View>
      </View>
      <BackupPrompt />
    </View>
  );
}
