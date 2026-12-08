import { expect, test } from 'bun:test';
import { createDemo, emptyState } from '../src/demo';
import { pageAt, project } from '../src/model';

test('keep zero distinct from absence and count only visible checkable tasks', () => {
  const state = createDemo();
  const first = project(state);
  expect(first.rows.map((row) => row.counter)).toEqual(['', '2 / 5', '0']);
  expect(first.summary).toBe('Выполнено 1 из 2');
  expect(first.rows[0]?.struck).toBe(true);
  state.settings.completed = 'hide';
  const hidden = project(state);
  expect(hidden.rows.map((row) => row.counter)).toEqual(['2 / 5', '0']);
  expect(hidden.summary).toBe('Выполнено 1 из 2');
  expect(JSON.stringify(hidden)).not.toContain('Разминка');
  expect(JSON.stringify(hidden)).not.toContain('Выбрать карту');
});

test('empty state or all hidden means empty projection, including title and summary', () => {
  const state = createDemo();
  for (const plan of state.plans) {
    for (const item of plan.items) {
      item.visible = false;
    }
  }
  for (const current of [state, emptyState()]) {
    const view = project(current);
    expect(view.rows).toEqual([]);
    expect(view.title).toBeNull();
    expect(view.summary).toBeNull();
    expect(pageAt(view, 100).count).toBe(0);
  }
});

test('all clients use the same page phase without a state mutation', () => {
  const state = createDemo();
  state.settings.pageSize = 1;
  state.settings.auto = true;
  state.settings.interval = 2;
  state.phase = { at: 1000, page: 0 };
  const view = project(state);
  expect(pageAt(view, 2999).index).toBe(0);
  expect(pageAt(view, 3000).index).toBe(1);
  expect(pageAt(view, 3500).next).toBe(5000);
  expect(pageAt(view, 7500).index).toBe(0);
  view.settings.auto = false;
  expect(pageAt(view, 25_000)).toMatchObject({ index: 0, next: null });
});
