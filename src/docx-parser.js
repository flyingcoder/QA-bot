'use strict';

const fs   = require('fs');
const path = require('path');
const JSZip = require('jszip');

const NAMESPACE = {
  w:  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  r:  'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  a:  'http://schemas.openxmlformats.org/drawingml/2006/main',
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  rel: 'http://schemas.openxmlformats.org/package/2006/relationships',
};

/**
 * Parses a .docx file and extracts:
 * - sections (heading + body paragraphs)
 * - comments with their anchored text
 * - images with their filenames
 *
 * @param {string} docxPath - Path to the .docx file
 * @returns {Promise<object>} Parsed content
 */
async function parseDocx(docxPath) {
  const data = fs.readFileSync(docxPath);
  const zip = await JSZip.loadAsync(data);

  // Parse document.xml
  const documentXml = await zip.file('word/document.xml').async('string');

  // Parse comments.xml (may not exist)
  let commentsXml = null;
  if (zip.file('word/comments.xml')) {
    commentsXml = await zip.file('word/comments.xml').async('string');
  }

  // Parse relationships for image references
  let relsXml = null;
  if (zip.file('word/_rels/document.xml.rels')) {
    relsXml = await zip.file('word/_rels/document.xml.rels').async('string');
  }

  // Extract comments
  const comments = commentsXml ? extractComments(commentsXml) : {};

  // Extract image relationships
  const imageRels = relsXml ? extractImageRels(relsXml) : {};

  // Extract images from the zip
  const imageFiles = [];
  for (const [filePath] of Object.entries(zip.files)) {
    if (filePath.startsWith('word/media/')) {
      imageFiles.push(path.basename(filePath));
    }
  }

  // Parse the document structure
  const content = extractContent(documentXml, comments, imageRels);

  return {
    sections: content.sections,
    comments: content.commentAnnotations,
    images: content.images,
    imageFiles,
    allText: content.allText,
    allHeadings: content.allHeadings,
  };
}

/**
 * Extract comments from comments.xml.
 * Returns a map of commentId → { author, text }
 */
function extractComments(xml) {
  const comments = {};
  // Match each <w:comment> element
  const commentRegex = /<w:comment\s[^>]*w:id="(\d+)"[^>]*(?:w:author="([^"]*)")?[^>]*>([\s\S]*?)<\/w:comment>/g;
  let match;
  while ((match = commentRegex.exec(xml)) !== null) {
    const id = match[1];
    const author = match[2] || '';
    const body = match[3];
    // Extract text runs from the comment body
    const text = extractTextFromXml(body);
    comments[id] = { author, text: text.trim() };
  }
  return comments;
}

/**
 * Extract image relationships from document.xml.rels.
 * Returns a map of rId → filename
 */
function extractImageRels(xml) {
  const rels = {};
  const relRegex = /<Relationship\s[^>]*Id="(rId\d+)"[^>]*Target="([^"]*)"[^>]*(?:Type="[^"]*image[^"]*")?[^>]*\/>/g;
  let match;
  while ((match = relRegex.exec(xml)) !== null) {
    const id = match[1];
    const target = match[2];
    if (/\.(png|jpg|jpeg|gif|webp|svg|bmp|avif)$/i.test(target)) {
      rels[id] = path.basename(target);
    }
  }
  // Second pass: also catch relationships where Type contains "image"
  const relRegex2 = /<Relationship[^>]*Id="(rId\d+)"[^>]*Type="[^"]*image[^"]*"[^>]*Target="([^"]*)"[^>]*\/?>/g;
  while ((match = relRegex2.exec(xml)) !== null) {
    rels[match[1]] = path.basename(match[2]);
  }
  return rels;
}

/**
 * Extract text content from XML, stripping all tags.
 */
function extractTextFromXml(xml) {
  // Get all <w:t> text nodes (must match <w:t> or <w:t ...> but NOT <w:top>, <w:tab>, etc.)
  const parts = [];
  const tRegex = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g;
  let match;
  while ((match = tRegex.exec(xml)) !== null) {
    parts.push(decodeXmlEntities(match[1]));
  }
  return parts.join('');
}

/**
 * Main content extractor.
 * Walks through document.xml paragraphs and builds sections.
 */
