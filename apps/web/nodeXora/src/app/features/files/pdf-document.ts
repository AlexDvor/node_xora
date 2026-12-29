import { init, type WrappedPdfiumModule } from '@embedpdf/pdfium';

const textObject = 1;
const imageObject = 3;
const bgraBitmap = 4;
const maxPagePixels = 1200;

export type PdfItem = {
  index: number;
  kind: 'text' | 'image';
  text: string;
  bounds: { left: number; top: number; width: number; height: number } | null;
};
export type PdfPage = {
  count: number;
  width: number;
  height: number;
  pixels: Uint8ClampedArray<ArrayBuffer>;
  items: PdfItem[];
};
export type PdfChange =
  | { kind: 'text'; index: number; text: string }
  | { kind: 'image'; index: number; image: ImageData };

let runtime: Promise<WrappedPdfiumModule> | undefined;

export async function openPdfium() {
  if (!runtime) {
    const url = new URL('assets/pdfium/pdfium.wasm', document.baseURI).href;
    runtime = init({ locateFile: () => url })
      .then((sdk) => {
        sdk.PDFiumExt_Init();
        return sdk;
      })
      .catch((error: unknown) => {
        runtime = undefined;
        throw error;
      });
  }
  return new PdfDocument(await runtime);
}

export class PdfDocument {
  private readonly sdk: WrappedPdfiumModule;

  constructor(sdk: WrappedPdfiumModule) {
    this.sdk = sdk;
  }

  private memory<T>(size: number, use: (pointer: number) => T): T {
    const { malloc, free } = this.sdk.pdfium.wasmExports;
    const pointer = malloc(size);
    if (!pointer) throw new Error('The PDF editor ran out of memory.');
    try {
      return use(pointer);
    } finally {
      free(pointer);
    }
  }

  private page<T>(
    source: Uint8Array<ArrayBuffer>,
    index: number,
    use: (document: number, page: number, count: number) => T,
  ): T {
    const sdk = this.sdk;
    return this.memory(source.length, (pointer) => {
      sdk.pdfium.HEAPU8.set(source, pointer);
      const document = sdk.FPDF_LoadMemDocument(pointer, source.length, '');
      if (!document) throw new Error('This PDF could not be opened for editing.');
      try {
        if (sdk.EPDF_IsEncrypted(document) || sdk.FPDF_GetSignatureCount(document) > 0)
          throw new Error('Encrypted and digitally signed PDFs are available for viewing only.');
        const count = sdk.FPDF_GetPageCount(document);
        const page = index >= 0 && index < count ? sdk.FPDF_LoadPage(document, index) : 0;
        if (!page) throw new Error('This PDF page is unavailable.');
        try {
          return use(document, page, count);
        } finally {
          sdk.FPDF_ClosePage(page);
        }
      } finally {
        sdk.FPDF_CloseDocument(document);
      }
    });
  }

  private textOnPage(page: number, object: number) {
    const sdk = this.sdk;
    const textPage = sdk.FPDFText_LoadPage(page);
    if (!textPage) return '';
    try {
      return this.objectText(object, textPage);
    } finally {
      sdk.FPDFText_ClosePage(textPage);
    }
  }

  private bounds(page: number, object: number, width: number, height: number) {
    const sdk = this.sdk;
    return this.memory(16, (pointer) => {
      if (!sdk.FPDFPageObj_GetBounds(object, pointer, pointer + 4, pointer + 8, pointer + 12))
        return null;
      const left = sdk.pdfium.getValue(pointer, 'float');
      const bottom = sdk.pdfium.getValue(pointer + 4, 'float');
      const right = sdk.pdfium.getValue(pointer + 8, 'float');
      const top = sdk.pdfium.getValue(pointer + 12, 'float');
      const points = [
        [left, bottom],
        [left, top],
        [right, bottom],
        [right, top],
      ].flatMap(([x, y]) =>
        sdk.FPDF_PageToDevice(page, 0, 0, width, height, 0, x, y, pointer, pointer + 4)
          ? [
              {
                x: sdk.pdfium.getValue(pointer, 'i32') / width,
                y: sdk.pdfium.getValue(pointer + 4, 'i32') / height,
              },
            ]
          : [],
      );
      if (points.length !== 4) return null;
      const x = Math.max(0, Math.min(...points.map((point) => point.x)));
      const y = Math.max(0, Math.min(...points.map((point) => point.y)));
      const endX = Math.min(1, Math.max(...points.map((point) => point.x)));
      const endY = Math.min(1, Math.max(...points.map((point) => point.y)));
      return endX > x && endY > y
        ? { left: x * 100, top: y * 100, width: (endX - x) * 100, height: (endY - y) * 100 }
        : null;
    });
  }

