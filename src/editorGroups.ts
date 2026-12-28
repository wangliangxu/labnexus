import type { TabItem } from './components/common/WorkbenchTabs';

export interface Split {
  rightIds: string[];
  left: string;
  right: string;
}

// Keep the tab array (and mounted editors) in one stable order across group changes.
export function resolveSplit(tabs: TabItem[], active: string | null, split: Split | null): Split | null {
  if (!split) return null;
  const rightIds = split.rightIds.filter(id => tabs.some(tab => tab.id === id));
  const leftIds = tabs.filter(tab => !rightIds.includes(tab.id)).map(tab => tab.id);
  if (!leftIds.length || !rightIds.length) return null;
  const selected = (ids: string[], previous: string) =>
    active && ids.includes(active) ? active : ids.includes(previous) ? previous : ids[0];
  const left = selected(leftIds, split.left);
  const right = selected(rightIds, split.right);
  return left === split.left && right === split.right && rightIds.length === split.rightIds.length
    ? split : { left, right, rightIds };
}

export function splitRight(tabs: TabItem[], id: string): Split | null {
  const others = tabs.filter(tab => tab.id !== id);
  const peer = others.find(tab => tab.type === 'notebook') ?? others[0];
  return peer ? { left: peer.id, right: id, rightIds: [id] } : null;
}

export function moveAcross(split: Split, id: string): Split {
  return split.rightIds.includes(id)
    ? { ...split, left: id, rightIds: split.rightIds.filter(item => item !== id) }
    : { ...split, right: id, rightIds: [...split.rightIds, id] };
}
