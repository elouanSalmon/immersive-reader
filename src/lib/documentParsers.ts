import type { ParsedBook } from './types';

type XmlLike = Record<string, unknown>;
type ManifestItem = { path: string; mediaType: string; properties: string };

function normalizeText(text: string): string {
  return text
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function makeBookId(file: File): string {
  const safeName = file.name.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safeName}-${file.size}-${file.lastModified}`;
}

function stripHtml(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  return normalizeText(doc.body.textContent ?? '');
}

function resolvePath(basePath: string, relativePath: string): string {
  const baseParts = basePath.split('/').slice(0, -1);
  const relParts = relativePath.split('/');

  for (const segment of relParts) {
    if (!segment || segment === '.') continue;
    if (segment === '..') baseParts.pop();
    else baseParts.push(segment);
  }

  return baseParts.join('/');
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;

  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary);
}

async function toDataUrl(raw: Uint8Array, mimeType: string): Promise<string> {
  return `data:${mimeType};base64,${uint8ToBase64(raw)}`;
}

async function parseEpub(file: File): Promise<ParsedBook> {
  const [{ default: JSZip }, { XMLParser }] = await Promise.all([import('jszip'), import('fast-xml-parser')]);
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const xmlParser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
  });

  const containerRaw = await zip.file('META-INF/container.xml')?.async('text');
  if (!containerRaw) throw new Error('EPUB invalide: container.xml introuvable.');

  const containerXml = xmlParser.parse(containerRaw) as XmlLike;
  const opfPath =
    ((containerXml?.container as XmlLike)?.rootfiles as XmlLike)?.rootfile &&
    (((containerXml.container as XmlLike).rootfiles as XmlLike).rootfile as XmlLike)['full-path'];

  if (!opfPath || typeof opfPath !== 'string') throw new Error('EPUB invalide: OPF introuvable.');

  const opfRaw = await zip.file(opfPath)?.async('text');
  if (!opfRaw) throw new Error(`EPUB invalide: ${opfPath} introuvable.`);

  const opfXml = (xmlParser.parse(opfRaw) as XmlLike)?.package as XmlLike;

  const manifestRaw = (opfXml?.manifest as XmlLike)?.item;
  const manifestEntries = Array.isArray(manifestRaw) ? manifestRaw : manifestRaw ? [manifestRaw] : [];
  const manifest = new Map<string, ManifestItem>();

  for (const item of manifestEntries) {
    const entry = item as XmlLike;
    const id = entry.id;
    const href = entry.href;

    if (typeof id === 'string' && typeof href === 'string') {
      manifest.set(id, {
        path: resolvePath(opfPath, href),
        mediaType: String(entry['media-type'] ?? 'application/octet-stream'),
        properties: String(entry.properties ?? ''),
      });
    }
  }

  const spineRaw = (opfXml?.spine as XmlLike)?.itemref;
  const spineEntries = Array.isArray(spineRaw) ? spineRaw : spineRaw ? [spineRaw] : [];

  const sections: string[] = [];
  for (const itemRef of spineEntries) {
    const idRef = String((itemRef as XmlLike)?.idref ?? '');
    if (!idRef) continue;
    const manifestItem = manifest.get(idRef);
    if (!manifestItem) continue;
    const sectionRaw = await zip.file(manifestItem.path)?.async('text');
    if (!sectionRaw) continue;
    sections.push(stripHtml(sectionRaw));
  }

  const metadata = (opfXml?.metadata as XmlLike) ?? {};
  const titleCandidate =
    (typeof metadata['dc:title'] === 'string' && metadata['dc:title']) ||
    (typeof metadata.title === 'string' && metadata.title) ||
    file.name.replace(/\.epub$/i, '');

  const metaRaw = (metadata.meta as XmlLike[] | XmlLike | undefined) ?? [];
  const metaEntries = Array.isArray(metaRaw) ? metaRaw : [metaRaw];
  const declaredCoverId = metaEntries.find((item) => String((item as XmlLike).name ?? '') === 'cover') as
    | XmlLike
    | undefined;

  let coverItem: ManifestItem | undefined;
  if (declaredCoverId) {
    const coverId = String(declaredCoverId.content ?? '');
    coverItem = manifest.get(coverId);
  }

  if (!coverItem) {
    coverItem = [...manifest.values()].find((item) => item.properties.includes('cover-image'));
  }

  let coverUrl: string | null = null;
  if (coverItem) {
    const coverRaw = await zip.file(coverItem.path)?.async('uint8array');
    if (coverRaw) {
      coverUrl = await toDataUrl(coverRaw, coverItem.mediaType);
    }
  }

  return {
    id: makeBookId(file),
    title: titleCandidate,
    sourceName: file.name,
    text: normalizeText(sections.join('\n\n')),
    coverUrl,
  };
}

async function parsePdf(file: File): Promise<ParsedBook> {
  const [{ getDocument, GlobalWorkerOptions }, { default: workerSrc }] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/build/pdf.worker.mjs?url'),
  ]);

  GlobalWorkerOptions.workerSrc = workerSrc;

  const pdf = await getDocument({ data: await file.arrayBuffer() }).promise;
  const pages: string[] = [];
  let coverUrl: string | null = null;

  for (let i = 1; i <= pdf.numPages; i += 1) {
    const page = await pdf.getPage(i);
    if (i === 1) {
      const viewport = page.getViewport({ scale: 0.65 });
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      if (context) {
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: context, viewport }).promise;
        coverUrl = canvas.toDataURL('image/jpeg', 0.8);
      }
    }
    const content = await page.getTextContent();
    const line = content.items
      .map((item: unknown) => {
        const maybe = item as { str?: string };
        return maybe.str ?? '';
      })
      .join(' ')
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (line) pages.push(line);
  }

  return {
    id: makeBookId(file),
    title: file.name.replace(/\.pdf$/i, ''),
    sourceName: file.name,
    text: normalizeText(pages.join('\n\n')),
    coverUrl,
  };
}

async function parseTextLike(file: File): Promise<ParsedBook> {
  const raw = await file.text();
  const isHtml = /\.(html?|xhtml)$/i.test(file.name);

  return {
    id: makeBookId(file),
    title: file.name.replace(/\.[^.]+$/, ''),
    sourceName: file.name,
    text: isHtml ? stripHtml(raw) : normalizeText(raw),
  };
}

export async function parseBook(file: File): Promise<ParsedBook> {
  const extension = (file.name.split('.').pop() ?? '').toLowerCase();

  if (extension === 'epub') return parseEpub(file);
  if (extension === 'pdf') return parsePdf(file);
  if (['txt', 'md', 'html', 'htm', 'xhtml'].includes(extension)) return parseTextLike(file);

  throw new Error(
    `Format non pris en charge: .${extension || 'inconnu'}. Formats supportés: epub, pdf, txt, md, html, htm, xhtml.`,
  );
}
