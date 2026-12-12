import {
  BufferGeometry, Color, Float32BufferAttribute, Group, Matrix4, Mesh,
  MeshStandardMaterial, ShapeUtils, Vector2, Vector3,
} from 'three';

interface Block {
  code: string;
  address: bigint;
  offset: number;
  size: number;
  schema: number;
  count: number;
}

interface Field {
  offset: number;
  type: string;
  size: number;
}

interface Structure {
  name: string;
  size: number;
  fields: Map<string, Field>;
}

// .blend carries its own C structure layouts in DNA1; never assume fixed offsets.
class BlendData {
  readonly blocks: Block[] = [];
  readonly structures: Structure[] = [];
  private readonly byAddress = new Map<bigint, Block[]>();
  private readonly byName = new Map<string, Structure>();
  private readonly view: DataView;
  private readonly bytes: Uint8Array;
  private readonly little: boolean;
  private readonly pointerSize: number;
  private readonly decoder = new TextDecoder();

  constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer);
    this.bytes = new Uint8Array(buffer);
    if (this.text(0, 7) !== 'BLENDER' || buffer.byteLength < 12) throw new Error('Invalid Blender file header');
    const pointer = this.text(7, 1);
    const endian = this.text(8, 1);
    const version = Number(this.text(9, 3));
    if (!['_', '-'].includes(pointer) || !['v', 'V'].includes(endian) || version < 280 || version >= 400) {
      throw new Error('Blender preview supports Blender 2.80 through 3.6 mesh files. Export other versions as GLB or OBJ.');
    }
    this.pointerSize = pointer === '-' ? 8 : 4;
    this.little = endian === 'v';
    const headerSize = 16 + this.pointerSize;
    let offset = 12;
    while (offset + headerSize <= buffer.byteLength) {
      const size = this.uint(offset + 4);
      const block: Block = {
        code: this.text(offset, 4),
        address: this.pointer(offset + 8),
        schema: this.uint(offset + 8 + this.pointerSize),
        count: this.uint(offset + 12 + this.pointerSize),
        offset: offset + headerSize,
        size,
      };
      this.range(block.offset, size);
      this.blocks.push(block);
      if (block.address !== 0n) {
        const blocks = this.byAddress.get(block.address) ?? [];
        blocks.push(block);
        this.byAddress.set(block.address, blocks);
      }
      offset = block.offset + size;
      if (block.code === 'ENDB') break;
    }
    const dna = this.blocks.find(block => block.code === 'DNA1');
    if (!dna || this.blocks.at(-1)?.code !== 'ENDB') throw new Error('Incomplete Blender file');
    this.readDNA(dna);
  }

  private range(offset: number, size: number) {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset + size > this.bytes.length) {
      throw new Error('Blender data is truncated or contains an invalid offset');
    }
  }

  text(offset: number, length: number) {
    this.range(offset, length);
    const bytes = this.bytes.subarray(offset, offset + length);
    const end = bytes.indexOf(0);
    return this.decoder.decode(end < 0 ? bytes : bytes.subarray(0, end));
  }

  uint(offset: number) { return this.view.getUint32(offset, this.little); }
  int(offset: number) { return this.view.getInt32(offset, this.little); }
  short(offset: number) { return this.view.getInt16(offset, this.little); }
  float(offset: number) {
    const value = this.view.getFloat32(offset, this.little);
    if (!Number.isFinite(value)) throw new Error('Blender mesh contains non-finite coordinates');
    return value;
  }

  pointer(offset: number) {
    return this.pointerSize === 8 ? this.view.getBigUint64(offset, this.little) : BigInt(this.uint(offset));
  }

  structure(name: string) {
    const structure = this.byName.get(name);
    if (!structure) throw new Error(`Missing Blender structure: ${name}`);
    return structure;
  }

  field(structure: string, name: string) {
    const field = this.structure(structure).fields.get(name);
    if (!field) throw new Error(`Unsupported Blender layout: ${structure}.${name}`);
    return field.offset;
  }

  resolve(pointer: bigint, size: number, owner = 0) {
    const candidates = this.byAddress.get(pointer);
    // Blender may reuse temporary legacy-mesh buffers when writing successive IDs.
    const block = candidates?.find(block => block.offset >= owner) ?? candidates?.[0];
    if (!block || size < 0 || size > block.size) throw new Error('Invalid Blender data pointer or array length');
    return block.offset;
  }

  array(base: number, structure: string, field: string, count: number, stride: number) {
    if (count < 0 || count > this.bytes.length / stride) throw new Error('Invalid Blender mesh array length');
    return this.resolve(this.pointer(base + this.field(structure, field)), count * stride, base);
  }

  private readDNA(block: Block) {
    let offset = block.offset;
    const end = offset + block.size;
    const align = () => { offset = Math.ceil(offset / 4) * 4; };
    const tag = (expected: string) => {
      if (this.text(offset, 4) !== expected) throw new Error(`Invalid Blender DNA section: ${expected}`);
      offset += 4;
    };
    const u16 = () => { const value = this.view.getUint16(offset, this.little); offset += 2; return value; };
    const u32 = () => { const value = this.uint(offset); offset += 4; return value; };
    const strings = () => {
      const count = u32();
      if (count > end - offset) throw new Error('Invalid Blender DNA string count');
      const values: string[] = [];
      for (let i = 0; i < count; i++) {
        const start = offset;
        while (offset < end && this.bytes[offset] !== 0) offset++;
        if (offset >= end) throw new Error('Unterminated Blender DNA string');
        values.push(this.text(start, offset - start));
        offset++;
      }
      align();
      return values;
    };
    tag('SDNA');
    tag('NAME');
    const names = strings();
    tag('TYPE');
    const types = strings();
    tag('TLEN');
    const sizes = types.map(() => u16());
    align();
    tag('STRC');
    const count = u32();
    if (count > (end - offset) / 4) throw new Error('Invalid Blender DNA structure count');
    for (let i = 0; i < count; i++) {
      const type = u16();
      const fieldCount = u16();
      if (fieldCount > (end - offset) / 4) throw new Error('Invalid Blender DNA field count');
      const fields = new Map<string, Field>();
      let fieldOffset = 0;
      for (let j = 0; j < fieldCount; j++) {
        const fieldType = u16();
        const name = names[u16()];
        if (!name || types[fieldType] === undefined) throw new Error('Invalid Blender DNA field');
        const length = Array.from(name.matchAll(/\[(\d+)\]/g)).reduce((product, match) => product * Number(match[1]), 1);
        const size = (name.includes('*') ? this.pointerSize : sizes[fieldType]) * length;
        const key = name.replace(/\[.*$/, '').replace(/^\*+/, '');
        fields.set(key, { offset: fieldOffset, type: types[fieldType], size });
        fieldOffset += size;
      }
      if (!types[type] || fieldOffset !== sizes[type]) throw new Error('Unsupported Blender DNA structure alignment');
      const structure = { name: types[type], fields, size: sizes[type] };
      this.structures.push(structure);
      this.byName.set(structure.name, structure);
    }
    if (offset > end) throw new Error('Truncated Blender DNA');
  }

  meshMaterials(base: number) {
    const count = this.short(base + this.field('Mesh', 'totcol'));
    if (!count) return [new MeshStandardMaterial({ color: 0x9caec2 })];
    const pointers = this.array(base, 'Mesh', 'mat', count, this.pointerSize);
    return Array.from({ length: count }, (_, index) => {
      const pointer = this.pointer(pointers + index * this.pointerSize);
      if (pointer === 0n) return new MeshStandardMaterial({ color: 0x9caec2 });
      const material = this.resolve(pointer, this.structure('Material').size);
      const name = material + this.field('Material', 'id') + this.field('ID', 'name');
      const red = material + this.field('Material', 'r');
      const green = material + this.field('Material', 'g');
      const blue = material + this.field('Material', 'b');
      return new MeshStandardMaterial({
        name: this.text(name, 66).slice(2),
        color: new Color(this.float(red), this.float(green), this.float(blue)),
        roughness: this.float(material + this.field('Material', 'roughness')),
        metalness: this.float(material + this.field('Material', 'metallic')),
      });
    });
  }
}

