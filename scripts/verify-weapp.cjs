/**
 * 冷启动冒烟：验证「装到手机上打开就能用」这件事本身。
 *
 * 历史：这个脚本原先断言的是 pages/index/index 工具链探针页。该页源码已于
 * 2026-11-18 清理时删除，继续断言只会得到「页面不存在」，所以改成验证首页。
 *
 * 它和其它 18 套脚本的分工：那 18 套验具体功能，这一套只验最底线的——
 * 应用能起来、首页渲染出内容、没有白屏。功能全绿但首页白屏是完全可能的
 * （样式丢失、启动期异常、分包加载失败），所以这道闸不能省。
 */
const automator = require('miniprogram-automator');
const path = require('path');
const fs = require('fs');

const PORT = process.env.AUTO_PORT || '9420';

let pass = 0;
let fail = 0;
const failures = [];

function check(label, ok, detail) {
  if (ok) {
    pass++;
    console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail++;
    failures.push(label);
    console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const withTimeout = (p, ms, label) =>
  Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时 ${ms}ms`)), ms)),
  ]);

(async () => {
  const outDir = path.join(__dirname, '..', 'preview');
  fs.mkdirSync(outDir, { recursive: true });

  const mp = await automator.connect({ wsEndpoint: `ws://127.0.0.1:${PORT}` });
  console.log('已连接');

  console.log('\n--- 冷启动 ---');
  await mp.reLaunch('/pages/home/index');
  await new Promise((r) => setTimeout(r, 2000));

  const page = await mp.currentPage();
  check('启动后停在首页', page.path === 'pages/home/index', page.path);

  // 1.1.9 起首页顶部没有 hero 区了（月份标题行与净资产大数字都去掉），
  // 改用「本月三指标」验证主内容已渲染 —— 它是首页最核心、且一定存在的区块。
  const statRow = await page.$('.home-stat-row');
  check('首页主内容渲染出来（未白屏）', Boolean(statRow));

  const statValues = await page.$$('.home-stat__value');
  const firstStat = statValues.length ? (await statValues[0].text()).trim() : '';
  check('本月支出有内容', firstStat.length > 0, firstStat || '未找到 .home-stat__value');

  const labels = await page.$$('.home-stat__label');
  const labelTexts = [];
  for (const item of labels) labelTexts.push((await item.text()).trim());
  const joined = labelTexts.join('/');
  check('三个统计项齐全', joined.includes('本月支出') && joined.includes('本月收入') && joined.includes('本月结余'), joined);

  const quickCells = await page.$$('.quick-cell');
  check('快捷入口已渲染', quickCells.length >= 3, `${quickCells.length} 个`);

  const sysInfo = await mp.systemInfo();
  check('模拟器信息可读', Boolean(sysInfo.platform), `${sysInfo.platform} ${sysInfo.windowWidth}x${sysInfo.windowHeight}`);

  // 首页「最近流水」的时间戳必须带日期。只写 HH:mm 时，跨天的几条记录分不清是哪天
  // （老板 2026-11-06 反馈）。空数据时没有行可验，跳过不判失败。
  const homeStamps = await page.$$('.tx-row__time');
  if (homeStamps.length) {
    const stampTexts = [];
    for (const el of homeStamps) stampTexts.push((await el.text()).trim());
    check(
      '最近流水时间戳带日期',
      stampTexts.every((t) => /^(今天|昨天|\d{2}-\d{2}|\d{4}-\d{2}-\d{2}) \d{2}:\d{2}$/.test(t)),
      stampTexts.slice(0, 3).join(' / '),
    );
  } else {
    console.log('  · 首页暂无流水行，跳过时间戳格式校验');
  }

  // 三处列表的时间戳口径各不同，靠传参区分而不是各写一份组件：
  // 首页跨天混排要相对日期、统计页明细要 MM-DD、流水页按日分组只需时间。
  const readSrc = (...p) => fs.readFileSync(path.join(__dirname, '..', 'src', ...p), 'utf8');
  check('首页最近流水用相对日期', /stampStyle='relative'/.test(readSrc('pages', 'home', 'index.tsx')));
  check('统计页明细用 MM-DD 前缀', /stampStyle='date'/.test(readSrc('pages', 'stats', 'index.tsx')));
  check(
    '流水页不传 stampStyle（日期已在日分组标题上）',
    !/stampStyle/.test(readSrc('pages', 'ledger', 'index.tsx')),
  );

  // 更新提示（1.1.6）：逻辑在 src/utils/update.ts。
  // 三条守卫 —— ①必须接 applyUpdate；②applyUpdate 之前必须先 flushPersist，
  // 否则重启会丢掉防抖窗口里那一笔；③记账页与弹层期间必须延后，
  // 记账表单全在组件 useState 里，重启等于整笔白填。
  const upSrc = readSrc('utils', 'update.ts');
  check(
    '已接入更新管理器',
    /getUpdateManager/.test(upSrc) && /applyUpdate\(\)/.test(upSrc),
  );
  const flushIdx = upSrc.indexOf('flushPersist()');
  const applyIdx = upSrc.lastIndexOf('applyUpdate()');
  check(
    '重启前先落盘（flushPersist 在 applyUpdate 之前）',
    flushIdx > -1 && applyIdx > -1 && flushIdx < applyIdx,
    `flush@${flushIdx} apply@${applyIdx}`,
  );
  // 判据已抽到 promptGate.ts，与备份提醒共用一套，update.ts 只剩引用。
  // 断言必须跟着走：只查 update.ts 会误判成「守卫丢了」，
  // 只查 promptGate 又会漏掉「没人引用它」这种静默失效。
  const gateSrc = readSrc('utils', 'promptGate.ts');
  check(
    '记账页与弹层期间延后提示',
    /FORM_ROUTES = \['pages\/record\/index'\]/.test(gateSrc) &&
      /sheetDepth\s*>\s*0/.test(gateSrc) &&
      /from '@\/utils\/promptGate'/.test(upSrc),
    '判据在 promptGate.ts，update.ts 必须引用',
  );
  const tabs = ['home', 'ledger', 'stats', 'settings'];
  const noFlush = tabs.filter(
    (t) => !/flushPendingUpdatePrompt\(\)/.test(readSrc('pages', t, 'index.tsx')),
  );
  check(
    '四个 tab 页都会补弹被打断的提示',
    noFlush.length === 0,
    noFlush.length ? `缺 ${noFlush.join('、')}` : 'all',
  );

  // tab 页在 app.config 里声明为 tabBar 页面，对它们调 navigateTo 会直接失败，
  // 用户看到的是「页面跳转失败，请重试」。2026-11-18 实测踩到：首页「查看全部」
  // 就是 navigate({ name: 'ledger' })，而 router 里早已写好 replaceTo(switchTab)
  // 却从来没被调用过。所以扫一遍全仓页面，防止以后又有人用 navigate 跳 tab。
  const TAB_ROUTES = ['home', 'ledger', 'stats', 'settings'];
  const pagesRoot = path.join(__dirname, '..', 'src', 'pages');
  const misuse = [];
  for (const dir of fs.readdirSync(pagesRoot)) {
    const file = path.join(pagesRoot, dir, 'index.tsx');
    if (!fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    for (const tab of TAB_ROUTES) {
      if (new RegExp(`navigate\\(\\{ name: '${tab}'`).test(src)) misuse.push(`${dir}→${tab}`);
    }
  }
  check('没有对 tab 页误用 navigateTo', misuse.length === 0, misuse.join('、') || 'clean');

  // 运行态核对：getCurrentPages() 的 route 是否带前导斜杠，静态检查看不出来，
  // 猜错会让「记账页不弹」静默失效 —— 那种 bug 不会报错，只会在用户填到一半时
  // 突然重启。这两条是这条策略唯一的实证。
  const canHome = await mp.evaluate(() => globalThis.__ledgerUpdate.canPromptNow());
  check('首页可以弹更新提示', canHome === true, String(canHome));
  await mp.navigateTo('/pages/record/index');
  await new Promise((r) => setTimeout(r, 1500));
  const recPage = await mp.currentPage();
  check('已进入记账页', recPage.path === 'pages/record/index', recPage.path);
  const canRecord = await mp.evaluate(() => globalThis.__ledgerUpdate.canPromptNow());
  check('记账页不弹更新提示（表单未提交）', canRecord === false, String(canRecord));
  await mp.navigateBack();
  await new Promise((r) => setTimeout(r, 800));

  // 目前只记录运行环境，并未真正断言「开发页未注册」——要断言得读编译后的
  // app.json（pages 数组），本脚本暂未做。开发页（pages/icons、pages/icon-test）
  // 是否被误注册，仍靠 app.config.ts 的注释 + 提审前人工核对。
  const registered = await mp.evaluate(() => {
    const cfg = wx.getAccountInfoSync().miniProgram;
    return { env: cfg.envVersion };
  });
  check('运行环境非 release（验收钩子可用）', registered.env !== 'release', registered.env);

  const shotPath = path.join(outDir, 'weapp-home.png');
  try {
    await withTimeout(mp.screenshot({ path: shotPath }), 45000, 'screenshot');
    console.log(`  截图: ${shotPath} (${(fs.statSync(shotPath).size / 1024).toFixed(1)} KB)`);
  } catch (e) {
    console.log('  截图失败（不影响结论）:', e.message);
  }

  await mp.disconnect();

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  if (fail) {
    console.log('失败项：' + failures.join('、'));
    process.exit(1);
  }
})().catch((err) => {
  console.error('失败:', err && err.message ? err.message : err);
  process.exit(1);
});
