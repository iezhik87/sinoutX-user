"""Bounded, offline document extraction. Input bytes on stdin; JSON on stdout."""
import io
import json
import logging
import sys
import zipfile
import xml.etree.ElementTree as ET

MAX_TEXT = 500_000
NS = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
W = '{' + NS['w'] + '}'


def docx(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        if len(infos) > 512 or sum(i.file_size for i in infos) > 16_000_000:
            raise ValueError('document_too_complex')
        info = archive.getinfo('word/document.xml')
        if info.file_size > 8_000_000:
            raise ValueError('document_too_complex')
        xml = archive.read(info)
    if b'<!DOCTYPE' in xml or b'<!ENTITY' in xml:
        raise ValueError('invalid_document')
    root = ET.fromstring(xml)
    lines = []
    def paragraph(node):
        return ''.join((n.text or '') if n.tag == W + 't' else '\t' if n.tag == W + 'tab' else '\n' if n.tag == W + 'br' else '' for n in node.iter()).strip()
    for block in root.find('w:body', NS):
        if block.tag == W + 'p':
            lines.append(paragraph(block))
        elif block.tag == W + 'tbl':
            lines.append('[Table: cells separated by |]')
            for row in block.findall('w:tr', NS):
                # Keep cells together; empty merged cells remain empty rather than
                # inventing values or attaching a grade to a neighbouring row.
                lines.append(' | '.join(' / '.join(paragraph(p) for p in cell.findall('.//w:p', NS)) for cell in row.findall('w:tc', NS)))
            lines.append('[/Table]')
    content = '\n'.join(lines).strip()
    return {'text': content[:MAX_TEXT], 'format': 'docx', 'extractionTruncated': len(content) > MAX_TEXT}


def pdf(data):
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(data), strict=False)
    if reader.is_encrypted:
        raise ValueError('encrypted_document')
    total = len(reader.pages)
    parts, size, read = [], 0, 0
    for index in range(min(total, 60)):
        page = reader.pages[index]
        stream = page.get_contents()
        if stream and len(stream.get_data()) > 8_000_000:
            raise ValueError('document_too_complex')
        value = page.extract_text(extraction_mode='layout', layout_mode_space_vertically=False) or ''
        parts.append(f'[Page {index + 1}]\n' + value)
        size += len(parts[-1]); read += 1
        if size >= MAX_TEXT:
            break
    value = '\n\n'.join(parts)
    if not any(ch.isalnum() for p in parts for ch in p.split('\n', 1)[-1]):
        raise ValueError('ocr_required')
    return {'text': value[:MAX_TEXT], 'format': 'pdf', 'pagesRead': read, 'pagesTotal': total,
            'extractionTruncated': read < total or len(value) > MAX_TEXT}


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    logging.disable(logging.CRITICAL)
    try:
        try:
            import resource
            resource.setrlimit(resource.RLIMIT_AS, (128 * 1024 * 1024,) * 2)
            resource.setrlimit(resource.RLIMIT_CPU, (6, 6))
        except ImportError:
            pass  # Windows development; production Linux enforces both limits.
        data = sys.stdin.buffer.read(2_000_001)
        if len(data) > 2_000_000:
            raise ValueError('response_too_large')
        result = pdf(data) if sys.argv[1] == 'pdf' else docx(data)
        if not result['text'].strip():
            raise ValueError('empty_content')
    except Exception as error:
        code = str(error)
        allowed = {'document_too_complex', 'invalid_document', 'encrypted_document', 'ocr_required', 'response_too_large', 'empty_content'}
        result = {'error': code if code in allowed else 'invalid_document'}
    print(json.dumps(result, ensure_ascii=False))
