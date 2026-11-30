export const DEFAULT_NAME_FORMAT = 'urn:oasis:names:tc:SAML:2.0:attrname-format:unspecified';
export const STANDARD_NAME_FORMATS = [
  DEFAULT_NAME_FORMAT,
  'urn:oasis:names:tc:SAML:2.0:attrname-format:uri',
  'urn:oasis:names:tc:SAML:2.0:attrname-format:basic',
] as const;
export const MAX_CUSTOM_ATTRIBUTES = 100;
export const DEFAULT_ATTRIBUTE_NAMES = ['id', 'email', 'firstName', 'lastName'] as const;
export const MAX_NAME_LENGTH = 256;
export const MAX_VALUE_LENGTH = 4096;

export type CustomAttributeInput = { name?: unknown; nameFormat?: unknown; value?: unknown };
export type CustomAttribute = { name: string; nameFormat: string; value: string };

export type ValidationError = { row: number; message: string } | { message: string };

export type ParseResult = { ok: true; attributes: CustomAttribute[] } | { ok: false; error: ValidationError };

export type AttributeGroup = { name: string; nameFormat: string; values: string[] };

const INVALID_PAYLOAD_MESSAGE = 'Invalid custom attributes';

function isAbsoluteUri(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

function fail(error: ValidationError): ParseResult {
  return { ok: false, error };
}

// Validates a structured list; empty/omitted nameFormat resolves to DEFAULT_NAME_FORMAT first.
export function validateAttributes(attributes: CustomAttributeInput[]): ParseResult {
  if (attributes.length > MAX_CUSTOM_ATTRIBUTES) {
    return fail({ message: `At most ${MAX_CUSTOM_ATTRIBUTES} custom attributes are allowed` });
  }

  const result: CustomAttribute[] = [];
  for (let i = 0; i < attributes.length; i++) {
    const row = i + 1;
    const input = attributes[i];
    const name = typeof input.name === 'string' ? input.name : '';
    const value = typeof input.value === 'string' ? input.value : '';
    const rawFormat = input.nameFormat;
    const nameFormat =
      rawFormat === undefined || rawFormat === null || rawFormat === '' ? DEFAULT_NAME_FORMAT : rawFormat;

    if (name.trim() === '') {
      return fail({ row, message: `Row ${row}: name is required` });
    }
    if (name.length > MAX_NAME_LENGTH) {
      return fail({ row, message: `Row ${row}: name is too long` });
    }
    if (typeof nameFormat !== 'string' || !isAbsoluteUri(nameFormat)) {
      return fail({ row, message: `Row ${row}: nameFormat must be a valid absolute URI` });
    }
    if (value.length > MAX_VALUE_LENGTH) {
      return fail({ row, message: `Row ${row}: value is too long` });
    }
    const trimmed = name.trim();
    if (
      (DEFAULT_ATTRIBUTE_NAMES as readonly string[]).includes(trimmed) &&
      nameFormat === DEFAULT_NAME_FORMAT
    ) {
      return fail({ row, message: `Row ${row}: name '${trimmed}' is reserved` });
    }

    result.push({ name, nameFormat, value });
  }
  return { ok: true, attributes: result };
}

// Parses the raw `customAttributes` request field (a JSON string).
export function parseCustomAttributesPayload(raw: unknown): ParseResult {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, attributes: [] };
  }
  if (typeof raw !== 'string') {
    return fail({ message: INVALID_PAYLOAD_MESSAGE });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail({ message: INVALID_PAYLOAD_MESSAGE });
  }
  if (!isInputArray(parsed)) {
    return fail({ message: INVALID_PAYLOAD_MESSAGE });
  }
  return validateAttributes(parsed);
}

function isInputArray(value: unknown): value is CustomAttributeInput[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'object' && v !== null && !Array.isArray(v));
}

// Groups by (name, nameFormat), preserving first-seen group order and in-group value order.
export function groupAttributes(attributes: CustomAttribute[]): AttributeGroup[] {
  const groups = new Map<string, AttributeGroup>();
  for (const { name, nameFormat, value } of attributes) {
    const key = JSON.stringify([name, nameFormat]);
    const group = groups.get(key);
    if (group) {
      group.values.push(value);
    } else {
      groups.set(key, { name, nameFormat, values: [value] });
    }
  }
  return [...groups.values()];
}

