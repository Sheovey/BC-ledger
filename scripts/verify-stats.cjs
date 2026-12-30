/**
 * 统计图表页验收。
 *
 * 前提：cli.bat auto --project . --auto-port 9420 已运行，且已执行过 taro build。
 *
 * 说明：先重置为「4 个不同分类的支出」再断言，这样环形图一定有 4 段、
 * 排行一定有 4 行，不依赖模拟器里残留的历史数据。
 *
 * 验收点：
 * 1. 底栏点「图表」能进统计页，标题与副标题正确
 * 2. 分类/账户/项目/商家四个维度能切换且重算
 * 3. 支出/收入分段、日/周/月/年区间、两侧箭头翻页都能改变标签
 * 4. 环形图渲染出来，中心金额等于该区间支出合计
 * 5. 默认圆环全亮 + 列表全收起；点圆环或列表任一方都同步高亮并展开
 * 6. 饼图/条形图切换生效
 * 7. 近 6 个月趋势有 6 根柱子，可点选月份并高亮；再点取消
 */
const automator = require('miniprogram-automator');
const { goTab } = require('./lib/nav.cjs');
const path = require('path');
const fs = require('fs');

const PORT = process.env.AUTO_PORT || '9420';
const outDir = path.join(__dirname, '..', 'preview');
fs.mkdirSync(outDir, { recursive: true });

