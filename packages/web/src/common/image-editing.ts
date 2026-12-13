import { MAX_EDIT_BYTES } from './editing';
import { t } from './Localization';

export const MAX_IMAGE_DIMENSION = 8192;
export const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;
export const MAX_IMAGE_OPERATIONS = 40;
export type ImageOperation =
  | { kind: 'rotate'; direction: 1 | -1 }
  | { kind: 'flip'; axis: 'horizontal' | 'vertical' }
  | { kind: 'resize'; width: number; height: number }
  | { kind: 'crop'; x: number; y: number; width: number; height: number };

function dimensions(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION || width * height > MAX_IMAGE_PIXELS) {
    throw new Error(t('editing-image-dimensions', 'Use positive integer dimensions up to 8192 per side and 16,777,216 pixels.'));
  }
}

function imageHeader(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 33 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) {
    if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) throw new Error(t('editing-image-invalid', 'Invalid PNG or JPEG image.'));
    const size = { width: view.getUint32(16), height: view.getUint32(20) };
    dimensions(size.width, size.height);
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const length = view.getUint32(offset);
      if (length > bytes.length - offset - 12) break;
      const type = view.getUint32(offset + 4);
      if (type === 0x6163544c) throw new Error(t('editing-image-animation', 'Animated or multi-picture images are read-only.'));
      if (type === 0x49454e44 && length === 0) return size;
      offset += length + 12;
    }
  } else if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    let size: { width: number; height: number } | null = null;
    while (offset < bytes.length && bytes[offset] === 0xff) {
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda) { if (size) return size; break; }
      if (marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;
      const length = view.getUint16(offset);
      if (length < 2 || length > bytes.length - offset) break;
      if (marker === 0xe2 && length >= 6 && view.getUint32(offset + 2) === 0x4d504600) {
        throw new Error(t('editing-image-animation', 'Animated or multi-picture images are read-only.'));
      }
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 8) {
        size = { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
        dimensions(size.width, size.height);
      }
      offset += length;
    }
  }
  throw new Error(t('editing-image-invalid', 'Invalid PNG or JPEG image.'));
}

export async function openRasterImage(file: File) {
  if (file.size > MAX_EDIT_BYTES) throw new Error(t('editing-image-size', 'Image editing inputs and PNG exports are limited to 5 MB.'));
  imageHeader(new Uint8Array(await file.arrayBuffer()));
  const bitmap = await createImageBitmap(file);
  try { dimensions(bitmap.width, bitmap.height); return bitmap; }
  catch (error) { bitmap.close(); throw error; }
}

function canvas(width: number, height: number) {
  dimensions(width, height);
  const result = document.createElement('canvas');
  result.width = width;
  result.height = height;
  return result;
}

function context(canvas: HTMLCanvasElement) {
  const result = canvas.getContext('2d');
  if (!result) {
    canvas.width = canvas.height = 0;
    throw new Error(t('editing-image-canvas', 'The image canvas is unavailable.'));
  }
  return result;
}

export function renderRaster(bitmap: ImageBitmap, operations: readonly ImageOperation[]) {
  if (operations.length > MAX_IMAGE_OPERATIONS) throw new Error(t('editing-image-operation-limit', 'Up to 40 transforms per session. Reopen the downloaded PNG to continue.'));
  let current = canvas(bitmap.width, bitmap.height);
  try {
    context(current).drawImage(bitmap, 0, 0);
    for (const operation of operations) {
      let width = current.width;
      let height = current.height;
      if (operation.kind === 'rotate') [width, height] = [height, width];
      if (operation.kind === 'resize' || operation.kind === 'crop') {
        width = operation.width;
        height = operation.height;
      }
      if (operation.kind === 'crop' && (!Number.isInteger(operation.x) || !Number.isInteger(operation.y)
        || operation.x < 0 || operation.y < 0 || operation.x + width > current.width || operation.y + height > current.height)) {
        throw new Error(t('editing-image-crop-bounds', 'The crop rectangle must be inside the current image.'));
      }
      const next = canvas(width, height);
      const drawing = context(next);
      if (operation.kind === 'rotate') {
        drawing.translate(operation.direction === 1 ? width : 0, operation.direction === -1 ? height : 0);
        drawing.rotate(operation.direction * Math.PI / 2);
      } else if (operation.kind === 'flip') {
        drawing.translate(operation.axis === 'horizontal' ? width : 0, operation.axis === 'vertical' ? height : 0);
        drawing.scale(operation.axis === 'horizontal' ? -1 : 1, operation.axis === 'vertical' ? -1 : 1);
      }
      if (operation.kind === 'crop') drawing.drawImage(current, operation.x, operation.y, width, height, 0, 0, width, height);
      else if (operation.kind === 'resize') drawing.drawImage(current, 0, 0, width, height);
      else drawing.drawImage(current, 0, 0);
      current.width = current.height = 0;
      current = next;
    }
    return current;
  } catch (error) { current.width = current.height = 0; throw error; }
}

export async function exportRaster(canvas: HTMLCanvasElement, original: File) {
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(result => {
    if (result) resolve(result);
    else reject(new Error(t('editing-image-export', 'PNG export failed. The original image is unchanged.')));
  }, 'image/png'));
  if (blob.size > MAX_EDIT_BYTES) throw new Error(t('editing-image-size', 'Image editing inputs and PNG exports are limited to 5 MB.'));
  const name = /\.png$/i.test(original.name) ? original.name : `${original.name.replace(/\.[^.]+$/, '')}.png`;
  return new File([blob], name, { type: 'image/png' });
}
