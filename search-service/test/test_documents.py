"""Offline extraction regressions; requires the pinned requirements.txt."""
import importlib.util
import io
from pathlib import Path
import unittest
import zipfile
from xml.sax.saxutils import escape

spec = importlib.util.spec_from_file_location('extract_document', Path(__file__).resolve().parents[1] / 'extract_document.py')
extractor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(extractor)


def archive(xml):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr('word/document.xml', xml)
    return out.getvalue()


def paragraph(value):
    return '<w:p><w:r><w:t>' + escape(value) + '</w:t></w:r></w:p>'


class Documents(unittest.TestCase):
    def test_docx_preserves_cyrillic_row_cell_order_and_document_order(self):
        rows = [['Должность', 'Категория', 'Разряд'], ['Педагог дополнительного образования', 'Без категории', '6'], ['', 'Высшая', '9']]
        table = '<w:tbl>' + ''.join('<w:tr>' + ''.join('<w:tc>' + paragraph(c) + '</w:tc>' for c in r) + '</w:tr>' for r in rows) + '</w:tbl>'
        value = extractor.docx(archive('<w:document xmlns:w="' + extractor.NS['w'] + '"><w:body>' + paragraph('Приложение 1') + table + paragraph('Следующий раздел') + '</w:body></w:document>'))
        self.assertIn('Педагог дополнительного образования | Без категории | 6\n | Высшая | 9', value['text'])
        self.assertLess(value['text'].index('Приложение 1'), value['text'].index('Должность'))
        self.assertLess(value['text'].index('[/Table]'), value['text'].index('Следующий раздел'))
        self.assertFalse(value['extractionTruncated'])

    def test_docx_rejects_entities_and_zip_expansion(self):
        with self.assertRaisesRegex(ValueError, 'invalid_document'):
            extractor.docx(archive('<!DOCTYPE x [<!ENTITY x "unsafe">]><x/>'))
        with self.assertRaisesRegex(ValueError, 'document_too_complex'):
            extractor.docx(archive('x' * 8_000_001))

    def test_pdf_preserves_columns_and_marks_page(self):
        from pypdf import PdfWriter
        from pypdf.generic import DictionaryObject, NameObject, DecodedStreamObject
        writer = PdfWriter()
        page = writer.add_blank_page(width=600, height=800)
        font = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'), NameObject('/BaseFont'): NameObject('/Helvetica')})
        page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): writer._add_object(font)})})
        stream = DecodedStreamObject()
        stream.set_data(b'BT /F1 12 Tf 40 740 Td (Category) Tj 300 0 Td (Grade) Tj -300 -20 Td (Highest) Tj 300 0 Td (9) Tj ET')
        page[NameObject('/Contents')] = writer._add_object(stream)
        output = io.BytesIO(); writer.write(output)
        result = extractor.pdf(output.getvalue())
        self.assertIn('[Page 1]', result['text'])
        self.assertRegex(result['text'], r'Highest +9')
        self.assertEqual(result['pagesTotal'], 1)

    def test_image_only_pdf_is_not_a_successful_read(self):
        from pypdf import PdfWriter
        writer = PdfWriter(); writer.add_blank_page(width=600, height=800)
        output = io.BytesIO(); writer.write(output)
        with self.assertRaisesRegex(ValueError, 'ocr_required'):
            extractor.pdf(output.getvalue())


if __name__ == '__main__':
    unittest.main()
