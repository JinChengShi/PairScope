/* PairScope / 对镜 — 品牌手册交互 */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  /* ---------- Toast & copy ---------- */
  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    $('#toastMsg').textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
  }
  function copyText(text, okMsg) {
    const done = () => toast(okMsg || '已复制到剪贴板');
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('复制失败，请手动选择文本'); }
    document.body.removeChild(ta);
  }
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-copy]');
    if (!btn) return;
    const val = btn.getAttribute('data-copy');
    const src = btn.getAttribute('data-copy-from');
    if (src) {
      const el = document.getElementById(src);
      if (!el) return;
      copyText(el.textContent.trim(), btn.getAttribute('data-copy-msg') || '提示词已复制');
      const old = btn.textContent; btn.textContent = '已复制 ✓';
      setTimeout(() => { btn.textContent = old; }, 1400);
      return;
    }
    copyText(val, btn.getAttribute('data-copy-msg') || ('已复制 ' + val));
    if (btn.classList.contains('swatch')) {
      btn.classList.add('copied');
      setTimeout(() => btn.classList.remove('copied'), 1100);
    }
  });

  /* ---------- Whole-page theme ---------- */
  const root = document.documentElement;
  const saved = (function () { try { return localStorage.getItem('ps-theme'); } catch (e) { return null; } })();
  if (saved) root.setAttribute('data-theme', saved);
  function syncThemeBtn() {
    const b = $('#themeToggle');
    if (!b) return;
    const dark = root.getAttribute('data-theme') === 'dark';
    b.textContent = dark ? '☀' : '☾';
    b.setAttribute('aria-label', dark ? '切换到浅色' : '切换到深色');
    b.title = dark ? '浅色模式' : '深色模式';
  }
  syncThemeBtn();
  const tt = $('#themeToggle');
  if (tt) tt.addEventListener('click', () => {
    const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem('ps-theme', next); } catch (e) {}
    syncThemeBtn();
  });

  /* ---------- Generic tabs ---------- */
  $$('[data-tabgroup]').forEach((group) => {
    const tabs = $$('[data-tab]', group);
    tabs.forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-tab');
        tabs.forEach((b) => b.classList.toggle('on', b === btn));
        $$('[data-panel]', group).forEach((p) => p.classList.toggle('on', p.getAttribute('data-panel') === key));
      });
    });
  });

  /* ---------- Icon previews ---------- */
  $$('[data-icon-panel]').forEach((panel) => {
    const stage = $('.icon-stage', panel);
    const svg = $('.icon-preview', panel);
    const tag = $('.size-tag', panel);
    const sizes = panel.getAttribute('data-sizes-default') || '128';
    const setSize = (n) => {
      const px = parseInt(n, 10);
      svg.style.width = px + 'px'; svg.style.height = px + 'px';
      svg.style.borderRadius = Math.round(px * 0.22) + 'px';
      tag.textContent = px + ' × ' + px;
      $$('[data-size]', panel).forEach((b) => b.classList.toggle('on', b.getAttribute('data-size') === n));
    };
    setSize(sizes);
    $$('[data-size]', panel).forEach((b) => b.addEventListener('click', () => setSize(b.getAttribute('data-size'))));
    const setBg = (bg) => {
      stage.setAttribute('data-bg', bg);
      $$('[data-bg-btn]', panel).forEach((b) => b.classList.toggle('on', b.getAttribute('data-bg-btn') === bg));
    };
    $$('[data-bg-btn]', panel).forEach((b) => b.addEventListener('click', () => setBg(b.getAttribute('data-bg-btn'))));
  });

  /* ---------- Logo mode switches ---------- */
  $$('.logo-card').forEach((card) => {
    const stages = $$('.logo-stage', card);
    $$('[data-logo-mode]', card).forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-logo-mode');
        $$('[data-logo-mode]', card).forEach((b) => b.classList.toggle('on', b === btn));
        stages.forEach((s) => s.setAttribute('data-mode', mode));
      });
    });
  });

  /* ---------- Palette ---------- */
  const PALETTE = [
    { title: '主色 · 深靛蓝 Indigo', note: '品牌 · 选中 · 主按钮 · 链接', items: [
      ['Indigo 950', '#0A1233', '深色官网背景最底层'], ['Indigo 900', '#101B45', '官网首屏背景、启动画面'],
      ['Indigo 800', '#18265C', '深色强调面、图标底色上沿'], ['Indigo 700', '#22347F', '图标底色、深色主按钮'],
      ['Indigo 600', '#2C44A8', '主按钮、选中态、Logo 描边、链接', true], ['Indigo 500', '#3D5BD0', '悬停、焦点环、深色链接'],
      ['Indigo 200', '#B9C6F0', '深色选中底、图表次序列'], ['Indigo 100', '#E3E9FA', '选中行底色、浅色标签底'],
      ['Indigo 50', '#F1F4FD', '悬停底、信息提示条']
    ]},
    { title: '辅助色 · 青绿 Teal', note: '新增 · 成功 · 同步 · 完成', items: [
      ['Teal 700', '#0B7468', '浅底小字号文字（对比度安全）'], ['Teal 600', '#0E8F7E', '新增图标、同步成功、按钮描边', true],
      ['Teal 500', '#12A594', '新增行左侧色条、图标主色'], ['Teal 400', '#2BBFAD', '深色新增文字/图标'],
      ['Teal 100', '#D5F2EC', '新增行/块底色（浅色）'], ['Teal 50', '#ECFAF7', '新增行悬停底']
    ]},
    { title: '警示色 · 暖橙 Amber', note: '修改 · 待处理 · 待同步', items: [
      ['Amber 700', '#9A5A08', '浅底小字号文字'], ['Amber 600', '#C2700A', '修改态按钮描边、图标描边'],
      ['Amber 500', '#E08A12', '修改行左侧色条、待同步角标', true], ['Amber 400', '#F0A63A', '图标中心菱形、深色修改文字'],
      ['Amber 100', '#FBE9CC', '修改行/块底色（浅色）'], ['Amber 50', '#FEF5E7', '修改行悬停底']
    ]},
    { title: '删除色 · 珊瑚红 Coral', note: '删除 · 缺失 · 冲突（克制不刺眼）', items: [
      ['Coral 700', '#A63C3C', '浅底小字号文字'], ['Coral 600', '#C24A4A', '删除图标、危险操作文字'],
      ['Coral 500', '#D95757', '删除行左侧色条、缺失标记', true], ['Coral 400', '#E67C7C', '深色删除文字/图标'],
      ['Coral 100', '#F9DCDC', '删除行/块底色（浅色）'], ['Coral 50', '#FDF0F0', '删除行悬停底']
    ]},
    { title: '中性色 · Ink', note: '文字 · 边框 · 背景', items: [
      ['Ink 950', '#0E1116', '标题、主文字、Logo 英文'], ['Ink 900', '#151A22', '正文、代码默认前景、深色面板'],
      ['Ink 800', '#1E2530', '深色浮层、输入框底'], ['Ink 700', '#2A3342', '深色边框强、深色图标'],
      ['Ink 600', '#3D4859', '次级文字、表头'], ['Ink 500', '#5B6678', '辅助说明、Placeholder'],
      ['Ink 400', '#7C8799', '行号默认、禁用文字'], ['Ink 300', '#A7B0BF', '深色次级文字、描边弱'],
      ['Ink 200', '#CDD4DF', '分割线、输入框边框'], ['Ink 100', '#E4E8EF', '卡片边框、表格线'],
      ['Ink 50', '#F2F4F8', '页面底色（浅色）、工具栏底'], ['White', '#FFFFFF', '面板底、反白文字']
    ]}
  ];
  const SEMANTIC = [
    ['bg.canvas', '#F2F4F8', '#0E1116', '应用窗口底'], ['bg.panel', '#FFFFFF', '#151A22', '树/面板/编辑器底'],
    ['bg.surface', '#FFFFFF', '#1E2530', '浮层、菜单、输入框'], ['bg.hover', '#F1F4FD', '#222B3A', '悬停行'],
    ['border.subtle', '#E4E8EF', '#232B38', '行分隔'], ['border.default', '#CDD4DF', '#2D3646', '面板边框、输入框'],
    ['text.primary', '#151A22', '#E4E8EF', '主文字'], ['text.secondary', '#5B6678', '#A7B0BF', '辅助文字'],
    ['text.tertiary', '#7C8799', '#7C8799', '行号、占位'], ['diff.add.fg', '#0B7468', '#5CD6C4', '新增前景/符号'],
    ['diff.add.bg', '#ECFAF7', '#12332F', '新增行底'], ['diff.add.bar', '#12A594', '#2BBFAD', '新增行左侧色条'],
    ['diff.del.fg', '#A63C3C', '#F08C8C', '删除前景/符号'], ['diff.del.bg', '#FDF0F0', '#3A2022', '删除行底'],
    ['diff.del.bar', '#D95757', '#E67C7C', '删除行左侧色条'], ['diff.mod.fg', '#9A5A08', '#F2B45A', '修改前景/符号'],
    ['diff.mod.bg', '#FEF5E7', '#3A2B16', '修改行底'], ['diff.mod.bar', '#E08A12', '#F0A63A', '修改行左侧色条'],
    ['diff.same.fg', '#5B6678', '#A7B0BF', '相同行文字'], ['selection.bg', '#E3E9FA', '#1F2B57', '当前选中行'],
    ['selection.bar', '#2C44A8', '#5C7BFF', '当前选中色条'], ['focus.ring', '#3D5BD0', '#5C7BFF', '2px 焦点环']
  ];
  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    const n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function luminance(hex) {
    const c = hexToRgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function renderPalette() {
    const host = $('#paletteHost');
    if (!host) return;
    host.innerHTML = PALETTE.map((g) => {
      const sw = g.items.map(([name, hex, use, main]) => {
        const rgb = hexToRgb(hex).join(', ');
        const dark = luminance(hex) < 0.42;
        return '<button class="swatch" data-copy="' + hex + '" data-copy-msg="已复制 ' + name + ' ' + hex + '">' +
          '<div class="chip" style="background:' + hex + ';color:' + (dark ? '#FFFFFF' : '#0E1116') + '">' +
          '<span class="main">' + hex + '</span>' + (main ? '<span>★</span>' : '') + '</div>' +
          '<div class="meta"><b>' + name + (main ? ' · 主色' : '') + '</b><span>' + use + '</span>' +
          '<span class="rgb">RGB ' + rgb + '</span></div></button>';
      }).join('');
      return '<div class="pal-group"><div class="pal-head"><h4>' + g.title + '</h4><span>' + g.note + '</span></div><div class="swatches">' + sw + '</div></div>';
    }).join('');
    const sem = $('#semanticHost');
    if (sem) {
      sem.innerHTML = SEMANTIC.map(([tok, l, d, use]) => {
        return '<button class="sem" data-copy="--' + tok.replace(/\./g, '-') + ': ' + l + ';" data-copy-msg="已复制 Token：' + tok + '（' + l + '）" title="' + use + '">' +
          '<span class="duo"><i style="background:' + l + '"></i><i style="background:' + d + '"></i></span>' +
          '<span><span class="tok">' + tok + '</span><div class="vals">' + l + ' / ' + d + '</div></span></button>';
      }).join('');
    }
  }
  renderPalette();

  /* ---------- App mock: diff rows ---------- */
  const mockRows = $('#mockRows');
  if (mockRows) {
    const K = (s) => '<span class="kw">' + s + '</span>';
    const ROWS = [
      { t: 'same', l: [10, K('export function') + ' compare(a: Row[], b: Row[]) {'], r: [10, K('export function') + ' compare(a: Row[], b: Row[]) {'] },
      { t: 'same', l: [11, '  ' + K('const') + ' out: DiffRow[] = [];'], r: [11, '  ' + K('const') + ' out: DiffRow[] = [];'] },
      { t: 'mod', cur: true, l: [12, '  ' + K('const') + ' limit = <span class="hl-mod">32</span>;'], r: [12, '  ' + K('const') + ' limit = <span class="hl-mod">64</span>;'] },
      { t: 'same', l: [13, '  ' + K('for') + ' (' + K('let') + ' i = 0; i &lt; a.length; i++) {'], r: [13, '  ' + K('for') + ' (' + K('let') + ' i = 0; i &lt; a.length; i++) {'] },
      { t: 'add', l: null, r: [14, '    ' + K('if') + ' (b[i]?.hash === a[i].hash) <span class="hl-add">continue</span>;'] },
      { t: 'same', l: [14, '    out.push(diffRow(a[i], b[i]));'], r: [15, '    out.push(diffRow(a[i], b[i]));'] },
      { t: 'del', l: [15, '    <span class="hl-del">logLegacy(a[i]);</span>'], r: null },
      { t: 'mod', l: [16, "    emit(out.at(-1), <span class=\"hl-mod\">'changed'</span>);"], r: [17, "    emit(out.at(-1), <span class=\"hl-mod\">'modified'</span>);"] },
      { t: 'same', l: [17, '  }'], r: [18, '  }'] },
      { t: 'add', l: null, r: [19, '  metrics.<span class="hl-add">track</span>(out.length);'] },
      { t: 'same', l: [18, '  ' + K('return') + ' out;'], r: [20, '  ' + K('return') + ' out;'] },
      { t: 'same', l: [19, '}'], r: [21, '}'] }
    ];
    const cell = (cls, d, mk) => d
      ? '<div class="side ' + cls + '"><span class="ln">' + d[0] + '</span><span class="mk">' + mk + '</span><code>' + d[1] + '</code></div>'
      : '<div class="side ' + cls + ' empty"></div>';
    mockRows.innerHTML = ROWS.map((r) => {
      const diff = r.t !== 'same';
      const mk = r.t === 'add' ? '+' : r.t === 'del' ? '−' : r.t === 'mod' ? '~' : '';
      return '<div class="drow ' + r.t + (diff ? ' diff' : '') + (r.cur ? ' current' : '') + '">' +
        cell('left', r.l, r.t === 'add' ? '' : mk) + '<div class="gut"><i></i></div>' +
        cell('right', r.r, r.t === 'del' ? '' : mk) + '</div>';
    }).join('');
  }

  /* ---------- App mock ---------- */
  const mock = $('#appMock');
  if (mock) {
    $$('[data-mock-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.getAttribute('data-mock-theme');
        mock.setAttribute('data-theme', t);
        $$('[data-mock-theme]').forEach((b) => b.classList.toggle('on', b === btn));
      });
    });
    const diffRows = $$('.drow.diff', mock);
    let idx = Math.max(0, diffRows.findIndex((r) => r.classList.contains('current')));
    const idxEl = $('#mkIndex');
    function setCurrent(i) {
      idx = (i + diffRows.length) % diffRows.length;
      diffRows.forEach((r) => r.classList.remove('current', 'flash'));
      const row = diffRows[idx];
      row.classList.add('current', 'flash');
      if (idxEl) idxEl.textContent = (idx + 1) + ' / ' + diffRows.length;
      setTimeout(() => row.classList.remove('flash'), 520);
    }
    if (idxEl) idxEl.textContent = (idx + 1) + ' / ' + diffRows.length;
    $$('[data-diff-jump]', mock).forEach((b) => b.addEventListener('click', () => {
      const dir = b.getAttribute('data-diff-jump') === 'prev' ? -1 : 1;
      setCurrent(idx + dir);
    }));
    $$('.drow.diff', mock).forEach((row) => row.addEventListener('click', () => setCurrent(diffRows.indexOf(row))));
  }

  /* ---------- Scrollspy ---------- */
  const navLinks = $$('.tb-nav a');
  const secs = navLinks.map((a) => document.getElementById(a.getAttribute('href').slice(1))).filter(Boolean);
  if ('IntersectionObserver' in window && secs.length) {
    const obs = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (!en.isIntersecting) return;
        navLinks.forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#' + en.target.id));
      });
    }, { rootMargin: '-30% 0px -60% 0px' });
    secs.forEach((s) => obs.observe(s));
  }
})();
