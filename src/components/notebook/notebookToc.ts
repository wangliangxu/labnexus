import type { Cell } from '../../types/jupyter';

export interface NotebookTocHeading {
  id: string;
  cellId: string;
  cellIndex: number;
  line: number;
  level: number;
  number: string;
  text: string;
}

export interface NotebookCursorPosition {
  cellIndex: number;
  line: number;
}

export interface NotebookTocState {
  headings: NotebookTocHeading[];
  activeHeadingId: string | null;
}

export interface NotebookTocScrollRequest {
  tabId: string;
  headingId: string;
  nonce: number;
}

const headingPattern = /^(#{1,6})(?:[ \t]+|$)(.*)$/;
const fencePattern = /^[ \t]*(`{3,}|~{3,})/;

function sourceToText(source: Cell['source']): string {
  return Array.isArray(source) ? source.join('') : source || '';
}

function stripClosingHashes(text: string): string {
  return text.replace(/[ \t]+#+[ \t]*$/, '').trim();
}

export function extractNotebookToc(cells: Cell[]): NotebookTocHeading[] {
  const headings: NotebookTocHeading[] = [];

  const ancestors: { level: number; number: number; children: number }[] = [];
  let rootCount = 0;

  cells.forEach((cell, cellIndex) => {
    if (cell.cell_type !== 'markdown') return;

    const lines = sourceToText(cell.source).split(/\r?\n/);
    let fenceMarker: '`' | '~' | null = null;
    let fenceLength = 0;

    lines.forEach((line, lineIndex) => {
      const fenceMatch = line.match(fencePattern);
      if (fenceMatch) {
        const marker = fenceMatch[1][0] as '`' | '~';
        if (!fenceMarker) {
          fenceMarker = marker;
          fenceLength = fenceMatch[1].length;
          return;
        }
        if (marker === fenceMarker && fenceMatch[1].length >= fenceLength) {
          fenceMarker = null;
          fenceLength = 0;
          return;
        }
      }

      if (fenceMarker) return;

      const headingMatch = line.match(headingPattern);
      if (!headingMatch) return;

      const text = stripClosingHashes(headingMatch[2]);
      if (!text) return;

      const cellId = cell.id || `cell-${cellIndex}`;
      const level = headingMatch[1].length;
      while (ancestors.length && ancestors[ancestors.length - 1].level >= level) {
        ancestors.pop();
      }
      const parent = ancestors[ancestors.length - 1];
      ancestors.push({ level, number: parent ? ++parent.children : ++rootCount, children: 0 });
      headings.push({
        id: `${cellId}:${lineIndex}`,
        cellId,
        cellIndex,
        line: lineIndex,
        level,
        number: ancestors.map(item => item.number).join('.'),
        text,
      });
    });
  });

  return headings;
}

export function resolveActiveTocHeadingId(
  headings: NotebookTocHeading[],
  cursor: NotebookCursorPosition
): string | null {
  let activeHeading: NotebookTocHeading | null = null;

  for (const heading of headings) {
    if (
      heading.cellIndex < cursor.cellIndex ||
      (heading.cellIndex === cursor.cellIndex && heading.line <= cursor.line)
    ) {
      activeHeading = heading;
      continue;
    }
    break;
  }

  return activeHeading?.id || null;
}

export function headingHasNestedChildren(
  headings: NotebookTocHeading[],
  index: number
): boolean {
  const currentLevel = headings[index]?.level;
  if (!currentLevel) return false;

  for (let nextIndex = index + 1; nextIndex < headings.length; nextIndex++) {
    const nextLevel = headings[nextIndex].level;
    if (nextLevel <= currentLevel) return false;
    if (nextLevel > currentLevel) return true;
  }

  return false;
}

export function resolveVisibleTocHeadings(
  headings: NotebookTocHeading[],
  collapsedHeadingIds: Set<string>
): NotebookTocHeading[] {
  const visibleHeadings: NotebookTocHeading[] = [];
  let hiddenUntilLevel: number | null = null;

  headings.forEach((heading) => {
    if (hiddenUntilLevel !== null) {
      if (heading.level > hiddenUntilLevel) {
        return;
      }
      hiddenUntilLevel = null;
    }

    visibleHeadings.push(heading);

    if (collapsedHeadingIds.has(heading.id)) {
      hiddenUntilLevel = heading.level;
    }
  });

  return visibleHeadings;
}
