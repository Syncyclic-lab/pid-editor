// The card shown after each redline markup: link it to a recommendation, call it a clarification,
// or leave it untagged (Esc). Enter accepts the pre-filled choice (the last one used).

import { openDialog } from '../ui/dialog';
import { h } from '../ui/dom';
import type { ItemType, PhaStore, Priority } from './register';

export interface TagChoice {
  type: ItemType;
  ref: string;
  text: string;
  priority?: Priority;
  node?: string;
}

export async function tagCard(store: PhaStore, opts: { title?: string; initial?: { type: ItemType; ref: string } } = {}): Promise<TagChoice | null> {
  const reg = store.reg;
  const start = opts.initial ?? reg.current.last;
  let type: ItemType = start?.type ?? 'recommendation';

  const refIn = h('input', { type: 'text', class: 'pha-ref', list: 'pha-ref-list' }) as HTMLInputElement;
  const list = h('datalist', { id: 'pha-ref-list' });
  const textIn = h('input', { type: 'text', class: 'pha-text', placeholder: 'What should change / why' }) as HTMLInputElement;
  const prio = h(
    'select',
    { class: 'pha-prio' },
    h('option', { value: '' }, '—'),
    h('option', { value: 'H' }, 'High'),
    h('option', { value: 'M' }, 'Medium'),
    h('option', { value: 'L' }, 'Low'),
  ) as HTMLSelectElement;
  const nodeSel = h('select', { class: 'pha-node' }, h('option', { value: '' }, '(no node)'), reg.nodes.map((n) => h('option', { value: n.id }, `${n.id} ${n.name}`))) as HTMLSelectElement;
  nodeSel.value = reg.current.node ?? '';
  const prioRow = h('label', { class: 'pha-row' }, h('span', null, 'Priority'), prio);
  const status = h('div', { class: 'pha-card-status' });

  const fillFromRef = () => {
    const it = store.item(refIn.value.trim());
    if (it && it.type === type) {
      textIn.value = it.text;
      prio.value = it.priority ?? '';
      if (it.node) nodeSel.value = it.node;
      status.textContent = 'Existing — this markup is added to it.';
    } else {
      status.textContent = refIn.value.trim() ? 'New ' + (type === 'recommendation' ? 'recommendation' : 'clarification') : '';
    }
  };
  const setType = (t: ItemType, keepRef = false) => {
    type = t;
    recBtn.classList.toggle('on', t === 'recommendation');
    clarBtn.classList.toggle('on', t === 'clarification');
    prioRow.style.display = t === 'recommendation' ? '' : 'none';
    list.replaceChildren(...reg.items.filter((i) => i.type === t).map((i) => h('option', { value: i.ref }, i.text.slice(0, 60))));
    if (!keepRef) {
      refIn.value = start && start.type === t && store.item(start.ref) ? start.ref : store.nextRef(t);
      textIn.value = '';
      prio.value = '';
    }
    fillFromRef();
  };
  const recBtn = h('button', { type: 'button', class: 'pha-seg', onclick: () => setType('recommendation') }, 'Recommendation');
  const clarBtn = h('button', { type: 'button', class: 'pha-seg', onclick: () => setType('clarification') }, 'Clarification');
  const newBtn = h('button', { type: 'button', class: 'btn small', title: 'Next free number', onclick: () => ((refIn.value = store.nextRef(type)), (textIn.value = ''), fillFromRef(), textIn.focus()) }, 'New');
  refIn.addEventListener('input', fillFromRef);
  setType(type);

  const content = h(
    'div',
    { class: 'pha-card' },
    h('div', { class: 'pha-segs' }, recBtn, clarBtn),
    h('label', { class: 'pha-row' }, h('span', null, 'Ref'), refIn, newBtn),
    list,
    h('label', { class: 'pha-row' }, h('span', null, 'Text'), textIn),
    prioRow,
    h('label', { class: 'pha-row' }, h('span', null, 'Node'), nodeSel),
    status,
  );
  const r = await openDialog({
    title: opts.title ?? 'Tag markup',
    content,
    width: 440,
    buttons: [
      { label: 'Leave untagged', value: 'skip' },
      { label: 'Tag', value: 'ok', primary: true },
    ],
    validate: (v) => {
      if (v !== 'ok') return true;
      if (!refIn.value.trim()) {
        status.textContent = 'Enter a reference number.';
        return false;
      }
      return true;
    },
  });
  if (r !== 'ok') return null;
  return { type, ref: refIn.value.trim(), text: textIn.value.trim(), priority: (prio.value || undefined) as Priority | undefined, node: nodeSel.value || undefined };
}
