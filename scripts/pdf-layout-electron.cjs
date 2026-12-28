/** 真实导出回归：合成七场剧本，第五场旁放参考图和声音卡。全程独立用户目录。 */
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
const { createFixtureWindow } = require('./native-fixture-window.cjs');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const root = process.env.GUANGYING_TEST_ROOT || path.resolve(__dirname, '..');
const { renderPdf } = require(path.join(root, 'electron/pdf.js'));
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'guangying-pdf-layout-'));
app.setPath('userData', path.join(out, 'userData'));
const renderer = process.env.GUANGYING_TEST_RENDERER || path.join(root, 'dist-renderer/index.html');
let win, lastOptions, exporting = false;
const outputs = [];
const errors = [];
const pause = ms => new Promise(r => setTimeout(r, ms));
const run = js => win.webContents.executeJavaScript(js);
async function until(js) {
  for (let i=0;i<160;i++) { if (await run(js)) return; await pause(50); }
  throw new Error(`Timeout: ${js}`);
}
ipcMain.handle('app:recent', () => []);
ipcMain.handle('app:info', () => ({ version: 'test', platform: process.platform }));
ipcMain.handle('file:show', () => null);
ipcMain.handle('pdf:export', async (_event, opts) => {
  exporting = true;
  lastOptions = opts;
  try {
    const data = await renderPdf(win, opts);
    const file = path.join(out, opts.mode === 'creative' ? (outputs.length ? 'long-creative.pdf' : 'creative.pdf') : outputs.length < 2 ? 'print-a4.pdf' : outputs.length < 3 ? 'long-a4.pdf' : outputs.length < 4 ? 'dual-a4.pdf' : outputs.length < 5 ? 'short-a4.pdf' : 'bilingual-a4.pdf');
    fs.writeFileSync(file, data);
    outputs.push(file);
    return file;
  } catch(e) { errors.push(String(e)); throw e; }
  finally { exporting = false; }
});
const geometry = `(() => {
  const canvas=document.querySelector('.editor__scroll'), origin=canvas.getBoundingClientRect();
  const read=el=>{const r=el.getBoundingClientRect();return {x:r.x-origin.x,y:r.y-origin.y,width:r.width,height:r.height};};
  return {scene:read(document.querySelector('.script-flow [data-id="scene-5"]')), image:read(document.querySelector('.writing-material-card--image')), sound:read(document.querySelector('.writing-material-card:not(.writing-material-card--image)'))};
})()`;
app.whenReady().then(async () => {
  let proof;
  try {
    const image = 'data:image/png;base64,' + fs.readFileSync(path.join(root,'src/assets/typewriter-pointer.png')).toString('base64');
    const project = { id:'pdf-qa',name:'图文位置验收',createdAt:1,updatedAt:1,titlePage:{show:false},sceneMeta:[],boardLinks:[],acts:[],revisions:[],settings:{paper:'letter'},elements:[],beats:[
      {id:'qa-image',kind:'image',title:'第五场视角参考',text:'参考图应与第五场并列，不能出现在文末。',img:image,color:'#fff',x:860,y:100},
      {id:'qa-sound',kind:'sound',title:'第五场声音',text:'远处传来钟声。',color:'#fff',x:16,y:100},
    ]};
    for(let i=1;i<=7;i++) {
      project.elements.push({id:`scene-${i}`,type:'scene_heading',text:`内景 第${i}场测试地点 日`});
      project.elements.push({id:`action-${i}`,type:'action',text:`第${i}场正文。镜头越过窗边，停在桌面上。这里仅使用合成的测试文字。`.repeat(5)});
    }
    const loadProject = async () => {
      win = await createFixtureWindow({ out, renderer, project, theme: 'day', previous: win,
        preload: path.join(root, 'electron/preload.js') });
      await until('!!document.querySelector(".editor__scroll[data-ready=true]") && !!document.querySelector("[data-id=scene-5]")');
    };
    await loadProject();
    const fifth = await run(`(() => {const root=document.querySelector('.editor__scroll').getBoundingClientRect(); const s=document.querySelector('.script-flow [data-id="scene-5"]').getBoundingClientRect();return s.top-root.top;})()`);
    project.beats[0].y=fifth+20;
    project.beats[1].y=fifth+60;
    await loadProject();
    await run(`document.querySelector('.script-flow [data-id="scene-5"]').scrollIntoView({block:'center'});`);
    await pause(200);
    const before=await run(geometry);
    // 等待首次加载的兼容字段标准化写入完成，再建立不变性基线。
    await pause(1200);
    const savedBefore = await run("localStorage.getItem('guangying:autosave')");
    win.show();win.focus();
    await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    fs.writeFileSync(path.join(out,'before.png'),(await win.webContents.capturePage()).toPNG());
    win.webContents.send('menu:action','file:exportPdf');
    for(let i=0;i<400 && outputs.length<1 && !errors.length;i++) await pause(50);
    assert.equal(outputs.length,1,errors.join('\n') || '创作版导出失败');
    assert.equal(lastOptions.mode,'creative');
    proof = new BrowserWindow({width:1440,height:960,show:false,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}});
    await proof.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(lastOptions.html));
    const after=await proof.webContents.executeJavaScript(geometry);
    for(const item of ['scene','image','sound']) for(const key of ['x','y','width','height']) {
      assert.ok(Math.abs(before[item][key]-after[item][key])<1,`${item}.${key}: ${before[item][key]} -> ${after[item][key]}`);
    }
    console.log('PASS 第五场正文/参考图/声音卡的坐标与尺寸保持一致（误差小于1px）');
    assert.ok(!lastOptions.html.includes('创作素材附页'));
    console.log('PASS 创作版没有文末素材附页');
    // 纯文本从Letter工程发起，仍应走A4。
    win.webContents.send('menu:action','file:exportPrintPdf');
    for(let i=0;i<400 && outputs.length<2 && !errors.length;i++) await pause(50);
    assert.equal(outputs.length,2,errors.join('\n') || 'A4版导出失败');
    assert.equal(lastOptions.mode,'print');
    assert.deepEqual(lastOptions.pageSize,{width:210000,height:297000});
    await until('!!document.querySelector(".editor__scroll[data-ready=true]")');
    const afterExport=await run(geometry);
    assert.deepEqual(afterExport,before);
    assert.equal(await run("localStorage.getItem('guangying:autosave')"), savedBefore, '导出不能改写工程');
    console.log('PASS 两种导出均不改变原写作排版/卡片位置');
    fs.writeFileSync(path.join(out,'geometry.json'),JSON.stringify({before,after,outputs},null,2));
    // 长对白与长动作使用唯一逐行标记，供实际 PDF 全文提取核对，无真实剧本内容。
    const markers = Array.from({length:150}, (_,i)=>`DIALOGUE_${String(i+1).padStart(3,'0')}`);
    const actionMarkers = Array.from({length:100}, (_,i)=>`ACTION_${String(i+1).padStart(3,'0')}`);
    project.beats = [];
    project.elements = [
      {id:'scene-5',type:'scene_heading',text:'内景 长页合成测试 日'},
      {id:'long-character',type:'character',text:'测试角色'},
      {id:'long-dialogue',type:'dialogue',text:markers.join('<br>')},
      {id:'long-action',type:'action',text:actionMarkers.join('<br>')},
    ];
    await loadProject();
    win.webContents.send('menu:action','file:exportPrintPdf');
    for(let i=0;i<400 && outputs.length<3 && !errors.length;i++) await pause(50);
    assert.equal(outputs.length,3,errors.join('\n') || '长对白A4导出失败');
    fs.writeFileSync(path.join(out,'expected-lines.json'),JSON.stringify([...markers,...actionMarkers]));
    console.log('PASS 长对白/长动作实际PDF已生成，需提取逐行标记核对250行完整性');
    const leftMarkers=Array.from({length:80},(_,i)=>`LEFT_${String(i+1).padStart(3,'0')}`);
    const rightMarkers=Array.from({length:90},(_,i)=>`RIGHT_${String(i+1).padStart(3,'0')}`);
    project.elements=[
      {id:'scene-5',type:'scene_heading',text:'内景 双列合成测试 日'},
      {id:'left-character',type:'character',text:'左侧角色',dual:'left',dualGroup:'qa-dual'},
      {id:'left-dialogue',type:'dialogue',text:leftMarkers.join('<br>'),dual:'left',dualGroup:'qa-dual'},
      {id:'right-character',type:'character',text:'右侧角色',dual:'right',dualGroup:'qa-dual'},
      {id:'right-dialogue',type:'dialogue',text:rightMarkers.join('<br>'),dual:'right',dualGroup:'qa-dual'},
    ];
    // 分屏：两栏长短不一，翻页时断在不同的行；裁掉的几行不能丢，也不能印两次。
    const splitMarkers=[];
    for(let row=1;row<=16;row++) for(const dual of ['left','right']) for(let n=1;n<=1+(row+(dual==='left'?1:0))%3;n++) {
      const own=Array.from({length:2+(row*5+n*3+(dual==='left'?0:4))%7},(_,i)=>`SPLIT_${row}_${dual}_${n}_${i+1}`);
      splitMarkers.push(...own);
      const common={dual,dualGroup:`qa-split-${row}`}, id=`split-${row}-${dual}-${n}`;
      if((row+n)%4) project.elements.push({id:`${id}-c`,type:'character',text:'测试角色',...common},{id,type:'dialogue',text:own.join('<br>'),...common});
      else project.elements.push({id,type:'action',text:own.join('<br>'),...common});
    }
    await loadProject();
    win.webContents.send('menu:action','file:exportPrintPdf');
    for(let i=0;i<400 && outputs.length<4 && !errors.length;i++) await pause(50);
    assert.equal(outputs.length,4,errors.join('\n') || '双列A4导出失败');
    fs.writeFileSync(path.join(out,'expected-dual-lines.json'),JSON.stringify([...leftMarkers,...rightMarkers,...splitMarkers]));
    assert.ok(/clip-path:inset\(/.test(lastOptions.html),'分屏合成稿必须真的跨页');
    console.log(`PASS 长双列和分屏实际PDF已生成，需提取逐行标记核对${leftMarkers.length+rightMarkers.length+splitMarkers.length}行完整性，每行恰好一次`);
    // 真实大图负载回归：旧 data: 整页地址在多 MB 时会 ERR_INVALID_URL。
    // 使用纯随机合成像素，不读取用户图片或剧本；新路径必须能打印并保留图片。
    const largeImage = nativeImage.createFromBitmap(randomBytes(1024 * 1024 * 4), { width: 1024, height: 1024 }).toDataURL();
    const largeHtml = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>@page{size:900px 1000px;margin:0}body{margin:0}.export-sheet{display:flow-root;width:900px;height:999px}</style></head><body><section class="export-sheet"><p>LARGE_IMAGE_EXPORT</p><img src="${largeImage}" width="800" height="800"><p>IMAGE_END_MARKER</p></section></body></html>`;
    assert.ok(largeHtml.length > 2 * 1024 * 1024, '大图用例必须超过2MB');
    const oldProbe = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: `pdf-old-url-${Date.now()}` } });
    try {
      await oldProbe.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(largeHtml));
      console.log('NOTE 当前运行时旧 data URL 未被拒绝，仍继续验证新加载路径');
    } catch (error) {
      console.log('REPRO 旧大图 data URL 失败:', error.code || 'load failure');
    } finally { oldProbe.destroy(); }
    const largePdf = await renderPdf(win, { mode: 'creative', html: largeHtml, pageSize: { width: 238125, height: 264584 } });
    fs.writeFileSync(path.join(out, 'large-image.pdf'), largePdf);
    console.log(`PASS 大图实际PDF已生成 (${largeHtml.length} HTML chars, ${largePdf.length} PDF bytes)`);
    // 多组一行短对白：不能把整串对白强行绑定在一起，产生大片空白。
    project.elements = [{ id: 'scene-5', type: 'scene_heading', text: '内景 短对白分页测试 日' }];
    for (let i = 1; i <= 28; i++) project.elements.push(
      { id: `short-c-${i}`, type: 'character', text: `QA_ROLE_${i}` },
      { id: `short-d-${i}`, type: 'dialogue', text: `SHORT_DIALOGUE_${String(i).padStart(3, '0')}` },
    );
    await loadProject();
    win.webContents.send('menu:action', 'file:exportPrintPdf');
    for(let i=0;i<400 && outputs.length<5 && !errors.length;i++) await pause(50);
    assert.equal(outputs.length, 5, errors.join('\n') || '短对白A4导出失败');
    console.log('PASS 短对白分页实际PDF已生成，须逐页检查密度和人物对白配对');
    // 长剧本的创作版：画布高过一张长页的上限，要切成几张。真实排版的位置带小数，以前会一场一场退回开头，整个导不出来；
    // 切得成的，第二张起印的又都是开头。这里在真实引擎里逐张核对：每段都露出来一次，顺序和正文一致。
    const pdfPages = file => (fs.readFileSync(file).toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length;
    project.elements = Array.from({ length: 60 }, (_, i) => [
      { id: `scene-${i + 1}`, type: 'scene_heading', text: `内景 第${i + 1}场合成地点 日` },
      ...Array.from({ length: 9 }, (__, n) => ({ id: `long-action-${i}-${n}`, type: 'action', text: `LONG_${i}_${n} ${'镜头越过窗边，停在桌面上。'.repeat(3 + (i + n) % 5)}` })),
    ]).flat();
    project.beats = [{ id: 'long-image', kind: 'image', title: '第三十场参考', text: '', img: image, color: '#fff', x: 860, y: 26000 }];
    await loadProject();
    await pause(400);
    win.webContents.send('menu:action', 'file:exportPdf');
    for(let i=0;i<1200 && outputs.length<6 && !errors.length;i++) await pause(50);
    assert.equal(outputs.length, 6, errors.join('\n') || '长剧本创作版导出失败');
    const longFile = path.join(out, 'long-creative.html');
    fs.writeFileSync(longFile, lastOptions.html);
    await proof.loadFile(longFile);
    const shown = await proof.webContents.executeJavaScript(`[...document.querySelectorAll('.export-sheet')].map(sheet => { const box = sheet.getBoundingClientRect(); return [...sheet.querySelectorAll('.script-flow .sc-el')].filter(el => { const r = el.getBoundingClientRect(); return el.textContent && r.top >= box.top - 1 && r.bottom <= box.bottom + 1; }).map(el => el.dataset.id); })`);
    assert.ok(shown.length > 1, '长剧本必须切成几张长页');
    assert.deepEqual(shown.flat(), project.elements.map(element => element.id), '每段都要完整露出来一次，顺序不变');
    assert.equal(pdfPages(outputs[5]), shown.length, 'PDF 页数和长页数一致，没有空白页');
    console.log(`PASS 长剧本创作版切成 ${shown.length} 张长页，${shown.flat().length} 段各出现一次、顺序不变`);
    // 预览里打开「对照」后导出，就是双语对照稿：译文要真的印出来，不能只留出空白。
    project.beats = [];
    project.elements = Array.from({ length: 12 }, (_, i) => [
      { id: `scene-${i + 1}`, type: 'scene_heading', text: `内景 双语${i + 1} 夜`, tr: { ja: { text: `屋内 二言語${i + 11} 夜`, srcHash: '0' } } },
      { id: `bi-action-${i}`, type: 'action', text: `第${i + 1}段合成动作。`.repeat(6), tr: { ja: { text: `${i + 11}番目の動作、"引用"と\\記号。`, srcHash: '0' } } },
    ]).flat();
    await loadProject();
    await run(`[...document.querySelectorAll('.toolbar__views button')].find(button => button.textContent.includes('预览')).click()`);
    await until('!!document.querySelector(".preview[data-ready=true]")');
    await run(`(() => { const select = document.querySelector('.preview__translation select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'ja'); select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await until('document.querySelectorAll(".preview .sc-el[data-tr]").length === 24 && !!document.querySelector(".preview[data-ready=true]")');
    win.webContents.send('menu:action', 'file:exportPrintPdf');
    for(let i=0;i<400 && outputs.length<7 && !errors.length;i++) await pause(50);
    assert.equal(outputs.length, 7, errors.join('\n') || '双语对照稿导出失败');
    const bilingualFile = path.join(out, 'bilingual.html');
    fs.writeFileSync(bilingualFile, lastOptions.html);
    await proof.loadFile(bilingualFile);
    const bilingual = await proof.webContents.executeJavaScript('document.body.innerText');
    for (const element of project.elements) assert.equal(bilingual.split(element.tr.ja.text).length, 2, `译文要印出来一次：${element.tr.ja.text}`);
    console.log('PASS 双语对照稿的 24 段译文都在冻结的页面里，各出现一次');
    console.log(`RESULT ${out}`);
    proof.destroy();app.exit(0);
  } catch(e) {
    console.error(e);
    console.log(`RESULT ${out}`);
    if(proof) proof.destroy();app.exit(1);
  }
});