function readMesh(data: BlendData, base: number) {
  const vertexCount = data.int(base + data.field('Mesh', 'totvert'));
  const loopCount = data.int(base + data.field('Mesh', 'totloop'));
  const polygonCount = data.int(base + data.field('Mesh', 'totpoly'));
  const vertexStride = data.structure('MVert').size;
  const loopStride = data.structure('MLoop').size;
  const polygonStride = data.structure('MPoly').size;
  const vertices = data.array(base, 'Mesh', 'mvert', vertexCount, vertexStride);
  const loops = data.array(base, 'Mesh', 'mloop', loopCount, loopStride);
  const polygons = data.array(base, 'Mesh', 'mpoly', polygonCount, polygonStride);
  const positions = new Float32Array(vertexCount * 3);
  for (let i = 0; i < vertexCount; i++) {
    for (let axis = 0; axis < 3; axis++) {
      positions[i * 3 + axis] = data.float(vertices + i * vertexStride + data.field('MVert', 'co') + axis * 4);
    }
  }
  const geometry = new BufferGeometry();
  const indices: number[] = [];
  for (let i = 0; i < polygonCount; i++) {
    const polygon = polygons + i * polygonStride;
    const start = data.int(polygon + data.field('MPoly', 'loopstart'));
    const count = data.int(polygon + data.field('MPoly', 'totloop'));
    if (start < 0 || count < 3 || start + count > loopCount) throw new Error('Invalid Blender polygon');
    const face: number[] = [];
    const points: Vector3[] = [];
    for (let corner = 0; corner < count; corner++) {
      const vertex = data.uint(loops + (start + corner) * loopStride + data.field('MLoop', 'v'));
      if (vertex >= vertexCount) throw new Error('Invalid Blender vertex index');
      face.push(vertex);
      points.push(new Vector3().fromArray(positions, vertex * 3));
    }
    // Project on the dominant plane before ear-clipping concave n-gons.
    const normal = new Vector3();
    for (let j = 0; j < points.length; j++) {
      const a = points[j], b = points[(j + 1) % points.length];
      normal.x += (a.y - b.y) * (a.z + b.z);
      normal.y += (a.z - b.z) * (a.x + b.x);
      normal.z += (a.x - b.x) * (a.y + b.y);
    }
    const axis = Math.abs(normal.x) > Math.abs(normal.y)
      ? (Math.abs(normal.x) > Math.abs(normal.z) ? 'x' : 'z')
      : (Math.abs(normal.y) > Math.abs(normal.z) ? 'y' : 'z');
    const contour = points.map(point => axis === 'x' ? new Vector2(point.y, point.z)
      : axis === 'y' ? new Vector2(point.x, point.z) : new Vector2(point.x, point.y));
    const triangles = ShapeUtils.triangulateShape(contour, []);
    const indexStart = indices.length;
    for (const triangle of triangles) indices.push(...triangle.map(corner => face[corner]));
    geometry.addGroup(indexStart, indices.length - indexStart, Math.max(0, data.short(polygon + data.field('MPoly', 'mat_nr'))));
  }
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return new Mesh(geometry, data.meshMaterials(base));
}

