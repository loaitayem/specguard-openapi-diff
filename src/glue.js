'use strict';
// Browser glue for the SpecGuard core: one compareSpecs() call plus the three demo presets.
const { parseOpenApiSpec } = require('./specParser');
const { diffOpenApiSpecs, formatDiffMarkdown } = require('./diffEngine');

const MAX_CHARS = 300000;

function parseSide(side, text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { error: { side, line: 1, message: 'Spec is empty.' } };
  }
  if (text.length > MAX_CHARS) {
    return { error: { side, line: 1, message: `Spec is larger than ${MAX_CHARS} characters.` } };
  }
  const fileName = side === 'base' ? 'base.yaml' : 'head.yaml';
  const parsed = parseOpenApiSpec(text, { fileName });
  if (!parsed.ok) {
    const e = parsed.errors[0] || {};
    return { error: { side, line: e.line || 1, message: e.message || 'Could not parse the spec.' } };
  }
  const d = parsed.data;
  if (!d || typeof d !== 'object' || Array.isArray(d) || (typeof d.openapi !== 'string' && typeof d.openapi !== 'number')) {
    return { error: { side, line: 1, message: 'Not an OpenAPI 3.x document: the top-level "openapi" field is missing.' } };
  }
  return { parsed, fileName };
}

function compareSpecs(baseText, headText) {
  const a = parseSide('base', baseText);
  const b = parseSide('head', headText);
  const errors = [a.error, b.error].filter(Boolean);
  if (errors.length) return { ok: false, errors, result: null, markdown: '' };
  const result = diffOpenApiSpecs(a.parsed.data, b.parsed.data, {
    baseLineMap: a.parsed.lineMap,
    candidateLineMap: b.parsed.lineMap,
    baseFile: a.fileName,
    candidateFile: b.fileName,
  });
  return { ok: true, errors: [], result, markdown: formatDiffMarkdown(result) };
}

const BASE = `openapi: 3.0.3
info:
  title: Orders API
  version: 1.0.0
paths:
  /orders:
    get:
      parameters:
        - name: status
          in: query
          schema:
            type: string
            enum: [open, paid, shipped]
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  id: {type: string}
                  total: {type: number}
                  currency: {type: string}
  /orders/{id}:
    delete:
      parameters:
        - name: id
          in: path
          required: true
          schema: {type: string}
      responses:
        '204':
          description: Deleted
`;

const BREAKING_HEAD = `openapi: 3.0.3
info:
  title: Orders API
  version: 2.0.0
paths:
  /orders:
    get:
      parameters:
        - name: status
          in: query
          schema:
            type: string
            enum: [open, paid]
        - name: tenant
          in: query
          required: true
          schema: {type: string}
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  id: {type: string}
                  total: {type: number}
`;

const COMPAT_HEAD = `openapi: 3.0.3
info:
  title: Orders API
  version: 1.1.0
paths:
  /orders:
    get:
      parameters:
        - name: status
          in: query
          schema:
            type: string
            enum: [open, paid, shipped, refunded]
        - name: limit
          in: query
          schema: {type: integer}
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  id: {type: string}
                  total: {type: number}
                  currency: {type: string}
                  createdAt: {type: string}
  /orders/{id}:
    delete:
      parameters:
        - name: id
          in: path
          required: true
          schema: {type: string}
      responses:
        '204':
          description: Deleted
  /refunds:
    get:
      responses:
        '200':
          description: OK
`;

const PRESETS = {
  breaking: { label: 'Breaking API Release', base: BASE, head: BREAKING_HEAD },
  compatible: { label: 'Backward-Compatible Feature Release', base: BASE, head: COMPAT_HEAD },
  malformed: { label: 'Malformed Spec Error', base: BASE, head: 'openapi: 3.0.3\ninfo: [unclosed\npaths:\n  /orders: {get: \n' },
};

module.exports = { compareSpecs, PRESETS, MAX_CHARS };
