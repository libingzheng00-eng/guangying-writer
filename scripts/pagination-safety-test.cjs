/** 只使用合成行高与正文，验证分页不丢行、提示预算、场次不孤悬。无需 Electron。 */
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');

(async () => {
  const root = path.resolve(__dirname, '..');
  const bundle = await esbuild.build({
    stdin: {
      contents: 'export { paginateMeasured } from "./src/hooks/PaginationProvider"; export { createProject } from "./src/model/project";',
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent',
  });
  const runtime = new Module(path.join(root, 'pagination-safety-runtime.cjs'));
  runtime.filename = path.join(root, 'pagination-safety-runtime.cjs');
  runtime.paths = module.paths;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } });
  runtime._compile(bundle.outputFiles[0].text, runtime.filename);
  const { paginateMeasured, createProject } = runtime.exports;
  let scenarios = 0;
  const run = (typesAndLines, { capacity = 10, margin = 1, showContd = true, moreText = '（更多）' } = {}) => {
    const project = createProject();
    project.titlePage.show = false;
    project.settings.showContd = showContd;
    project.settings.moreText = moreText;
    Object.values(project.settings.indent).forEach((format) => { format.spaceBefore = margin; });
    project.revisions = [{ id: 'revision-test', color: '#ffeecc' }];
    project.elements = typesAndLines.map(([type], i) => ({ id: `element-${i}`, type, text: type === 'character' ? '测试角色' : `合成段落 ${i}`, rev: 'revision-test' }));
    const heights = new Map(typesAndLines.map(([, lines], i) => [`s:element-${i}`, lines * 20]));
    const before = JSON.stringify(project);
    const result = paginateMeasured(project, heights, { lineHeightPx: 20, contentHeightPx: capacity * 20, contentWidthPx: 600 });
    assert.equal(JSON.stringify(project), before, '分页不可写回正文或卡片');
    typesAndLines.forEach(([, count], i) => {
      const chunks = result.pages.flatMap((page) => page.items).filter((chunk) => chunk.elements[0].id === `element-${i}`);
      let consumed = 0;
      for (const chunk of chunks) {
        assert.equal(chunk.skipLines, consumed, '跨页行号必须连续且不重复');
        assert.ok(chunk.lines > 0, '每次分页至少前进一行');
        consumed += chunk.lines;
      }
      assert.equal(consumed, count, '全部正文行必须保留');
      const firstPage = result.pages.findIndex((page) => page.items.some((chunk) => chunk.elements[0].id === `element-${i}`));
      assert.equal(result.pageOf[`element-${i}`], firstPage, '强制分页同样记录跳页映射');
      assert.ok(result.breaks.includes(i), '强制分页同样记录段落索引');
    });
    for (const page of result.pages) {
      const used = page.items.reduce((total, chunk) => total + (chunk.skipLines ? 0 : chunk.spaceBefore) + chunk.lines + (chunk.contd ? 1 : 0) + (chunk.more ? 1 : 0), 0);
      assert.ok(used <= Math.max(1, capacity) + 1e-6, `页高预算溢出: ${used} > ${capacity}`);
      assert.equal(page.revColor, 'revision-test', '所有修订正文分页均保留修订标记');
    }
    scenarios += 1;
    return result;
  };

  const longDialogue = run([['character', 1], ['dialogue', 700]]);
  assert.ok(longDialogue.pages.length > 40, '超长段落不得被 40 次循环上限截断');
  const dialogueChunks = longDialogue.pages.flatMap((page) => page.items).filter((chunk) => chunk.elements[0].type === 'dialogue');
  assert.ok(dialogueChunks.slice(0, -1).every((chunk) => chunk.more), '所有中间对白页都有 MORE');
  assert.ok(dialogueChunks.slice(1).every((chunk) => chunk.contd === '测试角色（续）'), '所有续页包括中间页都有正确 CONT’D');
  assert.equal(dialogueChunks.at(-1).more, false, '最后一页不再出现 MORE');
  run([['action', 2700]]);
  run([['scene_heading', 80], ['action', 3]]);
  const noLabels = run([['character', 1], ['dialogue', 50]], { showContd: false, moreText: '' });
  assert.ok(noLabels.pages.flatMap((page) => page.items).every((chunk) => !chunk.more && !chunk.contd));
  const kept = run([['action', 5], ['scene_heading', 1], ['action', 4]]);
  assert.equal(kept.pageOf['element-1'], kept.pageOf['element-2'], '场次标题预算包括下段留白及至少两行正文');
  assert.equal(kept.pageOf['element-1'], 1, '放不下跟随内容时整个场次标题移到新页');
  const keptCharacter = run([['action', 3], ['scene_heading', 1], ['character', 1], ['dialogue', 4]]);
  assert.equal(keptCharacter.pageOf['element-1'], keptCharacter.pageOf['element-3'], '人物跟随约束不能再次拆散场次标题');
  const keptWithMore = run([['action', 2], ['scene_heading', 1], ['character', 1], ['dialogue', 4]]);
  assert.equal(keptWithMore.pageOf['element-1'], keptWithMore.pageOf['element-3'], '场次跟随预算也计入对白 MORE 提示');

  // 短对白不得串联为整批 keep-with-next：一页剩余空间应继续容纳完整的说话单元。
  const shortPairs = Array.from({ length: 4 }, () => [['character', 1], ['dialogue', 1]]).flat();
  const shortConversation = run([['action', 9], ...shortPairs], { capacity: 20, margin: 0 });
  assert.equal(shortConversation.pages.length, 1, '完整短对白能放下时不得提前分页');
  const crowdedConversation = run([['action', 9], ...shortPairs], { capacity: 20, margin: 1 });
  assert.equal(crowdedConversation.pageOf['element-1'], 0, '第一页有空位必须放入第一组短对白');
  assert.equal(crowdedConversation.pageOf['element-3'], 0, '不能将后续短对白整批推到第二页');
  assert.equal(crowdedConversation.pageOf['element-5'], 1, '只在容不下下一完整单元时换页');
  for (let i = 1; i < 9; i += 2) {
    assert.equal(crowdedConversation.pageOf[`element-${i}`], crowdedConversation.pageOf[`element-${i + 1}`], '每组人物和一行对白仍在同一页');
  }
  const parentheticalConversation = run([
    ['action', 8], ['character', 1], ['parenthetical', 1], ['dialogue', 1],
    ['character', 1], ['dialogue', 1], ['character', 1], ['dialogue', 1],
  ], { capacity: 20, margin: 1 });
  assert.equal(parentheticalConversation.pageOf['element-1'], 0);
  assert.equal(parentheticalConversation.pageOf['element-3'], 0, '人物、括号和短对白保持同页，不绑定下一人物');

  const dualProject = createProject();
  dualProject.titlePage.show = false;
  dualProject.elements = [
    { id: 'dual-scene', type: 'scene_heading', text: '内景 合成测试 日' },
    { id: 'dual-left', type: 'dialogue', text: '合成左列', dual: 'left', dualGroup: 'test' },
    { id: 'dual-right', type: 'dialogue', text: '合成右列', dual: 'right', dualGroup: 'test' },
  ];
  const dualResult = paginateMeasured(dualProject, new Map([['s:dual-scene', 20], ['d:test', 1800]]), { lineHeightPx: 20, contentHeightPx: 200, contentWidthPx: 600 });
  assert.ok(dualResult.pages[0].items.some((chunk) => chunk.kind === 'dual'), '长双列不得将场次标题独留上一页');
  const dualChunks = dualResult.pages.flatMap((page) => page.items).filter((chunk) => chunk.kind === 'dual');
  let dualConsumed = 0;
  for (const chunk of dualChunks) {
    assert.equal(chunk.skipLines, dualConsumed, '双列续页必须连续且不重复');
    dualConsumed += chunk.lines;
  }
  assert.equal(dualConsumed, 90, '双列所有行均须保留');
  scenarios += 1;

  /* ------------------------------ 双列换页 ------------------------------ */

  // 合成双列：每栏一串 [类型, 行数]，按段前空行依次往下排，就是真实版面量到的位置。单独一段写成 [类型, 行数]。
  const pageOfDual = (items, { capacity = 36, before = {}, change = () => {} } = {}) => {
    const project = createProject();
    project.titlePage.show = false;
    const spaceBefore = (type) => before[type] ?? (type === 'dialogue' || type === 'parenthetical' ? 0 : 1);
    for (const type of Object.keys(project.settings.indent)) project.settings.indent[type].spaceBefore = spaceBefore(type);
    const heights = new Map(), columns = new Map();
    project.elements = items.flatMap((item, index) => {
      if (Array.isArray(item)) {
        heights.set(`s:p${index}`, item[1] * 20);
        return [{ id: `p${index}`, type: item[0], text: `合成段落 ${index}` }];
      }
      const sides = ['left', 'right'].map((dual) => {
        let bottom = 0;
        return item[dual].map(([type, lines], i) => {
          const top = bottom + spaceBefore(type);
          bottom = top + lines;
          return { element: { id: `p${index}-${dual}-${i}`, type, text: `合成 ${dual} ${i}`, dual, dualGroup: `g${index}` }, top, lines };
        });
      });
      columns.set(`d:g${index}`, sides);
      heights.set(`d:g${index}`, Math.max(...sides.flat().map((block) => block.top + block.lines)) * 20);
      return sides.flat().map((block) => block.element);
    });
    change(project);
    const saved = JSON.stringify(project);
    const result = paginateMeasured(project, heights, { lineHeightPx: 20, contentHeightPx: capacity * 20, contentWidthPx: 600 }, columns);
    assert.equal(JSON.stringify(project), saved, '分页不可写回正文');
    const blank = result.pages.map((page) => capacity - page.items.reduce((sum, piece) => sum + (piece.skipLines ? 0 : piece.spaceBefore) + piece.lines + (piece.contd ? 1 : 0) + (piece.more ? 1 : 0), 0));
    assert.ok(blank.every((lines) => lines > -1e-6), `页高预算溢出：${blank}`);
    // 逐组核对：两栏各自一行不少、一行不重，翻过页左右仍然对齐；断开的地方都读得下去。
    for (const [key, sides] of columns) {
      const pieces = result.pages.flatMap((page, index) => page.items.filter((piece) => piece.key.startsWith(`${key}#`)).map((piece) => ({ ...piece, page: index })));
      const ends = sides.map((blocks) => Math.max(0, ...blocks.map((block) => block.top + block.lines)));
      const windowsOf = (piece) => piece.columns ?? ends.map((to) => ({ from: 0, to }));
      let done = [0, 0];
      let resume = 0;
      for (const piece of pieces) {
        const windows = windowsOf(piece);
        assert.deepEqual(windows.map((window) => window.from), done, '两栏各自从上一页断开的地方接着排，不漏也不重');
        assert.ok(Math.abs(piece.skipLines - resume) < 1e-6, '下一页从先断的那一栏接着排，原来并排的两行仍然并排');
        done = windows.map((window) => window.to);
        assert.ok(Math.abs(piece.skipLines + piece.lines - Math.max(...done)) < 1e-6, '占的行数就是露得更低的那一栏');
        resume = Math.min(...done.filter((line, side) => line < ends[side] - 1e-6));
        sides.forEach((blocks, side) => {
          const { from, to } = windows[side];
          const rest = blocks.find((block) => block.top + block.lines > to + 1e-6);
          if (!rest) return; // 这一栏已经写完
          const shown = blocks.filter((block) => block.top < to - 1e-6 && block.top + block.lines > from + 1e-6);
          assert.ok(shown.length, '还没写完的一栏，这一页要露出字来');
          if (shown.at(-1) !== rest) assert.ok(!['character', 'parenthetical', 'scene_heading', 'act', 'shot'].includes(shown.at(-1).element.type), `${shown.at(-1).element.type} 不能单独留在页底`);
          else {
            const into = to - rest.top;
            assert.ok(Math.abs(into - Math.round(into)) < 1e-6, '不能把一行字切成两半');
            assert.ok(to - Math.max(from, rest.top) > 2 - 1e-6 && rest.top + rest.lines - to > 2 - 1e-6, '一段话从中间断开，两页各至少两行');
          }
        });
      }
      assert.equal(resume, Infinity, '双列所有行均须保留');
      sides.forEach((blocks, side) => blocks.forEach((block) => {
        const first = pieces.find((piece) => windowsOf(piece)[side].to > block.top + 1e-6);
        assert.equal(result.pageOf[block.element.id], first.page, '每一段的页码是它第一行所在的页，不是整组开头那一页');
      }));
    }
    result.pages.slice(0, -1).forEach((page, index) => {
      const last = page.items.at(-1);
      if (last.kind === 'single' && last.elements[0].type === 'scene_heading') assert.ok(!result.pages[index + 1].items[0].key.startsWith('d:'), '场次标题不能和后面的双列分在两页');
    });
    scenarios += 1;
    return { ...result, blank };
  };
  const speech = (lines) => [['character', 1], ['dialogue', lines]];
  const pageCount = (outcome) => outcome.pages.length;

  // 用户报告（2026-12-29）：分屏那场每页底部空着两三成。四个原因逐个守住。
  const nine = { left: [...speech(2), ...speech(3)], right: [['action', 8]] };
  assert.equal(pageCount(pageOfDual([nine, nine, nine, nine])), 1, '段前空行已经在双列量到的高度里，不能再算一遍：四组各 9 行正好放满 36 行');
  assert.deepEqual(pageOfDual([nine, nine, nine, nine, nine]).blank.slice(0, 1), [0], '一组双列本身是完整的，不必再给下一组预留几行');
  const splitScreen = Array.from({ length: 24 }, (_, i) => ({
    left: Array.from({ length: 1 + i % 3 }, (__, n) => speech(1 + (i + n) % 3)).flat(),
    right: [['action', 2 + (i * 5) % 7], ...(i % 2 ? speech(1 + i % 2) : [])],
  }));
  const screen = pageOfDual([['scene_heading', 1], ...splitScreen]);
  assert.ok(Math.max(...screen.blank.slice(0, -1)) <= 4, `分屏页底不能空出一大块，实际各页空：${screen.blank}`);
  const tall = { left: Array.from({ length: 5 }, () => speech(3)).flat(), right: [['action', 9], ['action', 12], ...speech(2)] };
  const tallRows = pageOfDual([['action', 11], tall, tall, tall]);
  assert.ok(Math.max(...tallRows.blank.slice(0, -1)) <= 4, `高的双列放不下时接着排到下一页，不整组挪走，实际各页空：${tallRows.blank}`);

  // 能不拆就不拆：同时说的短对白挪到下一页，页底只空出它那几行。
  const chorus = pageOfDual([['action', 30], { left: speech(3), right: speech(4) }]);
  assert.deepEqual([pageCount(chorus), chorus.blank[0], chorus.pages[1].items.length], [2, 5, 1], '同时说的短对白不拆开');
  const three = pageOfDual([['action', 32], { left: [...speech(1), ...speech(5)], right: [['action', 1], ['action', 9]] }]);
  assert.deepEqual([three.blank[0], three.pages[1].items[0].skipLines], [3, 0], '页底只差三行时整组挪走，不为三行拆开一组');
  const monologues = pageOfDual([['action', 14], { left: speech(24), right: speech(28) }]);
  assert.deepEqual([pageCount(monologues), monologues.blank[0]], [2, 0], '长对白整组挪走会空出半页，这时才从话中间断开');
  const between = pageOfDual([['action', 18], { left: [...speech(5), ...speech(9)], right: [['action', 6], ['action', 12]] }]);
  assert.deepEqual([between.pages[0].items[1].columns.map((column) => column.to), between.blank[0]], [[16, 16], 1], '放得下 17 行，但那样左栏只剩一行翻过去，所以往上收一行；右栏跟着断在同一行');

  const pause = pageOfDual([['action', 26], { left: [...speech(3), ...speech(8)], right: [['action', 4], ['action', 9]] }]);
  assert.deepEqual([pause.pages[1].items[0].skipLines, pause.blank[0]], [6, 3], '往上三行就是两段之间，不从话中间断开');
  const angle = pageOfDual([['action', 23], { left: [['action', 9], ['shot', 1], ['action', 9]], right: [['action', 20]] }]);
  assert.deepEqual([angle.pages[0].items[1].columns.map((column) => column.to), angle.blank[0]], [[11, 11], 1], '栏里的镜头行也要带着后文，不能单独留在页底');
  const late = pageOfDual([['general', 29], { left: [...speech(1), ...speech(1), ...speech(6)], right: [['action', 9]] }], { before: { action: 6 } });
  assert.equal(late.pages[1].items[0].skipLines, 0, '右栏一行都还没露出来，不能只留左栏在页底');

  // 场次标题跟着双列走：双列在这一页放不出像样的一截，标题一起挪走。
  const stranded = pageOfDual([['action', 30], ['scene_heading', 1], { left: speech(6), right: speech(6) }]);
  assert.deepEqual([stranded.pageOf.p1, stranded.pageOf['p2-left-0']], [1, 1], '标题和双列同页');
  const opened = pageOfDual([['action', 20], ['scene_heading', 1], tall]);
  assert.deepEqual([opened.pageOf.p1, opened.pageOf['p2-left-0'], opened.blank[0] <= 4], [0, 0, true], '后面的双列能放出一截，标题就不必挪走');
  pageOfDual([['scene_heading', 1], { left: [['dialogue', 70]], right: speech(80) }]);

  // 两栏各断在自己读得下去的地方：先断的那一栏决定下一页从哪里接着排，写完的一栏不再占地方。
  const apart = pageOfDual([['action', 25], { left: [...speech(5), ['character', 1], ['parenthetical', 1], ['dialogue', 3]], right: [['character', 1], ['parenthetical', 1], ['dialogue', 1], ...speech(3)] }]);
  assert.deepEqual([apart.pages[1].items[0].skipLines, apart.pages[0].items[1].columns, apart.pages[1].items[0].columns],
    [8, [{ from: 0, to: 8 }, { from: 0, to: 9 }], [{ from: 8, to: 13 }, { from: 9, to: 9 }]], '同一行断不开时，左栏断在两段之间，右栏排完');
  const alone = pageOfDual([['action', 21], { left: [...speech(8), ...speech(8), ...speech(8)], right: [] }]);
  assert.deepEqual([pageCount(alone), alone.blank[0]], [2, 3], '只剩一栏有字，也照样接着排');

  // 段前空行带半行时，两栏的字对不齐：各自断在不切字的地方。
  const uneven = pageOfDual([['action', 14], { left: Array.from({ length: 6 }, () => speech(3)).flat(), right: Array.from({ length: 4 }, () => ['action', 5]) }], { before: { character: 1.5 } });
  assert.ok(uneven.pages.length === 2 && uneven.blank[0] <= 6, `半行空白时仍能接着排，实际各页空：${uneven.blank}`);
  const sliced = pageOfDual([['action', 14], { left: speech(30), right: [['action', 32]] }], { before: { character: 1.5 } });
  assert.deepEqual([sliced.pages[0].items[1].columns.map((column) => column.to), sliced.blank[0]], [[20.5, 21], 0], '两栏差半行，就各差半行断开，不把字切成两半');

  // 修订色只染改过的那一段所在的页；锁页后原来的起头段落仍各自另起一页，多出来的才是续页。
  const revised = pageOfDual([['action', 11], tall], { change: (project) => {
    project.revisions = [{ id: 'blue', color: '#cfe4ff' }];
    project.elements.at(-1).rev = 'blue';
  } });
  assert.deepEqual(revised.pages.map((page) => page.revColor), [null, 'blue'], '这一组跨两页，只有后一页改过');
  const lockedRows = pageOfDual([nine, nine, nine, nine], { change: (project) => {
    project.pageLock = { lockedAt: 1, pages: [{ id: 'p0-left-0', label: '1' }, { id: 'p2-left-0', label: '2' }] };
  } });
  assert.deepEqual(lockedRows.pages.map((page) => [page.label, page.items.length]), [['1', 2], ['2', 2]], '锁页以后按锁定的位置换页，不因新规则往前拉');

  // 随机双列：上面逐组的核对对任何组合都成立。
  let seed = 20261229;
  const random = (max) => { seed = (seed * 48271) % 2147483647; return seed % max; };
  for (let round = 0; round < 400; round += 1) {
    const capacity = 12 + random(40);
    const column = () => Array.from({ length: 1 + random(4) }, () => random(3) ? [['character', 1], ...(random(4) ? [] : [['parenthetical', 1]]), ['dialogue', 1 + random(9)]] : [...(random(4) ? [] : [['shot', 1]]), ['action', 1 + random(9)]]).flat();
    const items = Array.from({ length: 3 + random(8) }, () => random(5) ? { left: column(), right: column() } : random(2) ? ['action', 1 + random(6)] : ['scene_heading', 1]);
    pageOfDual(items, { capacity });
  }

  for (const capacity of [1, 2, 3, 4, 7, 10, 45]) {
    for (const margin of [0, 0.5, 1, 3, 20]) {
      for (const type of ['action', 'dialogue']) {
        run([[type, 131]], { capacity, margin });
      }
    }
  }
  console.log(`pagination safety: ${scenarios} scenarios passed (line continuity, bounds, metadata, continuation, keep-with-next)`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
