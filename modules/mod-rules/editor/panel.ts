import type { EditorContext } from '@aige/editor-sdk';
import { previewRules, type RuleBook, type Rule } from '../src/index';

function make<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', css = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  el.style.cssText = css;
  return el;
}
const row = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';
function button(label: string, click: () => void) {
  const el = make('button', label, 'padding:5px 10px');
  el.onclick = click;
  return el;
}
function field(label: string, value: string, change: (v: string) => void, width = 100) {
  const el = make('label', label + ' ', 'color:var(--muted)');
  const input = make('input', '', 'width:' + width + 'px;color:var(--text);padding:5px');
  input.value = value;
  input.onchange = () => change(input.value.trim());
  el.append(input);
  return el;
}
const names = (v: string) => v.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
const pairs = (v: string) => Object.fromEntries(names(v).map((s) => {
  const [k, n] = s.split('=');
  if (!k || !n || s.split('=').length !== 2 || !Number.isSafeInteger(Number(n))) throw new Error('请按 名称=整数 填写，多个值用逗号分隔');
  return [k.trim(), Number(n)];
}));
const format = (v?: Record<string, number>) => Object.entries(v ?? {}).map(([k, n]) => k + '=' + n).join(', ');

export function renderRules(host: HTMLElement, ctx: EditorContext) {
  const bar = make('div', '', row + 'padding:12px');
  const select = make('select', '', 'min-width:160px;padding:5px');
  function refresh() {
    select.replaceChildren();
    for (const e of ctx.scene().entities) select.add(new Option(e.name + (e.components.RuleFlow ? ' · 已配置' : ''), e.id));
    const picked = ctx.selection()[0];
    if (picked) select.value = picked;
  }
  refresh();
  const dialog = make('dialog', '', 'width:1080px;max-width:96vw;height:82vh;padding:18px;border:1px solid var(--line);border-radius:10px;background:var(--panel);color:var(--text)');
  dialog.onkeydown = (e) => e.stopPropagation();
  const notice = make('span', '', 'color:var(--muted)');
  bar.append(make('strong', '玩法规则'), select, button('刷新实体', refresh), button('编辑规则图', open), notice);
  host.append(bar, dialog);
  function open() {
    const entity = ctx.scene().entities.find((e) => e.id === select.value);
    if (!entity) { notice.textContent = '请先选择实体'; return; }
    const original = entity.components.RuleFlow?.book;
    let book: RuleBook;
    try {
      book = original ? JSON.parse(original) : {
        states: ['待机', '完成'], initial: '待机', values: { energy: 1 },
        rules: [
          { from: '待机', on: '补充', to: '待机', add: { energy: 1 } },
          { from: '待机', on: '启动', to: '完成', when: [{ key: 'energy', min: 2 }], add: { energy: -2 }, emit: ['ready'] },
        ],
      };
      previewRules(book, []);
    } catch (e) { notice.textContent = '请先修复组件定义：' + (e as Error).message; return; }
    let inputs: string[] = [];
    let index = 0;
    const top = make('div', '', row + 'justify-content:space-between');
    const status = make('div', '', 'color:var(--warn);min-height:24px;padding-top:6px');
    const grid = make('div', '', 'display:grid;grid-template-columns: minmax(0,1.3fr) minmax(300px,1fr);gap:14px;min-width:710px');
    const graph = make('div'), inspector = make('div'), log = make('div');
    grid.append(graph, inspector);
    const save = button('保存到实体', async () => {
      try {
        if (ctx.running()) throw new Error('请先停止运行');
        if (invalid.size) throw new Error('请先修正标红字段');
        previewRules(book, []);
        const target = ctx.scene().entities.find((e) => e.id === entity.id);
        if (!target || target.components.RuleFlow?.book !== original) throw new Error('实体已变化，请关闭后重新打开');
        save.disabled = true;
        const value = { book: JSON.stringify(book), snapshot: '' };
        const result = await ctx.edit('保存玩法规则', [{ op: 'update', id: target.id, components: { RuleFlow: value } }]);
        if (!result) throw new Error('保存失败，请检查问题面板');
        dialog.close(); refresh(); select.value = target.id; notice.textContent = '已保存，可撤销';
      } catch (e) { status.textContent = (e as Error).message; }
      finally { save.disabled = false; }
    });
    save.className = 'on';
    const invalid = new Set<HTMLInputElement>();
    function edit(label: string, value: string, set: (v: string) => void, width = 100) {
      const el = field(label, value, (v) => {
        try {
          set(v); invalid.delete(input); input.style.borderColor = ''; inputs = []; paint();
        } catch (e) { invalid.add(input); input.style.borderColor = 'var(--err)'; status.textContent = (e as Error).message; }
      }, width);
      const input = el.querySelector('input')!;
      return el;
    }
    function renderForm() {
      if (invalid.size) return;
      const r = book.rules[index];
      inspector.style.cssText = 'background:var(--panel2);padding:14px;border-radius:8px;align-self:start';
      inspector.replaceChildren(make('b', '状态与初值'));
      const info = make('div', '', row + 'margin:10px 0 16px');
      info.append(edit('状态列表', book.states.join(', '), (v) => { book.states = names(v); }, 200),
        edit('初始状态', book.initial, (v) => { book.initial = v; }),
        edit('计数器', format(book.values), (v) => { book.values = pairs(v); }, 210));
      inspector.append(info);
      if (!r) return;
      const controls = make('div', '', row + 'margin-top:10px');
      controls.append(edit('从', r.from, (v) => { r.from = v; }), edit('输入', r.on, (v) => { r.on = v; }),
        edit('到', r.to, (v) => { r.to = v; }),
        edit('增量', format(r.add), (v) => { r.add = pairs(v); }, 145),
        edit('内部队列', r.queue?.join(', ') ?? '', (v) => { r.queue = names(v); }),
        edit('输出通知', r.emit?.join(', ') ?? '', (v) => { r.emit = names(v); }));
      inspector.append(make('b', '规则 ' + (index + 1)), controls, make('p', '列表用逗号分隔，数值写作 energy=2。条件同时满足才生效。', 'color:var(--muted)'));
      for (const [j, c] of (r.when ?? []).entries()) {
        const line = make('div', '', row + 'margin-bottom:6px');
        line.append(edit('条件', c.key, (v) => { c.key = v; }, 90));
        for (const k of ['min', 'max'] as const) {
          line.append(edit(k === 'min' ? '至少' : '至多', String(c[k] ?? ''), (v) => {
            if (v && !Number.isSafeInteger(Number(v))) throw new Error('请输入整数');
            if (v) c[k] = Number(v); else delete c[k];
          }, 55));
        }
        line.append(button('移除', () => { if (!invalid.size) { r.when!.splice(j, 1); redraw(); } }));
        inspector.append(line);
      }
      inspector.append(button('＋ 条件', () => {
        if (!invalid.size) { (r.when ??= []).push({ key: Object.keys(book.values ?? {})[0] ?? '', min: 1 }); redraw(); }
      }), button('删除此规则', () => {
        if (!invalid.size) { book.rules.splice(index, 1); index = 0; redraw(); }
      }));
    }
    function paint() {
      graph.replaceChildren(); log.replaceChildren();
      let result: ReturnType<typeof previewRules> | undefined;
      try {
        result = previewRules(book, inputs);
        status.textContent = invalid.size ? '请修正标红字段' : '预演状态　' + result.state + '　　' + format(result.values);
      } catch (e) { status.textContent = (e as Error).message; }
      const active = result?.steps.at(-1)?.trace.map((t) => t.rule) ?? [];
      graph.append(make('h3', '状态转换'));
      const node = (state: string) => make('span', state, 'padding:6px 12px;border-radius:6px;border:1px solid ' + (state === result?.state ? 'var(--ok);color:var(--ok)' : 'var(--line)'));
      book.rules.forEach((rule, i) => {
        const link = button('', () => { if (!invalid.size) { index = i; renderForm(); paint(); } });
        link.style.cssText = row + 'width:100%;margin-bottom:6px;justify-content:space-between;padding:8px';
        if (i === index) link.className = 'on';
        link.append(node(rule.from), make('span', (active.includes(i) ? '✓ ' : '') + '─ ' + rule.on + ' →'), node(rule.to));
        graph.append(link);
      });
      graph.append(button('＋ 新规则', () => {
        if (invalid.size) return;
        const rule: Rule = { from: book.initial, to: book.initial, on: '事件' + (book.rules.length + 1) };
        index = book.rules.push(rule) - 1; redraw();
      }));
      const actions = make('div', '', row + 'margin:10px 0');
      actions.append(make('b', '逐步预演'));
      for (const event of new Set(book.rules.map((r) => r.on))) {
        actions.append(button(event, () => { if (!invalid.size && inputs.length < 64) { inputs.push(event); paint(); } }));
      }
      actions.append(button('退一步', () => { inputs.pop(); paint(); }), button('重置', () => { inputs = []; paint(); }));
      log.append(actions);
      const lines = make('div', '', 'max-height:160px;overflow:auto;background:var(--bg);padding:8px 12px;border-radius:6px');
      if (!inputs.length) lines.textContent = '点选事件测试规则，预演不会改动场景。';
      result?.steps.forEach((step, i) => {
        for (const t of step.trace) lines.append(make('div', (i + 1) + ' · ' + t.event + '　' + t.from + ' → ' + t.to + '　' +
          (t.rule === null ? (t.blocked.length ? '条件不足' : '无匹配规则') : '命中规则 ' + (t.rule + 1))));
        lines.append(make('div', format(step.values) + (step.emitted.length ? '　通知 ' + step.emitted.join(', ') : ''), 'color:var(--muted);margin-bottom:4px'));
      });
      log.append(lines); lines.scrollTop = lines.scrollHeight;
    }
    function redraw() { inputs = []; renderForm(); paint(); }
    top.append(make('strong', '规则图　/　' + entity.name, 'font-size:16px;flex:1'), save, button('关闭', () => dialog.close()));
    dialog.replaceChildren(top, status, grid, log);
    redraw(); dialog.showModal();
  }
}
