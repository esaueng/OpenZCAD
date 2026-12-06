/** Reads the writer's PDF 1.4 cross-reference table and follows the page tree. */
export function readDrawingPdf(bytes: Uint8Array) {
  const pdf = Buffer.from(bytes).toString('latin1');
  const startXref = Number(pdf.match(/startxref\n(\d+)\n%%EOF\n$/)?.[1]);
  const xref = pdf.slice(startXref).match(/^xref\n0 (\d+)\n/);
  if (!xref) throw new Error('Missing PDF cross-reference table.');
  const entries = pdf.slice(startXref + xref[0].length).split('\n');
  const object = (id: number) => {
    if (id < 1 || id >= Number(xref[1]))
      throw new Error('Invalid PDF reference.');
    const offset = Number(entries[id]?.slice(0, 10));
    const header = `${id} 0 obj\n`;
    if (!pdf.startsWith(header, offset))
      throw new Error('Invalid PDF object offset.');
    const next = Number(entries[id + 1]?.slice(0, 10));
    return pdf.slice(
      offset + header.length,
      Number.isFinite(next) ? next : startXref
    );
  };
  const catalogId = Number(pdf.slice(startXref).match(/\/Root (\d+) 0 R/)?.[1]);
  const tree = object(
    Number(object(catalogId).match(/\/Pages (\d+) 0 R/)?.[1])
  );
  const kids = [
    ...(tree.match(/\/Kids \[([^\]]*)\]/)?.[1] ?? '').matchAll(/(\d+) 0 R/g)
  ];
  if (kids.length !== Number(tree.match(/\/Count (\d+)/)?.[1]))
    throw new Error('Inconsistent PDF page count.');
  return kids.map((child) => {
    const page = object(Number(child[1]));
    const mediaBox = page
      .match(/\/MediaBox \[([^\]]+)\]/)?.[1]
      ?.split(' ')
      .map(Number);
    const contents = object(Number(page.match(/\/Contents (\d+) 0 R/)?.[1]));
    if (!mediaBox || !contents.includes('\nstream\n'))
      throw new Error('Invalid drawing PDF page.');
    return { mediaBox, contents };
  });
}
