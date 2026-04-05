'use strict';

/**
 * Creates a test .docx file with headings, content, comments, and images
 * that we can use to test the page-qa tool against a real site.
 */

const JSZip = require('jszip');
const fs = require('fs');

const zip = new JSZip();

// Content types
zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>
</Types>`);

// Package relationships
zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);

// Document relationships
zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>
</Relationships>`);

// Comments - simulating real Google Docs comments
zip.file('word/comments.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="1" w:author="QA Team">
    <w:p><w:r><w:t>link to /interlock-sealing/</w:t></w:r></w:p>
  </w:comment>
  <w:comment w:id="2" w:author="QA Team">
    <w:p><w:r><w:t>link to /pressure-washing/</w:t></w:r></w:p>
  </w:comment>
  <w:comment w:id="3" w:author="QA Team">
    <w:p><w:r><w:t>link to /this-page-doesnt-exist/</w:t></w:r></w:p>
  </w:comment>
</w:comments>`);

// Document body — simulates a page about concrete sealing
zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Concrete Sealing Services</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>We specialize in cleaning, sealing and restoring any concrete surface including driveways, patios, pool decks and walkways.</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:t>Our Concrete Sealing Process</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>Our process includes power washing, crack repair, and applying premium concrete sealant to protect your surfaces from weather damage.</w:t></w:r>
    </w:p>
    <w:p>
      <w:commentRangeStart w:id="1"/>
      <w:r><w:t>interlock sealing</w:t></w:r>
      <w:commentRangeEnd w:id="1"/>
      <w:r><w:commentReference w:id="1"/></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:t>Pressure Washing</w:t></w:r>
    </w:p>
    <w:p>
      <w:commentRangeStart w:id="2"/>
      <w:r><w:t>pressure washing</w:t></w:r>
      <w:commentRangeEnd w:id="2"/>
      <w:r><w:commentReference w:id="2"/></w:r>
      <w:r><w:t> is included with every concrete sealing project.</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:t>This Heading Does Not Exist On The Live Page</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>This paragraph contains text that definitely does not appear on the concrete sealing page of Just Sealing website. Lorem ipsum dolor sit amet testing.</w:t></w:r>
    </w:p>
    <w:p>
      <w:commentRangeStart w:id="3"/>
      <w:r><w:t>fake service page</w:t></w:r>
      <w:commentRangeEnd w:id="3"/>
      <w:r><w:commentReference w:id="3"/></w:r>
    </w:p>
  </w:body>
</w:document>`);

zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true })
  .pipe(fs.createWriteStream('content/test-concrete-sealing.docx'))
  .on('finish', () => {
    console.log('Created content/test-concrete-sealing.docx');
    console.log('\nRun the test with:');
    console.log('  node src/page-qa-cli.js https://justsealing.com/concrete-sealing/ content/test-concrete-sealing.docx');
  });
