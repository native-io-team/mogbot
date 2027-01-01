import { expect, it } from 'vitest';
import editor from './kanvas.html?raw';

it('renders real Kanvas tasks and moves an unblocked task into Ready', () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  try {
    const doc = frame.contentDocument!;
    doc.documentElement.innerHTML = editor;
    const script = doc.scripts[doc.scripts.length - 1].textContent!;
    // Only the checked-in editor script runs here, with a fixed test board.
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const run = new Function(
      'document',
      'window',
      'Node',
      'matchMedia',
      script
        .replace(
          'boot();\n})();',
          `
      board = normalize({kanvas:1,groups:[],tasks:[
        {id:'A-01',title:'Plan',state:'todo'},
        {id:'A-02',title:'Build',state:'todo',deps:['A-01']},
        {id:'A-03',title:'Check',state:'review'}
      ]});
      IX = indexOf(board);
      renderTaskList();
      return () => {board.tasks[0].state='done'; renderTaskList()};
    })();`
        )
        .replace('(() => {', 'return (() => {')
    ) as (...args: unknown[]) => () => void;
    const finish = run(doc, frame.contentWindow, doc.defaultView!.Node, () => ({
      matches: false,
      addEventListener() {},
    }));
    const list = doc.querySelector('#task-list')!;
    expect(list.textContent).toContain('Waiting on A-01');
    expect(list.textContent).toContain('Needs you · 1');
    list.querySelectorAll('button')[1].click();
    expect(list.textContent).toContain('Plan');
    expect(list.textContent).not.toContain('Build');
    finish();
    expect(list.textContent).toContain('Build');
  } finally {
    frame.remove();
  }
});

it('keeps every view switch separate from task filters', () => {
  const doc = new DOMParser().parseFromString(editor, 'text/html');
  const views = doc.querySelector('.kv-views .seg')!;
  expect(Array.from(views.querySelectorAll('button'), (b) => b.textContent)).toEqual([
    'Graph',
    'List',
    'Board',
  ]);
  const filters = doc.querySelector('.kv-filters')!;
  for (const id of ['chips', 'group-filter', 'hide-done', 'kv-reset']) {
    expect(filters.querySelector('#' + id)).not.toBeNull();
  }
  expect(views.contains(filters)).toBe(false);
  expect(doc.querySelectorAll('main > section.view')).toHaveLength(3);
});
