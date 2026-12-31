/**
 * 记账闭环验收：首页 → 记一笔 → 保存 → 回首页看到数据。
 *
 * 前提：cli.bat auto --project . --auto-port 9420 已运行，且已执行过 taro build。
 *
 * 验收点（每项独立判定，全绿才算通过）：
 * 1. 首页底部导航渲染出来（4 个 tab + 中间记一笔）
 * 2. 点「记一笔」能进记账页
 * 3. 键盘按键能输入金额、分类弹层能选中
 * 4. 保存后自动返回首页
 * 5. 首页金额随之变化，且 store 里 tx 数量 +1
 */
const automator = require('miniprogram-automator');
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

(async () => {
  // ---------- 静态卫生检查：不留「点了才告诉你没做」的占位入口 ----------
  // 历史包袱：金额区右侧曾有「拍照」按钮，onClick 只弹「暂未接入」的 toast。
  // 这种入口审核员点了会记一笔「无实际功能」，用户体验上也属于说了不做。
  // 这里做静态守卫，防止以后再有人用同样的方式占位。
  {
    const recordSrc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'pages', 'record', 'index.tsx'),
      'utf8',
    );
    const placeholderHits = recordSrc.match(/暂未接入|未实现|敬请期待|即将上线/g) || [];
    check(
      '记一笔页没有未实现的占位入口',
      placeholderHits.length === 0,
      placeholderHits.length ? `命中 ${placeholderHits.join('、')}` : '干净',
    );
  }

  const mp = await automator.connect({ wsEndpoint: `ws://127.0.0.1:${PORT}` });
  console.log('已连接自动化端口\n');

  // ---------- 基线 ----------
  // 本套断言全部以「干净账本」为基线（流水 0 条、本月支出 0.00）。
  // 早先不重置，批量跑时基线继承上一套脚本播下的数据，会连锁出两类假红：
  //   ① 本月支出累计过千后首页显示千分位（`2,619.56`），与未加逗号的期望值不相等；
  //   ② 首页最近流水只展示有限条，刚记的那笔可能被更晚的旧记录挤出窗口，找不到 `+N`。
  // 这里验的是「记一笔」这条链路本身，与历史数据无关，所以每次从 resetAll() 开始。
  await mp.evaluate(() => globalThis.__ledgerStore.getState().resetAll());
  await sleep(800);

  await mp.reLaunch('/pages/home/index');
  await sleep(1200);
  let page = await mp.currentPage();
  console.log('当前页面:', page.path);

  const before = await mp.evaluate(() => {
    const s = globalThis.__ledgerStore.getState();
    const book = s.data.books[0];
    const txs = s.data.txs.filter((t) => t.bookId === book.id);
    return { count: txs.length, total: txs.filter((t) => t.type === 'expense').reduce((a, b) => a + b.amount, 0) };
  });
  console.log('基线：流水', before.count, '条，累计支出', before.total, '分\n');

  // 首页卡片上是「本月支出」，而 before.total 是全时段累计 —— 两者只在数据全落本月时才相等。
  // 一旦别的脚本播了上月流水，拿累计去比本月必然对不上（不是产品问题，是断言口径错）。
  // 所以这里改成读 DOM 拿本月基线，再看新增后是否正好 +12.50。
  const expenseBeforeText = await (async () => {
    const vals = await page.$$('.home-stat__value');
    return vals.length ? (await vals[0].text()).trim() : '';
  })();
  console.log('首页本月支出基线:', expenseBeforeText, '\n');

  // ---------- 1. 底部导航（自定义 tabBar） ----------
  // tabBar 改成 custom: true 后，导航是**独立组件树**，page.$$ 看不到它的节点，
  // 原来「数 .tabbar__item 个数」的断言必然拿到 0。因此改成分两层验：
  //   静态层：四个页面确实声明为 tab 页、组件内路径与配置逐一对齐、切换用的是 switchTab；
  //   行为层：switchTab 真能把四个页面切过去（能切过去本身就证明它们被当作 tab 页）。
  // 「点击命中」那一层脚本覆盖不到，只能真机手点 —— 如实标注，不假装验过。
  const APP_CFG = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.config.ts'), 'utf8');
  const TAB_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'custom-tab-bar', 'index.tsx'), 'utf8');
  const TAB_PAGES = ['pages/home/index', 'pages/ledger/index', 'pages/stats/index', 'pages/settings/index'];

  check('已启用自定义 tabBar', /custom:\s*true/.test(APP_CFG));
  check(
    '四个页面均声明为 tab 页',
    TAB_PAGES.every((p) => APP_CFG.includes(`pagePath: '${p}'`)),
    TAB_PAGES.filter((p) => !APP_CFG.includes(`pagePath: '${p}'`)).join(',') || '全部命中',
  );
  check(
    'tab 组件路径与配置一致',
    TAB_PAGES.every((p) => TAB_SRC.includes(`'/${p}'`)),
    'custom-tab-bar/index.tsx',
  );
  // 只看真实调用（Taro.redirectTo( ），不能只 grep 词根 —— 注释里解释历史时
  // 也会出现 redirectTo，那样断言会误报
  check(
    'tab 切换走 switchTab 而非 redirectTo',
    /Taro\.switchTab\s*\(/.test(TAB_SRC) && !/Taro\.redirectTo\s*\(/.test(TAB_SRC),
  );

  // 金额区的两个交互：点它要能展开键盘、展开时要有光标。
  // 都只看真实渲染调用，避免注释里提到关键字造成误报。
  const RECORD_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'record', 'index.tsx'), 'utf8');
  check(
    '点金额区会展开键盘并恢复光标',
    /record__amount-box'[\s\S]{0,240}?setKeypadOpen\(true\)[\s\S]{0,120}?setAmountActive\(true\)/.test(RECORD_SRC),
  );
  check(
    '光标只在键盘展开且金额为焦点时渲染',
    (RECORD_SRC.match(/keypadOpen && amountActive &&/g) || []).length === 2,
  );
  check(
    '点备注/商家同时收起光标与数字键盘',
    // 1.1.8 起由 leaveAmountInput 统一处理：光标让位 + 键盘收起。
    // 1.1.9 把「打开设置面板」也接到同一套逻辑上，focusTextField 只是它的语义别名
    //（点备注就是一次「离开金额输入」）。
    /const leaveAmountInput = \(\) => \{[\s\S]{0,140}?setAmountActive\(false\)[\s\S]{0,90}?setKeypadOpen\(false\)/.test(
      RECORD_SRC,
    ) &&
      /const focusTextField = leaveAmountInput/.test(RECORD_SRC) &&
      // 备注与商家各一处。onClick 兜自动化 tap（不触发 focus），onFocus 兜真机点击
      (RECORD_SRC.match(/onClick=\{focusTextField\}/g) || []).length === 2 &&
      (RECORD_SRC.match(/onFocus=\{focusTextField\}/g) || []).length === 2,
  );

  // 多选分类：同根累加、跨根替换 —— 这是「一级只能一个、二级可多选」的实现契约
  const PICKER_SRC = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'components', 'CategoryPicker.tsx'),
    'utf8',
  );
  check(
    '分类选择器支持多选（同根累加）',
    /sameRoot\.includes\(id\)/.test(PICKER_SRC) && /onChange\(\[\.\.\.sameRoot, id\]\)/.test(PICKER_SRC),
  );
  check(
    '跨一级分类会整组替换',
    /const sameRoot = selectedIds\.filter\(\(x\) => rootIdOf\(x\) === rootKey\)/.test(PICKER_SRC),
  );
  check('记账页以多选模式使用分类选择器', /<CategoryPicker[\s\S]{0,200}?multiple/.test(RECORD_SRC));

  let tabSwitchOk = 0;
  for (const url of ['/pages/ledger/index', '/pages/stats/index', '/pages/settings/index', '/pages/home/index']) {
    try {
      await mp.switchTab(url);
      await sleep(500);
      const cur = await mp.currentPage();
      if (cur.path === url.slice(1)) tabSwitchOk++;
    } catch {
      /* 漏计数由下面的断言暴露 */
    }
  }
  check('四个 tab 可切换', tabSwitchOk === 4, `${tabSwitchOk}/4`);
  page = await mp.currentPage();

  // ---------- 2. 进入记账页 ----------
  // 与组件内「记一笔」按钮走同一条调用（Taro.navigateTo）
  await mp.navigateTo('/pages/record/index');
  await sleep(1000);
  page = await mp.currentPage();
  check('进入记账页', page.path.includes('pages/record/index'), page.path);

  // 1.2.0 起默认不弹键盘：进入页面只是打开待填表单，点金额区才代表「要输金额」
  check('默认不展开数字键盘', (await page.$$('.keypad')).length === 0);
  check('默认不显示金额光标', (await page.$$('.record__amount-caret')).length === 0);
  const reopenLabel0 = await page.$('.keypad-reopen__label');
  const reopenText0 = reopenLabel0 ? (await reopenLabel0.text()).trim() : '';
  check('未输入金额时底部入口写「输入金额」', reopenText0 === '输入金额', reopenText0 || '无按钮');

  // 点金额区 → 键盘与光标都展开（后面所有输入从这里开始）
  const amountBoxInit = await page.$('.record__amount-box');
  check('记账页有金额输入区', Boolean(amountBoxInit));
  if (amountBoxInit) await amountBoxInit.tap();
  await sleep(700);

  const keys = await page.$$('.key');
  const fields = await page.$$('.record__field');
  check('点金额区后键盘与表单渲染', keys.length === 15 && fields.length >= 3, `键=${keys.length}，字段=${fields.length}`);

  // 金额区要有「正在输入」的光标：小程序没有真实 input，用一条闪烁竖线表达。
  // 这不是装饰——没有它用户不知道自己输入的东西落在哪。
  check('金额区有输入光标', (await page.$$('.record__amount-caret')).length === 1);
  check('光标紧跟金额文本', (await page.$$('.record__amount-line .record__amount-caret')).length === 1);

  // 空金额时光标要贴在占位符 0.00 的左侧（真实输入框语义：还没输入，光标在最前）
  // automator 的元素只有 offset()/size()，没有 boundingBox()，位置一律用 offset().left 比。
  const boxOf = async (el) => {
    if (!el) return null;
    try {
      const [o, s] = await Promise.all([el.offset(), el.size()]);
      return { left: o.left, width: s.width };
    } catch {
      return null;
    }
  };
  const caretBox0 = await boxOf(await page.$('.record__amount-caret'));
  const emptyBox = await boxOf(await page.$('.record__amount'));
  check(
    '空金额时光标在最前',
    !!(caretBox0 && emptyBox && caretBox0.left < emptyBox.left),
    caretBox0 && emptyBox ? `光标 x=${Math.round(caretBox0.left)}，文本 x=${Math.round(emptyBox.left)}` : '取不到位置',
  );

  // ---------- 3. 输入金额 12.5 ----------
  await tapText(page, '.key', '1');
  await tapText(page, '.key', '2');
  await tapText(page, '.key', '.');
  await tapText(page, '.key', '5');
  await sleep(300);
  let amountEl = await page.$('.record__amount');
  const amountText = amountEl ? (await amountEl.text()).trim() : '';
  check('键盘输入金额', amountText === '12.5', `显示 ${amountText}`);

  // 有内容后光标要跟到数字末尾（不能还赖在最左）
  const filledBox = await boxOf(await page.$('.record__amount'));
  const caretBox1 = await boxOf(await page.$('.record__amount-caret'));
  check(
    '光标随内容后移',
    !!(caretBox1 && filledBox && caretBox1.left >= filledBox.left + filledBox.width - 2),
    caretBox1 && filledBox
      ? `光标 x=${Math.round(caretBox1.left)}，文本右缘=${Math.round(filledBox.left + filledBox.width)}`
      : '取不到位置',
  );

  // 点进备注后金额上的光标必须收起：光标是自绘的，没有浏览器那样的焦点机制，
  // 留着它会出现两个插入点的暗示，用户分不清字会落到哪。这是本条的实证。
  const noteInput = await page.$('.record__note-input');
  check('备注输入框存在', Boolean(noteInput));
  if (noteInput) {
    await noteInput.tap();
    await sleep(600);
    check('点进备注后金额光标收起', (await page.$$('.record__amount-caret')).length === 0);
    await (await page.$('.record__amount-box')).tap();
    await sleep(600);
    check('点回金额区后光标恢复', (await page.$$('.record__amount-caret')).length === 1);

    // 「继续输入」也是与金额有关的入口：收起键盘再展开后光标必须回来。
    // 只按 keypadOpen 判断会漏这里 —— 键盘开了却看不到插入点，等于没说从哪下手。
    await (await page.$('.keypad__handle')).tap();
    await sleep(600);
    check('收起键盘后出现「继续输入」', Boolean(await page.$('.keypad-reopen')));
    await (await page.$('.keypad-reopen')).tap();
    await sleep(600);
    check(
      '点「继续输入」后键盘与光标都回来',
      (await page.$$('.keypad')).length === 1 && (await page.$$('.record__amount-caret')).length === 1,
    );

    // 1.1.8 行为变更：点进备注不再只是灭光标，数字键盘也一并收起。
    // 原实现只灭光标、键盘不动，真机上自绘键盘占着下半屏，系统键盘再弹上来，
    // 备注框被挤在两个键盘中间看不见 —— 老板实机反馈的就是这个。
    const note2 = await page.$('.record__note-input');
    if (note2) await note2.tap();
    await sleep(700);
    check('点进备注后数字键盘自动收起', (await page.$$('.keypad')).length === 0);
    check('自动收起后同样出现「继续输入」', Boolean(await page.$('.keypad-reopen')));

    // 1.1.9：收起键盘时也必须能直接保存。原实现里「确定」长在 Keypad 内部，
    // 点备注自动收键盘后保存入口跟着消失，用户得先把键盘唤回来才能提交。
    const footConfirm = await page.$('.keypad-foot__confirm');
    const footText = footConfirm ? (await footConfirm.text()).trim() : '';
    check('收起键盘后底部出现「确定」', Boolean(footConfirm) && footText === '确定', footText || '不存在');
    // 1.1.9 起高亮条件与 save() 的前置校验对齐：金额和分类缺一不可。
    // 此刻只有金额、没有分类，所以应当是禁用态 —— 亮着会给人「已经能存了」的错觉。
    const footCls = footConfirm ? String(await footConfirm.attribute('class')) : '';
    check(
      '只有金额没有分类时「确定」为禁用态',
      footCls.includes('keypad-foot__confirm--idle'),
      footCls || '取不到 class',
    );
  }

  // ---------- 4. 选分类（多选：同一一级下勾两个子分类） ----------
  // 先把键盘叫回来，这样「点分类会收起键盘」才是被真实验证的行为，
  // 而不是靠上一步（点备注）遗留的收起态蒙混过去。
  const amountBox = await page.$('.record__amount-box');
  if (amountBox) await amountBox.tap();
  await sleep(700);
  check('点金额区后键盘展开', (await page.$$('.keypad')).length === 1);

  const fieldsNow = await page.$$('.record__field');
  await fieldsNow[0].tap();
  await sleep(700);
  // 1.1.9：面板从底部盖上来、关掉后键盘又冒出来，看着像自己弹的；
  // 而且选分类不改金额，键盘留着只是占位。所以打开面板一律先离开金额输入。
  check('点分类时数字键盘自动收起', (await page.$$('.keypad')).length === 0);
  const roots = await page.$$('.cat-item');
  check('分类弹层打开', roots.length > 0, `根分类 ${roots.length} 个`);
  const doneBtn0 = await page.$('.sheet__foot .btn');
  check('分类弹层底部有「完成」按钮', Boolean(doneBtn0), doneBtn0 ? (await doneBtn0.text()).trim() : '无');
  let multiPicked = 0;
  if (roots.length) {
    await roots[0].tap();
    await sleep(400);
    const subs = await page.$$('.cat-sub');
    if (subs.length) {
      await subs[0].tap();
      await sleep(400);
      multiPicked = 1;
      if (subs.length > 1) {
        // 同一个一级分类下再勾一个：应该累加，而不是替换
        await subs[1].tap();
        await sleep(400);
        multiPicked = 2;
      }
    }
  }
  const fieldValues = await page.$$('.record__field-value');
  const catName = fieldValues[0] ? (await fieldValues[0].text()).trim() : '';
  check('分类已选中', catName !== '选择分类' && catName !== '', catName);

  // 金额与分类齐了，「确定」应当亮起来。
  // 此刻分类面板还开着，底部条在遮罩下面，但 DOM 里的 class 已经更新，读得到。
  const footAfterCat = await page.$('.keypad-foot__confirm');
  const footClsAfter = footAfterCat ? String(await footAfterCat.attribute('class')) : '';
  check(
    '金额与分类齐备后「确定」恢复主色',
    !footClsAfter.includes('keypad-foot__confirm--idle'),
    footClsAfter || '取不到 class',
  );
  check(
    '同根多选会在分类名后标 +N',
    multiPicked === 2 ? /\+1$/.test(catName.replace(/\s/g, '')) || catName.includes('+1') : true,
    `${catName}（勾了 ${multiPicked} 个）`,
  );

  // 跨一级分类：换到别的根再勾，之前那个根的选择必须被整组替换（一级只能一个）
  if (roots.length > 1) {
    await roots[1].tap();
    await sleep(400);
    const otherSubs = await page.$$('.cat-sub');
    if (otherSubs.length) {
      await otherSubs[0].tap();
      await sleep(400);
      const afterSwitch = await page.$$('.record__field-value');
      const txt = afterSwitch[0] ? (await afterSwitch[0].text()).trim() : '';
      check('换一级分类会替换掉旧选择', !txt.includes('+'), txt);
      // 换回原根，重新勾回两个，后面的保存断言依赖这个状态
      await roots[0].tap();
      await sleep(400);
      const backSubs = await page.$$('.cat-sub');
      if (backSubs.length) {
        await backSubs[0].tap();
        await sleep(350);
        if (backSubs.length > 1) {
          await backSubs[1].tap();
          await sleep(350);
        }
      }
    }
  }

  // 点「完成」收尾。多选改造后点分类不再自动关弹层，
  // 少了这一步后续点保存会被弹层挡住（真机上表现为「保存没反应」）。
  const doneBtn = await page.$('.sheet__foot .btn');
  if (doneBtn) {
    await doneBtn.tap();
    await sleep(500);
  }
  const sheetGone = (await page.$$('.cat-item')).length === 0;
  check('点「完成」收起分类弹层', sheetGone);

  // ---------- 5. 保存 ----------
  const saveBtn = await page.$('.record__save');
  await saveBtn.tap();
  await sleep(1500);
  page = await mp.currentPage();
  check('保存后自动返回', page.path.includes('pages/home/index'), page.path);

  // ---------- 6. 数据落地 ----------
  const after = await mp.evaluate(() => {
    const s = globalThis.__ledgerStore.getState();
    const book = s.data.books[0];
    const txs = s.data.txs.filter((t) => t.bookId === book.id);
    // addTx 是插在数组头部，按 createdAt 取最新才可靠
    const last = [...txs].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    return {
      count: txs.length,
      total: txs.filter((t) => t.type === 'expense').reduce((a, b) => a + b.amount, 0),
      last: last
        ? {
            amount: last.amount,
            categoryId: last.categoryId,
            catIds: last.categoryIds ?? null,
          }
        : null,
    };
  });
  check('流水条数 +1', after.count === before.count + 1, `${before.count} → ${after.count}`);
  check('新增金额为 1250 分', after.last && after.last.amount === 1250, JSON.stringify(after.last));
  check(
    '多选的分类都写进 categoryIds',
    Boolean(after.last && after.last.catIds && after.last.catIds.length === 2),
    JSON.stringify(after.last && after.last.catIds),
  );
  check(
    '主分类就是 categoryIds 的第一个',
    Boolean(after.last && after.last.catIds && after.last.catIds[0] === after.last.categoryId),
    `${after.last && after.last.categoryId}`,
  );

  // 首页上的本月支出是否跟着变（读 DOM，验证的是渲染而不只是内存）
  await sleep(600);
  const statValues = await page.$$('.home-stat__value');
  const expenseText = statValues.length ? (await statValues[0].text()).trim() : '';
  const expected = (Number(expenseBeforeText.replace(/[^\d.-]/g, '')) + 12.5).toFixed(2);
  // 金额过千后首页会带千分位（`2,619.56`），比较前两边都得清掉逗号，
  // 否则「数字其实对、只差一个逗号」会被报成失败。
  check(
    '首页本月支出已刷新',
    expenseText.replace(/[,\s]/g, '') === expected,
    `页面 ${expenseText} / 期望 ${expected}`,
  );

  // 首页「最近流水」的时间戳要能看出是哪一天：刚记的这笔必须是「今天 HH:mm」。
  // 只写 HH:mm 的话，跨天的几条记录全长得一样（老板 2026-11-06 反馈）。
  const homeStamps = await page.$$('.tx-row__time');
  const stampTexts = [];
  for (const el of homeStamps) stampTexts.push((await el.text()).trim());
  check(
    '首页最近流水时间戳带日期',
    stampTexts.length > 0 &&
      stampTexts.every((t) => /^(今天|昨天|\d{2}-\d{2}|\d{4}-\d{2}-\d{2}) \d{2}:\d{2}$/.test(t)),
    stampTexts.slice(0, 3).join(' / '),
  );
  check(
    '刚记的这一笔显示为「今天」',
    stampTexts.some((t) => /^今天 \d{2}:\d{2}$/.test(t)),
    stampTexts[0] ?? '无行',
  );

  // 多选分类在流水行上只留一个「+N」提示，且金额不重复计算
  // —— 上面那条「本月支出 = 原值 + 12.5」本身就是重复计数的守门员：
  // 若 2 个分类各算一次 12.5，支出会变成 +25，那条会立刻红。
  const extraEls = await page.$$('.tx-row__extra');
  check('流水行标出附加分类数', extraEls.length > 0, `+N 标记 ${extraEls.length} 个`);

  // ---------- 7. 多笔合计：大号位显示合计，小字位显示算式 ----------
  // 原来大号位是「刚敲的操作数」，第一个数藏在下面小字里，用户看不到总数。
  await sleep(800);
  await mp.navigateTo('/pages/record/index');
  await sleep(1200);
  page = await mp.currentPage();
  // 1.2.0：进来默认收起键盘，先点金额区把它展开
  const amountBox2 = await page.$('.record__amount-box');
  if (amountBox2) await amountBox2.tap();
  await sleep(600);
  const tapSeq = async (seq) => {
    for (const ch of seq) {
      await tapText(page, '.key', ch);
      await sleep(120);
    }
  };
  await tapSeq('12.5');
  await tapSeq('+');
  await sleep(200);
  let amtEl = await page.$('.record__amount');
  let hintEl = await page.$('.record__hint');
  const afterOp = amtEl ? (await amtEl.text()).trim() : '';
  const afterOpHint = hintEl ? (await hintEl.text()).trim() : '';
  check('按 + 后大号位停在第一个数', afterOp === '12.50', afterOp);
  check('按 + 后算式只有左操作数', afterOpHint === '12.50 +', afterOpHint);

  await tapSeq('3.2');
  await sleep(200);
  amtEl = await page.$('.record__amount');
  hintEl = await page.$('.record__hint');
  const sumText = amtEl ? (await amtEl.text()).trim() : '';
  const sumHint = hintEl ? (await hintEl.text()).trim() : '';
  check('输入第二个数时大号位显示合计', sumText === '15.70', `显示 ${sumText}`);
  check('算式行写出完整算式', sumHint === '12.50 + 3.20 =', sumHint);

  // 减法要能显示负数合计（保存按钮此时不可用，这里只断言数字）
  await tapSeq('-');
  await tapSeq('20');
  await sleep(200);
  amtEl = await page.$('.record__amount');
  const minusText = amtEl ? (await amtEl.text()).trim() : '';
  check('减法合计可为负', minusText === '-4.30', `显示 ${minusText}`);

  // ---------- 截图 ----------
  try {
    const shot = path.join(outDir, 'record-flow-home.png');
    await mp.screenshot({ path: shot });
    console.log(`\n截图: ${shot}`);
  } catch (e) {
    console.log('截图失败（不影响结论）:', e.message);
  }

  await mp.disconnect();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})().catch((err) => {
  console.error('失败:', err && err.message ? err.message : err);
  process.exit(1);
});
