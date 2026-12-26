import type { TabItem } from './components/common/WorkbenchTabs';

export interface EditorHandle {
  isDirty: boolean;
  save: () => Promise<unknown>;
}

export type CloseTarget = { kind: 'exit' } | { kind: 'tab'; id: string };

export function pendingChanges(tabs: TabItem[], target: CloseTarget | null) {
  if (!target) return [];
  return tabs.filter(tab => tab.isDirty && (target.kind === 'exit' || tab.id === target.id));
}

export function stillDirty(tabs: TabItem[], target: CloseTarget | null, editors: Map<string, EditorHandle>) {
  return tabs.some(tab => (target?.kind === 'exit' || target?.id === tab.id) &&
    (editors.get(tab.id)?.isDirty ?? tab.isDirty));
}

export async function saveChanges(tabs: TabItem[], editors: Map<string, EditorHandle>) {
  for (const tab of tabs) {
    const save = editors.get(tab.id)?.save;
    if (!save) throw new Error(tab.title);
    try {
      await save();
    } catch (error) {
      throw new Error(`${tab.data?.path || tab.title}: ${String(error)}`);
    }
  }
}