  render(source: Uint8Array<ArrayBuffer>, index: number): PdfPage {
    const sdk = this.sdk;
    return this.page(source, index, (_document, page, count) => {
      const pageWidth = sdk.FPDF_GetPageWidthF(page);
      const pageHeight = sdk.FPDF_GetPageHeightF(page);
      if (!(pageWidth > 0 && pageHeight > 0)) throw new Error('This PDF page has an invalid size.');
      const scale = maxPagePixels / Math.max(pageWidth, pageHeight);
      const width = Math.max(1, Math.round(pageWidth * scale));
      const height = Math.max(1, Math.round(pageHeight * scale));
      const bitmap = sdk.FPDFBitmap_CreateEx(width, height, bgraBitmap, 0, 0);
      if (!bitmap) throw new Error('This PDF page could not be rendered.');
      let pixels: Uint8ClampedArray<ArrayBuffer>;
      try {
        sdk.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
        sdk.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 1);
        const data = sdk.pdfium.HEAPU8;
        const offset = sdk.FPDFBitmap_GetBuffer(bitmap);
        const stride = sdk.FPDFBitmap_GetStride(bitmap);
        pixels = new Uint8ClampedArray(width * height * 4);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const from = offset + y * stride + x * 4;
            const to = (y * width + x) * 4;
            pixels[to] = data[from + 2];
            pixels[to + 1] = data[from + 1];
            pixels[to + 2] = data[from];
            pixels[to + 3] = 255;
          }
        }
      } finally {
        sdk.FPDFBitmap_Destroy(bitmap);
      }
      const items: PdfItem[] = [];
      const countObjects = sdk.FPDFPage_CountObjects(page);
      const textPage = sdk.FPDFText_LoadPage(page);
      try {
        for (let index = 0; index < countObjects; index++) {
          const object = sdk.FPDFPage_GetObject(page, index);
          const type = sdk.FPDFPageObj_GetType(object);
          if (type !== textObject && type !== imageObject) continue;
          const text = type === textObject && textPage ? this.objectText(object, textPage) : '';
          if (type === textObject && !text.trim()) continue;
          items.push({
            index,
            kind: type === textObject ? 'text' : 'image',
            text,
            bounds: this.bounds(page, object, width, height),
          });
        }
      } finally {
        if (textPage) sdk.FPDFText_ClosePage(textPage);
      }
      return { count, width, height, pixels, items };
    });
  }

  private objectText(object: number, textPage: number) {
    const sdk = this.sdk;
    const length = sdk.FPDFTextObj_GetText(object, textPage, 0, 0);
    if (length <= 2 || length > 65536) return '';
    return this.memory(length, (pointer) => {
      if (sdk.FPDFTextObj_GetText(object, textPage, pointer, length) !== length) return '';
      return new TextDecoder('utf-16le').decode(
        sdk.pdfium.HEAPU8.subarray(pointer, pointer + length - 2),
      );
    });
  }

  private replaceImage(page: number, object: number, image: ImageData) {
    const sdk = this.sdk;
    return this.memory(image.data.length, (pointer) => {
      const memory = sdk.pdfium.HEAPU8;
      for (let i = 0; i < image.data.length; i += 4) {
        memory[pointer + i] = image.data[i + 2];
        memory[pointer + i + 1] = image.data[i + 1];
        memory[pointer + i + 2] = image.data[i];
        memory[pointer + i + 3] = image.data[i + 3];
      }
      const bitmap = sdk.FPDFBitmap_CreateEx(
        image.width,
        image.height,
        bgraBitmap,
        pointer,
        image.width * 4,
      );
      if (!bitmap) return false;
      try {
        return this.memory(4, (pages) => {
          sdk.pdfium.setValue(pages, page, 'i32');
          return sdk.FPDFImageObj_SetBitmap(pages, 1, object, bitmap);
        });
      } finally {
        sdk.FPDFBitmap_Destroy(bitmap);
      }
    });
  }

  change(source: Uint8Array<ArrayBuffer>, index: number, change: PdfChange) {
    const sdk = this.sdk;
    const result = this.page(source, index, (document, page) => {
      const object = sdk.FPDFPage_GetObject(page, change.index);
      const expected = change.kind === 'text' ? textObject : imageObject;
      if (sdk.FPDFPageObj_GetType(object) !== expected)
        throw new Error('The selected PDF object is unavailable.');
      if (change.kind === 'text') {
        const size = (change.text.length + 1) * 2;
        const changed = this.memory(size, (pointer) => {
          sdk.pdfium.stringToUTF16(change.text, pointer, size);
          return sdk.FPDFText_SetText(object, pointer);
        });
        if (!changed) throw new Error('The original PDF font cannot encode this text.');
      } else if (!this.replaceImage(page, object, change.image)) {
        throw new Error('The selected image could not be replaced.');
      }
      if (!sdk.FPDFPage_GenerateContent(page))
        throw new Error('PDFium could not update this page.');
      const writer = sdk.PDFiumExt_OpenFileWriter();
      if (!writer) throw new Error('PDFium could not create the edited file.');
      try {
        if (!sdk.PDFiumExt_SaveAsCopy(document, writer))
          throw new Error('PDFium could not save the edited file.');
        const size = sdk.PDFiumExt_GetFileWriterSize(writer);
        if (!size || size > 16 * 1024 * 1024) throw new Error('The edited PDF exceeds 16 MiB.');
        return this.memory(size, (pointer) => {
          if (sdk.PDFiumExt_GetFileWriterData(writer, pointer, size) !== size)
            throw new Error('The edited PDF could not be read.');
          return sdk.pdfium.HEAPU8.slice(pointer, pointer + size);
        });
      } finally {
        sdk.PDFiumExt_CloseFileWriter(writer);
      }
    });
    if (change.kind === 'text') {
      const matches = this.page(result, index, (_document, page) => {
        const object = sdk.FPDFPage_GetObject(page, change.index);
        return this.textOnPage(page, object) === change.text;
      });
      if (!matches) throw new Error('The original PDF font could not preserve this text.');
    }
    return result;
  }
}