// ---- UI row state ----

export const CUSTOM_NAME_FORMAT_OPTION = 'custom';

export type AttributeRow = {
  name: string;
  nameFormat: string; // one of STANDARD_NAME_FORMATS or CUSTOM_NAME_FORMAT_OPTION
  customNameFormat: string;
  value: string;
};

export type RowAction =
  | { type: 'add' }
  | { type: 'set'; rows: AttributeRow[] }
  | { type: 'remove'; index: number }
  | { type: 'update'; index: number; changes: Partial<AttributeRow> };

export function newRow(): AttributeRow {
  return { name: '', nameFormat: DEFAULT_NAME_FORMAT, customNameFormat: '', value: '' };
}

// Pure reducer; add is a no-op at the maximum, out-of-range remove/update are no-ops.
export function rowsReducer(rows: AttributeRow[], action: RowAction): AttributeRow[] {
  switch (action.type) {
    case 'add':
      return rows.length >= MAX_CUSTOM_ATTRIBUTES ? rows : [...rows, newRow()];
    case 'set':
      return action.rows.slice(0, MAX_CUSTOM_ATTRIBUTES);
    case 'remove':
      return action.index >= 0 && action.index < rows.length
        ? rows.filter((_, i) => i !== action.index)
        : rows;
    case 'update':
      return action.index >= 0 && action.index < rows.length
        ? rows.map((r, i) => (i === action.index ? { ...r, ...action.changes } : r))
        : rows;
  }
}

// Resolves UI rows to wire-format inputs ("Custom" selection uses the typed URI).
export function rowsToInputs(rows: AttributeRow[]): CustomAttributeInput[] {
  return rows.map((r) => ({
    name: r.name,
    nameFormat: r.nameFormat === CUSTOM_NAME_FORMAT_OPTION ? r.customNameFormat : r.nameFormat,
    value: r.value,
  }));
}

function inputToRow(input: Record<string, unknown>): AttributeRow {
  const nameFormat = typeof input.nameFormat === 'string' ? input.nameFormat : '';
  const isStandard = (STANDARD_NAME_FORMATS as readonly string[]).includes(nameFormat);
  return {
    name: typeof input.name === 'string' ? input.name : '',
    nameFormat: nameFormat === '' ? DEFAULT_NAME_FORMAT : isStandard ? nameFormat : CUSTOM_NAME_FORMAT_OPTION,
    customNameFormat: nameFormat === '' || isStandard ? '' : nameFormat,
    value: typeof input.value === 'string' ? input.value : '',
  };
}

export function parsePrefillCustomAttributes(raw: string | undefined): {
  rows: AttributeRow[];
  warning: string | undefined;
} {
  if (raw === undefined) {
    return { rows: [], warning: undefined };
  }
  const invalid = { rows: [], warning: 'Ignored invalid customAttributes parameter' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return invalid;
  }
  if (!isInputArray(parsed)) {
    return invalid;
  }
  const validShape = parsed.every((o) =>
    (['name', 'nameFormat', 'value'] as const).every((k) => o[k] === undefined || typeof o[k] === 'string')
  );
  if (!validShape) {
    return invalid;
  }
  const rows = parsed.slice(0, MAX_CUSTOM_ATTRIBUTES).map((o) => inputToRow(o as Record<string, unknown>));
  return {
    rows,
    warning:
      parsed.length > MAX_CUSTOM_ATTRIBUTES
        ? `Only the first ${MAX_CUSTOM_ATTRIBUTES} custom attributes were applied`
        : undefined,
  };
}

// ---- SAML response import ----

const XML_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decodeXmlText(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, data: string) =>
      data.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    )
    .replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(\w+));/g, (match, hex, dec, named) => {
      const code = hex ? parseInt(hex, 16) : dec ? parseInt(dec, 10) : undefined;
      if (code !== undefined) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return XML_ENTITIES[named] ?? match;
    });
}

function readXmlAttribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return match ? decodeXmlText(match[1] ?? match[2]) : undefined;
}

