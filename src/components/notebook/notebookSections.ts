import type { Cell } from '../../types/jupyter';
import { getNotebookSectionLevel } from './notebookMarkdown';

const headingCollapsedKey = 'jp-MarkdownHeadingCollapsed';

export function isNotebookSectionCollapsed(cell: Cell): boolean {
  return cell.cell_type === 'markdown' && cell.metadata[headingCollapsedKey] === true;
}

export function setNotebookSectionCollapsed(cell: Cell, collapsed: boolean): Cell {
  if (cell.cell_type !== 'markdown' || isNotebookSectionCollapsed(cell) === collapsed) return cell;

  const metadata = { ...cell.metadata };
  if (collapsed) metadata[headingCollapsedKey] = true;
  else delete metadata[headingCollapsedKey];
  return { ...cell, metadata };
}

export function resolveNotebookSections(cells: Cell[]) {
  const foldableCells = new Set<number>();
  const hidingSections = new Map<number, string[]>();
  const sections: { index: number; id: string; level: number; collapsed: boolean }[] = [];

  cells.forEach((cell, index) => {
    const source = Array.isArray(cell.source) ? cell.source.join('') : cell.source;
    const level = cell.cell_type === 'markdown' ? getNotebookSectionLevel(source || '') : undefined;

    if (level !== undefined) {
      while (sections.length && sections[sections.length - 1].level >= level) {
        sections.pop();
      }
    }

    const parent = sections[sections.length - 1];
    if (parent) foldableCells.add(parent.index);
    const hiddenBy = sections.filter(section => section.collapsed);
    if (hiddenBy.length) hidingSections.set(index, hiddenBy.map(section => section.id));

    if (level !== undefined) {
      sections.push({ index, id: cell.id || `cell-${index}`, level, collapsed: isNotebookSectionCollapsed(cell) });
    }
  });

  return { foldableCells, hidingSections };
}
