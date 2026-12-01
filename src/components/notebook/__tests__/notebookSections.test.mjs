import assert from 'node:assert/strict';
import {
  isNotebookSectionCollapsed,
  resolveNotebookSections,
  setNotebookSectionCollapsed,
} from '../notebookSections.ts';

function cell(id, source, cellType = 'markdown') {
  return { id, source, cell_type: cellType, metadata: {}, outputs: [], execution_count: null };
}

const cells = [
  cell('intro', 'Introduction'),
  cell('chapter', '## First heading\n\nChapter\n=======\n\nText in the title cell'),
  cell('section', '## Section'),
  cell('code', '# Python comment', 'code'),
  cell('fence', '```\n# Fenced text\n```'),
  cell('sibling', '## Sibling'),
  cell('next', '# Next chapter'),
];

// Simulate loading saved JupyterLab metadata and serializing it back to disk.
cells[1].metadata = { 'jp-MarkdownHeadingCollapsed': true, tags: ['keep'] };
cells[2] = setNotebookSectionCollapsed(cells[2], true);
const savedCells = JSON.parse(JSON.stringify(cells));
assert.equal(savedCells[2].metadata['jp-MarkdownHeadingCollapsed'], true);
assert.equal(isNotebookSectionCollapsed(savedCells[2]), true);
const collapsed = resolveNotebookSections(savedCells);
assert.deepEqual([...collapsed.foldableCells].sort(), [1, 2]);
assert.deepEqual([...collapsed.hidingSections], [
  [2, ['chapter']],
  [3, ['chapter', 'section']],
  [4, ['chapter', 'section']],
  [5, ['chapter']],
]);
savedCells[1] = setNotebookSectionCollapsed(savedCells[1], false);
assert.deepEqual(savedCells[1].metadata, { tags: ['keep'] });
assert.deepEqual([...resolveNotebookSections(savedCells).hidingSections], [
  [3, ['section']],
  [4, ['section']],
]);

assert.equal(isNotebookSectionCollapsed(cell('plain', '# Introduction')), false);