const results = [];
const check = (label, pass, detail = '') => {
  results.push({ label, pass, detail });
  console.log(`${pass ? '✅' : '❌'} ${label}${detail ? ` — ${detail}` : ''}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForPage(mp, keyword, timeout = 12000) {
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    const pages = await mp.pageStack();
    last = pages.length ? pages[pages.length - 1].path : '';
    if (last.includes(keyword)) {
      await sleep(500);
      return await mp.currentPage();
    }
    await sleep(200);
  }
  console.log(`   [warn] 等待 ${keyword} 超时，当前 ${last}`);
  return await mp.currentPage();
}

async function tapText(page, selector, text) {
  const els = await page.$$(selector);
  for (const el of els) {
    const t = (await el.text()).trim();
    if (t === text) {
      await el.tap();
      return true;
    }
  }
  return false;
}

const count = async (page, selector) => (await page.$$(selector)).length;

(async () => {
  const mp = await automator.connect({ wsEndpoint: `ws://127.0.0.1:${PORT}` });
  console.log('已连接自动化端口\n');

  // ---------- 0. 播种 4 个分类的支出 ----------
  // 第一组刻意给 25 笔：只有条数超过 10 才能验到「默认 10 条 / 每次展开更多 +10」。
  // 金额仍保持第一组最大，这样「默认选中第一组」是稳定的。
  const seed = await mp.evaluate(() => {
    const s = globalThis.__ledgerStore.getState();
    const book = s.data.books[0];
    for (const tx of s.data.txs.filter((t) => t.bookId === book.id)) s.deleteTx(tx.id);

    const now = globalThis.__ledgerStore.getState();
    const acc = now.data.accounts.filter((a) => a.bookId === book.id && !a.archived)[0];
    // 取 4 个不同的「根分类」，保证环形图分成 4 段
    const roots = now.data.categories.filter(
      (c) => c.type === 'expense' && !c.archived && !c.parentId,
    );
    const picked = roots.slice(0, 4);
    const pad = (n) => String(n).padStart(2, '0');
    const today = new Date();
    const stamp = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    const counts = [25, 1, 1, 1];
    const unit = [200, 3000, 2000, 1000];

    picked.forEach((cat, index) => {
      for (let i = 0; i < counts[index]; i += 1) {
        globalThis.__ledgerStore.getState().addTx({
          bookId: book.id,
          type: 'expense',
          amount: unit[index],
          categoryId: cat.id,
          accountId: acc ? acc.id : null,
          toAccountId: null,
          projectId: null,
          merchant: '',
          note: index === 0 ? `明细${i + 1}` : `样本${index + 1}`,
          occurredAt: `${stamp}T09:${pad(index === 0 ? i : index)}`,
        });
      }
    });

    return {
      bookName: book.name,
      categories: picked.map((c) => c.name),
      totalFen: picked.reduce((sum, _, i) => sum + counts[i] * unit[i], 0),
      firstCount: counts[0],
    };
  });
  console.log(
    `已播种 ${seed.categories.length} 个分类（${seed.categories.join('、')}），第一组 ${seed.firstCount} 笔，合计 ${seed.totalFen} 分\n`,
  );
  check('播种 4 个分类的支出', seed.categories.length === 4, String(seed.categories.length));
  check('第一组有 25 笔', seed.firstCount === 25, String(seed.firstCount));

  // ---------- 1. 从底栏进统计页 ----------
  await mp.reLaunch('/pages/home/index');
  await sleep(1500);
  let page = await mp.currentPage();
  const entered = await goTab(mp, '图表');
  check('底栏有「图表」入口', entered);
  page = await waitForPage(mp, 'pages/stats/index');
  check('进入统计页', page.path.includes('pages/stats/index'), page.path);

  const titleEl = await page.$('.stats-head__title');
  const subEl = await page.$('.stats-head__sub');
  const title = titleEl ? (await titleEl.text()).trim() : '';
  const sub = subEl ? (await subEl.text()).trim() : '';
  check('标题为「统计图表」', title === '统计图表', title);
  check('副标题含账本名', sub.includes(seed.bookName), sub);

  // ---------- 2. 环形图 ----------
  const canvas = await page.$('.donut-ring');
  check('环形图渲染出来', Boolean(canvas));
  const centerValue = await page.$('.donut-center__value');
  const shownTotal = centerValue ? (await centerValue.text()).replace(/\s/g, '') : '';
  const expectTotal = `${seed.totalFen / 100 >= 1000 ? '' : ''}${(seed.totalFen / 100).toFixed(2)}`;
  check(
    '环形图中心金额等于支出合计',
    shownTotal.replace('¥', '') === expectTotal,
    `页面 ${shownTotal} / 期望 ${expectTotal}`,
  );

  // 1.1.9：默认（未选中任何块）时中心是「总支出 + 总额」，下方不该出现说明块。
  // 说明块的条件必须用 activeKey 而不是 active —— active 在未选中时会回落到
  // items[0]，那样就会出现「圆环没高亮、下方却在显示第一项」的错位。
  const centerLabelEl = await page.$('.donut-center__label');
  const defaultLabel = centerLabelEl ? (await centerLabelEl.text()).trim() : '';
  check('默认状态中心显示「总支出」', defaultLabel === '总支出', defaultLabel);
  check('默认状态没有分类说明块', !(await page.$('.donut-caption')));

  let rankRows = await count(page, '.rank-row');
  check('排行有 4 行', rankRows === 4, `${rankRows} 行`);
  // 明细面板绝不能也用 .rank-row，否则上面这条会数错；再拿分组容器数量兜一层
  const rankGroups = await count(page, '.rank-group');
  check('排行分组也是 4 个', rankGroups === 4, `${rankGroups} 个`);

  // ---------- 3. 默认态：圆环全亮 + 列表全收起（1.2.0 起） ----------
  const scrollTo = async (top) => {
    await mp.evaluate((value) => {
      try {
        wx.pageScrollTo({ scrollTop: value, duration: 0 });
      } catch (error) {
        /* 滚动失败不影响结论 */
      }
    }, top);
    await sleep(420);
  };

  /**
   * 点第 index 个排行行。
   * 展开明细后后面的行会被推到视口外，而 automator 的 tap() 不会自动滚动，
   * 直接点会落空 —— 所以先回到顶部，再按需滚到目标行。
   */
  const tapRankRow = async (index) => {
    await scrollTo(0);
    const list = await page.$$('.rank-row');
    const el = list[index];
    if (!el) return false;
    const box = await el.offset();
    if (box.top > 460) await scrollTo(Math.max(0, box.top - 200));
    await el.tap();
    await sleep(600);
    return true;
  };

  const textOf = async (selector) => {
    const el = await page.$(selector);
    return el ? (await el.text()).trim() : '';
  };

  let detailPanels = await count(page, '.rank-detail');
  check('默认不展开任何明细面板', detailPanels === 0, `${detailPanels} 个`);
  check('默认没有展开态排行行', (await count(page, '.rank-row--open')) === 0);

  // ---------- 3b. 点列表行 → 圆环同步高亮该分类并展开 ----------
  await tapRankRow(0);
  detailPanels = await count(page, '.rank-detail');
  check('点排行行展开明细面板', detailPanels === 1, `${detailPanels} 个`);
  check('点排行行后圆环同步高亮该分类', (await count(page, '.rank-row--open')) === 1);

  let detailRows = await count(page, '.rank-detail .tx-row');
  check('展开前 10 条', detailRows === 10, `${detailRows} 条`);

  const labelAfterOpen = await textOf('.donut-center__label');
  check('圆环中心跟着切到该分类', labelAfterOpen.includes('%'), labelAfterOpen);

  const moreBtn = await page.$('.rank-detail__more');
  check('有「展开更多」按钮', Boolean(moreBtn));

  if (moreBtn) {
    await moreBtn.tap();
    await sleep(500);
    detailRows = await count(page, '.rank-detail .tx-row');
    check('展开更多后 20 条', detailRows === 20, `${detailRows} 条`);

    const moreBtn2 = await page.$('.rank-detail__more');
    if (moreBtn2) {
      await moreBtn2.tap();
      await sleep(500);
      detailRows = await count(page, '.rank-detail .tx-row');
      check('再点一次共 25 条', detailRows === 25, `${detailRows} 条`);
    }
    check('加载完毕后不再有「展开更多」', !(await page.$('.rank-detail__more')));

    const endEl = await page.$('.rank-detail__end');
    const endText = endEl ? (await endEl.text()).trim() : '';
    check('终态文案为已显示全部', endText === `已显示全部 ${seed.firstCount} 笔`, endText);
  }

  // ---------- 4. 切换分组 / 折叠 ----------
  const tappedSecond = await tapRankRow(1);
  check('点击排行第二行', tappedSecond);
  const openRows = await page.$$('.rank-row--open');
  check('点击排行行后展开态切换过去', openRows.length === 1, `${openRows.length} 个展开态`);
  // 圆环中心跟着选中项走：第二行被点 → 中心换成第二组的分类名 + 占比
  const labelAfter = await textOf('.donut-center__label');
  check('选中后中心第二行是「分类名 · 占比」', labelAfter.includes('%'), labelAfter);
  check('圆环下方不再有说明块', !(await page.$('.donut-caption')));

  const centerValueAfter = await page.$('.donut-center__value');
  const valueAfter = centerValueAfter ? (await centerValueAfter.text()).replace(/\s/g, '') : '';
  check('选中后中心金额不再是合计', valueAfter !== shownTotal, `${valueAfter} / 合计 ${shownTotal}`);

  detailPanels = await count(page, '.rank-detail');
  check('明细面板跟着换到第二组', detailPanels === 1, `${detailPanels} 个`);
  detailRows = await count(page, '.rank-detail .tx-row');
  check('第二组只有 1 笔明细', detailRows === 1, `${detailRows} 条`);

  await tapRankRow(0);
  detailRows = await count(page, '.rank-detail .tx-row');
  check('切回第一组时明细重新从 10 条开始', detailRows === 10, `${detailRows} 条`);

  // 再点已展开的那一行 = 取消：列表收起 + 圆环回到全亮（1.2.0 起两者同进同退）
  await tapRankRow(0);
  detailPanels = await count(page, '.rank-detail');
  const openAfterCollapse = await count(page, '.rank-row--open');
  check('再点同一行可折叠明细', detailPanels === 0, `${detailPanels} 个`);
  check('折叠后排行行不再有展开态底色', openAfterCollapse === 0, `${openAfterCollapse} 个`);
  const collapseText = await textOf('.donut-center__label');
  check('折叠后圆环回全亮（中心回到总支出）', collapseText === '总支出', collapseText || '空白');
  await scrollTo(0);

  // ---------- 4. 维度切换 ----------
  for (const dim of ['账户', '项目', '商家', '分类']) {
    const ok = await tapText(page, '.chip', dim);
    await sleep(700);
    const rowsNow = await count(page, '.rank-row');
    check(`维度切到「${dim}」`, ok, `排行 ${rowsNow} 行`);
  }

  // ---------- 5. 支出/收入分段 ----------
  const subOf = async () => {
    const el = await page.$('.stats-head__sub');
    return el ? (await el.text()).trim() : '';
  };

  const tappedIncome = await tapText(page, '.segmented__item', '收入');
  await sleep(800);
  const incomeEmpty = await page.$('.donut-stage__empty');
  check('切到收入（无数据）显示空状态', tappedIncome && Boolean(incomeEmpty));
  await tapText(page, '.segmented__item', '支出');
  await sleep(800);
  rankRows = await count(page, '.rank-row');
  check('切回支出恢复排行', rankRows === 4, `${rankRows} 行`);

  // ---------- 6. 区间切换（区间文字已挪进副标题） ----------
  const subMonth = await subOf();
  const tappedYear = await tapText(page, '.chip--sm', '年');
  await sleep(800);
  const subYear = await subOf();
  check('切到「年」区间副标题变化', tappedYear && subYear !== subMonth, `${subMonth} → ${subYear}`);
  check('年度副标题含「年」', subYear.includes('年'), subYear);

  await tapText(page, '.chip--sm', '月');
  await sleep(800);
  const subBack = await subOf();
  check('切回「月」区间', subBack === subMonth, subBack);

  // ---------- 7. 圆环两侧箭头翻页 ----------
  const arrows = await page.$$('.donut-nav');
  check('圆环两侧有左右两个箭头', arrows.length === 2, `${arrows.length} 个`);
  if (arrows.length === 2) {
    const prevArrow = await page.$('.donut-nav--prev');
    await prevArrow.tap();
    await sleep(800);
    const subPrev = await subOf();
    check('点上一个周期副标题变化', subPrev !== subMonth, `${subMonth} → ${subPrev}`);
    // 高亮跟随当前区间：翻到上月，趋势图对应柱被点亮
    check('翻页后趋势图高亮该月', (await count(page, '.month-bar--picked')) === 1);
    const nextArrow = await page.$('.donut-nav--next');
    await nextArrow.tap();
    await sleep(800);
    const subNext = await subOf();
    check('点下一个周期回到本月', subNext === subMonth, subNext);
  }

  // ---------- 8. 饼图/条形图切换 ----------
  const toggle = await page.$('.stats-head .icon-btn');
  check('顶部有视图切换按钮', Boolean(toggle));
  if (toggle) {
    await toggle.tap();
    await sleep(900);
    const bars = await count(page, '.bar-item');
    const donut = await page.$('.donut-ring');
    check('切到条形图', bars === 4 && !donut, `bar ${bars} 个，donut ${donut ? '仍在' : '已隐藏'}`);

    await toggle.tap();
    await sleep(900);
    const donutBack = await page.$('.donut-ring');
    check('切回环形图', Boolean(donutBack));
  }

  // ---------- 9. 近 6 个月趋势：点选月份 ----------
  // 先点回「月」—— 回到默认态（当月 + 所有柱子同等亮度）
  await tapText(page, '.chip--sm', '月');
  await sleep(800);

  const barsCount = await count(page, '.month-bar');
  check('趋势图有 6 根柱子', barsCount === 6, `${barsCount} 根`);
  check('默认没有柱子被高亮', (await count(page, '.month-bar--picked')) === 0);
  check('默认没有柱子被压暗', (await count(page, '.month-bar--dimmed')) === 0);

  await scrollTo(9999);
  const barLabels = [];
  for (const el of await page.$$('.month-bar__label')) barLabels.push((await el.text()).trim());
  const targetIdx = 3;
  const targetLabel = barLabels[targetIdx] || '';

  const bars = await page.$$('.month-bar');
  if (bars[targetIdx]) {
    await bars[targetIdx].tap();
    await sleep(900);
    check('点趋势柱子后高亮该月', (await count(page, '.month-bar--picked')) === 1);
    check('其余月份被压暗', (await count(page, '.month-bar--dimmed')) === 5);
    const subPicked = await subOf();
    check(
      '点趋势柱子后上方数据切到该月',
      subPicked !== subMonth && subPicked.includes(targetLabel),
      `${subPicked} / 目标 ${targetLabel}`,
    );

    // 再点同一根 = 取消：回全部同等亮度 + 上方回当月
    const pickedBar = await page.$('.month-bar--picked');
    if (pickedBar) {
      await pickedBar.tap();
      await sleep(900);
      check(
        '再点同一根取消高亮',
        (await count(page, '.month-bar--picked')) === 0 &&
          (await count(page, '.month-bar--dimmed')) === 0,
      );
      check('取消后上方回到当月', (await subOf()) === subMonth, await subOf());
    }
  }

  // ---------- 截图 ----------
  await scrollTo(0);
  try {
    const shot = path.join(outDir, 'stats-page.png');
    await mp.screenshot({ path: shot });
    console.log(`\n截图: ${shot}`);
  } catch (e) {
    console.log('截图失败（不影响结论）:', e.message);
  }

  // ---------- 左右滑动（静态断言） ----------
  // automator 无法真实模拟 touch 滑动，这里验证接线与切换顺序，
  // 实际手感需真机确认。
  const statsSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'pages', 'stats', 'index.tsx'),
    'utf8',
  );
  check(
    '图表页绑定了横向滑动',
    /onTouchStart=\{[^}]*swipeStart\(/.test(statsSrc) && /onTouchEnd=\{[^}]*swipeEnd\(/.test(statsSrc),
  );
  check('滑动改为翻时间区间（调用 move）', /if \(dir\) move\(dir\)/.test(statsSrc));
  check('滑动不再切收支（已无 SWIPE_FLOWS）', !/SWIPE_FLOWS/.test(statsSrc));
  check(
    '趋势图柱子可点选月份',
    /onClick=\{\(\) => pickMonth\(item\.month\)\}/.test(statsSrc),
  );

  await mp.disconnect();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})().catch((err) => {
  console.error('失败:', err && err.message ? err.message : err);
  process.exit(1);
});
