import wabt from 'wabt';
import { MAX_EDIT_BYTES } from './editing';
import { t } from './Localization';

let modulePromise: ReturnType<typeof wabt> | null = null;

async function module() {
  modulePromise ??= wabt();
  return modulePromise.catch(error => { modulePromise = null; throw error; });
}

export async function wasmSource(file: File, editing = true) {
  if (editing && file.size > MAX_EDIT_BYTES) throw new Error(t('editing-size-limit', 'Source editing is limited to 5 MB; the original will not be truncated.'));
  const bytes = new Uint8Array(await file.arrayBuffer());
  const library = await module();
  const document = library.readWasm(bytes, { readDebugNames: true });
  try {
    document.validate();
    const source = document.toText({ foldExprs: false, inlineExport: false });
    if (editing && new TextEncoder().encode(source).byteLength > MAX_EDIT_BYTES) {
      throw new Error(t('editing-size-limit', 'Source editing is limited to 5 MB; the original will not be truncated.'));
    }
    return source;
  } finally { document.destroy(); }
}

export async function compileWasm(source: string, original: File) {
  if (new TextEncoder().encode(source).byteLength > MAX_EDIT_BYTES) {
    throw new Error(t('editing-size-limit', 'Source editing is limited to 5 MB; the original will not be truncated.'));
  }
  const library = await module();
  const document = library.parseWat(original.name, source);
  try {
    document.resolveNames();
    document.validate();
    const bytes = new Uint8Array(document.toBinary({ canonicalize_lebs: true, write_debug_names: true }).buffer);
    if (bytes.byteLength > MAX_EDIT_BYTES) throw new Error(t('editing-wasm-size', 'Compiled WebAssembly is limited to 5 MB.'));
    if (!WebAssembly.validate(bytes)) throw new Error(t('editing-wasm-invalid', 'The compiled module is not supported by this browser.'));
    return new File([bytes], original.name, { type: 'application/wasm' });
  } finally { document.destroy(); }
}