export async function loadBlend(buffer: ArrayBuffer): Promise<Group> {
  if (new Uint8Array(buffer)[0] === 0x1f && new Uint8Array(buffer)[1] === 0x8b) {
    buffer = await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  const data = new BlendData(buffer);
  const group = new Group();
  group.rotation.x = -Math.PI / 2;
  try {
    for (const block of data.blocks) {
      if (block.code !== 'OB') continue;
      const type = data.short(block.offset + data.field('Object', 'type'));
      if (type !== 1) continue;
      const pointer = data.pointer(block.offset + data.field('Object', 'data'));
      const mesh = readMesh(data, data.resolve(pointer, data.structure('Mesh').size));
      const matrixOffset = block.offset + data.field('Object', 'obmat');
      mesh.applyMatrix4(new Matrix4().fromArray(Array.from({ length: 16 }, (_, i) => data.float(matrixOffset + i * 4))));
      mesh.name = data.text(block.offset + data.field('Object', 'id') + data.field('ID', 'name'), 66).slice(2);
      group.add(mesh);
    }
    if (!group.children.length) throw new Error('No supported mesh objects found in this Blender file');
    return group;
  } catch (error) {
    for (const child of group.children) {
      if (child instanceof Mesh) {
        child.geometry.dispose();
        const materials = Array.isArray(child.material) ? child.material : [child.material];
        materials.forEach(material => material.dispose());
      }
    }
    throw error;
  }
}
