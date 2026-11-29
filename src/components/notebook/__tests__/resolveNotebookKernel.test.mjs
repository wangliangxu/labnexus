import assert from 'node:assert/strict';
import { resolveNotebookKernel } from '../resolveNotebookKernel.ts';

const spec = (name, language = 'python') => ({ name, display_name: name, language });
const base = spec('python3');
const geo = spec('geo');
const julia = spec('julia', 'julia');
const available = [base, geo, julia];
assert.equal(resolveNotebookKernel({ kernelspec: geo }, available), geo);
assert.equal(resolveNotebookKernel({ kernelspec: base }, available), undefined);
assert.equal(resolveNotebookKernel({}, available), undefined);
assert.equal(resolveNotebookKernel({}, [julia, geo]), geo);
assert.equal(resolveNotebookKernel({ kernelspec: spec('removed') }, [geo]), undefined);
assert.equal(resolveNotebookKernel({}, []), undefined);
const saved = JSON.parse(JSON.stringify({ kernelspec: base, labnexus_kernel_choice: base.name }));
assert.equal(resolveNotebookKernel(saved, available), base);