// Accepts raw XML or the base64 form posted as SAMLResponse.
function toXml(input: string): string {
  const trimmed = input.trim();
  if (trimmed.includes('<') || !/^[A-Za-z0-9+/=\s]+$/.test(trimmed)) return trimmed;
  try {
    return atob(trimmed.replace(/\s+/g, ''));
  } catch {
    return trimmed;
  }
}

export type NameIdSubject = { value: string; format: string };

export type ImportResult = {
  rows: AttributeRow[];
  warning: string | undefined;
  error: string | undefined;
  nameId?: NameIdSubject;
};

export const MAX_NAME_ID_LENGTH = 256;

// Validates the optional NameID overrides posted by the login form.
export function parseNameIdSubject(
  value: unknown,
  format: unknown
): { ok: true; nameId?: NameIdSubject } | { ok: false; message: string } {
  if (value === undefined || value === null || value === '') return { ok: true };
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_NAME_ID_LENGTH) {
    return { ok: false, message: 'Invalid nameId' };
  }
  const resolved = format === undefined || format === null || format === '' ? NAME_ID_FORMAT_EMAIL : format;
  if (typeof resolved !== 'string' || !isAbsoluteUri(resolved)) {
    return { ok: false, message: 'Invalid nameIdFormat' };
  }
  return { ok: true, nameId: { value, format: resolved } };
}

export const NAME_ID_FORMAT_UNSPECIFIED = 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified';
export const NAME_ID_FORMAT_EMAIL = 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress';

// Extracts every saml:Attribute from a (possibly malformed or pretty-printed) SAML response.
// Regex-based on purpose: real-world samples are often truncated or not well-formed XML.
// One row is produced per AttributeValue; reserved default attributes are skipped.
export function importSamlResponseAttributes(input: string): ImportResult {
  const xml = toXml(input);
  const attributeRe = /<(?:[\w.-]+:)?Attribute\b([^>]*?)(\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?Attribute\s*>)/g;
  const valueRe =
    /<(?:[\w.-]+:)?AttributeValue\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?AttributeValue\s*>)/g;

  const inputs: CustomAttributeInput[] = [];
  const skipped = new Set<string>();
  let found = 0;
  for (const match of xml.matchAll(attributeRe)) {
    const name = readXmlAttribute(match[1], 'Name');
    if (name === undefined || name.trim() === '') continue;
    found++;
    const nameFormat = readXmlAttribute(match[1], 'NameFormat') ?? '';
    if (
      (DEFAULT_ATTRIBUTE_NAMES as readonly string[]).includes(name.trim()) &&
      (nameFormat === '' || nameFormat === DEFAULT_NAME_FORMAT)
    ) {
      skipped.add(name.trim());
      continue;
    }
    const values = [...(match[3] ?? '').matchAll(valueRe)].map((v) => decodeXmlText(v[1] ?? ''));
    for (const value of values.length ? values : ['']) {
      inputs.push({ name, nameFormat, value });
    }
  }

  const nameIdMatch = /<(?:[\w.-]+:)?NameID\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?NameID\s*>/.exec(xml);
  const nameIdValue = nameIdMatch ? decodeXmlText(nameIdMatch[2]).trim() : '';
  const nameId: NameIdSubject | undefined = nameIdValue
    ? {
        value: nameIdValue,
        format: (nameIdMatch && readXmlAttribute(nameIdMatch[1], 'Format')) || NAME_ID_FORMAT_UNSPECIFIED,
      }
    : undefined;

  if (found === 0) {
    return { rows: [], warning: undefined, error: 'No SAML attributes found' };
  }

  const warnings: string[] = [];
  if (skipped.size) warnings.push(`Skipped reserved attributes: ${[...skipped].join(', ')}`);
  if (inputs.length > MAX_CUSTOM_ATTRIBUTES) {
    warnings.push(`Only the first ${MAX_CUSTOM_ATTRIBUTES} values were imported`);
  }
  const rows = inputs.slice(0, MAX_CUSTOM_ATTRIBUTES).map((i) => inputToRow(i as Record<string, unknown>));
  return { rows, warning: warnings.join('. ') || undefined, error: undefined, nameId };
}
