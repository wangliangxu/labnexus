import type { KernelSpec, NotebookMetadata } from '../../types/jupyter';

export function resolveNotebookKernel(metadata: NotebookMetadata, specs: KernelSpec[]) {
  const name = metadata.kernelspec?.name;
  const exact = specs.find(spec => spec.name === name);
  const language = (metadata.kernelspec?.language || metadata.language_info?.name ||
    (!name || name === 'python3' ? 'python' : '')).toLowerCase();
  const compatible = specs.filter(spec => spec.language?.toLowerCase() === language);
  if (exact && (name !== 'python3' || metadata.labnexus_kernel_choice === name ||
    compatible.length <= 1)) return exact;
  if (!name || name === 'python3') {
    if (compatible.length === 1) return compatible[0];
  }
  return undefined;
}
