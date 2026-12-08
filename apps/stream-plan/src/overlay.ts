import { follow } from './client';
import { createDemo } from './demo';
import { createFrame } from './frame';
import { type Projection, project } from './model';

const params = new URLSearchParams(location.search);
if (params.get('anchor') === 'bottom') {
  document.body.dataset.anchor = 'bottom';
}
const root = document.querySelector<HTMLElement>('#frame');
if (!root) {
  throw new Error('Отсутствует эфирный холст.');
}
const frame = createFrame(root);
if (params.get('demo') === '1') {
  frame.show(project(createDemo()), Date.now);
} else {
  follow<Projection>(
    '/api/overlay',
    ({ data, online }, clock) => {
      if (data && online) {
        frame.show(data, clock);
      } else {
        frame.freeze();
      }
    },
    frame.freeze,
  );
}