function extractContent(xml, comments, imageRels) {
  const sections = [];
  const commentAnnotations = [];
  const images = [];
  const allText = [];
  const allHeadings = [];

  // Track which comment ranges are currently open
  // commentRangeStart id → accumulated text
  const openCommentRanges = {};

  // Split document body into paragraphs
  const bodyMatch = xml.match(/<w:body>([\s\S]*)<\/w:body>/);
  if (!bodyMatch) return { sections, commentAnnotations, images, allText, allHeadings };

  const body = bodyMatch[1];

  // Extract paragraphs
  const paragraphs = [];
  const paraRegex = /<w:p[\s>]([\s\S]*?)<\/w:p>/g;
  let pMatch;
  while ((pMatch = paraRegex.exec(body)) !== null) {
    const paraXml = pMatch[1];
    paragraphs.push(paraXml);
  }

  let currentSection = null;

  for (const paraXml of paragraphs) {
    // Detect heading style
    const styleMatch = paraXml.match(/<w:pStyle\s+w:val="([^"]*)"/);
    const style = styleMatch ? styleMatch[1] : '';
    const isHeading = /^Heading|^Title/i.test(style);
    const headingLevel = style.match(/(\d+)$/)?.[1] || (style.toLowerCase() === 'title' ? '1' : null);

    // Extract text from this paragraph
    const paraText = extractTextFromXml(paraXml).trim();

    // Track comment ranges in this paragraph
    const commentStartRegex = /<w:commentRangeStart\s+w:id="(\d+)"/g;
    const commentEndRegex = /<w:commentRangeEnd\s+w:id="(\d+)"/g;
    let csMatch;
    while ((csMatch = commentStartRegex.exec(paraXml)) !== null) {
      openCommentRanges[csMatch[1]] = '';
    }

    // Add text to any open comment ranges
    for (const id of Object.keys(openCommentRanges)) {
      if (paraText) {
        openCommentRanges[id] += (openCommentRanges[id] ? ' ' : '') + paraText;
      }
    }

    // Close comment ranges
    let ceMatch;
    while ((ceMatch = commentEndRegex.exec(paraXml)) !== null) {
      const id = ceMatch[1];
      if (openCommentRanges[id] !== undefined && comments[id]) {
        commentAnnotations.push({
          anchoredText: openCommentRanges[id].trim(),
          comment: comments[id].text,
          author: comments[id].author,
          commentId: id,
        });
        delete openCommentRanges[id];
      }
    }

    // Also handle inline commentReference (comments without range)
    const inlineCommentRegex = /<w:commentReference\s+w:id="(\d+)"/g;
    let icMatch;
    while ((icMatch = inlineCommentRegex.exec(paraXml)) !== null) {
      const id = icMatch[1];
      if (comments[id] && !commentAnnotations.some((c) => c.commentId === id)) {
        commentAnnotations.push({
          anchoredText: paraText,
          comment: comments[id].text,
          author: comments[id].author,
          commentId: id,
        });
      }
    }

    // Detect images in this paragraph
    const imgRegex = /r:embed="(rId\d+)"/g;
    let imgMatch;
    while ((imgMatch = imgRegex.exec(paraXml)) !== null) {
      const rId = imgMatch[1];
      if (imageRels[rId]) {
        // Try to get alt text / description
        const descMatch = paraXml.match(/descr="([^"]*)"/);
        images.push({
          filename: imageRels[rId],
          altText: descMatch ? descMatch[1] : '',
          nearHeading: currentSection?.heading || '',
        });
      }
    }

    // Build sections
    if (isHeading && paraText) {
      // Save previous section
      if (currentSection) {
        sections.push(currentSection);
      }
      currentSection = {
        heading: paraText,
        level: headingLevel ? parseInt(headingLevel, 10) : 2,
        body: [],
      };
      allHeadings.push({ text: paraText, level: headingLevel });
    } else if (paraText) {
      if (currentSection) {
        currentSection.body.push(paraText);
      }
      allText.push(paraText);
    }
  }

  // Don't forget the last section
  if (currentSection) {
    sections.push(currentSection);
  }

  return { sections, commentAnnotations, images, allText, allHeadings };
}

function decodeXmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)));
}

module.exports = { parseDocx };
