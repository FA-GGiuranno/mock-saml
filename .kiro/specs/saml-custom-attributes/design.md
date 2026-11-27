# Design Document

## Overview

This feature adds user-defined Custom_Attributes to the SAML assertion emitted by the Mock_IdP. The person logging in adds rows of `(Name, NameFormat, Value)` on the Login_Page; the Auth_Endpoint validates them and injects matching `saml:Attribute` elements into the `AttributeStatement`, **before** the Assertion and Response are signed.

Two constraints drive the design:

1. `@boxyhq/saml20`'s `createSAMLResponse` (version `3.2.1`, the version pinned in `package.json`) hardcodes every attribute's `NameFormat` to `urn:oasis:names:tc:SAML:2.0:attrname-format:unspecified` and derives attributes only from `claims.raw` keys. It has no option to set a per-attribute `NameFormat`, so it cannot be used to emit Custom_Attributes as-is.
2. `saml.parse()` / `saml.validate()` flatten all attributes into a `claims: Record<string, string | string[]>` map keyed only by `Name`. They drop `NameFormat` entirely and cannot distinguish two attributes that share a `Name` but differ in `NameFormat`. This means neither the production code nor the tests can rely on `saml.parse`/`validate` to read Custom_Attributes back; both must work with the raw XML directly.

Given this, the design does **not** call `saml.createSAMLResponse`. It reimplements the signed-response assembly using the same lower-level building blocks the library itself uses (`saml.sign`, `saml.createPostForm`), so it can insert an `AttributeStatement` containing both Default_Attributes and Custom_Attributes with arbitrary per-attribute `NameFormat`, then sign the Assertion and Response exactly as the library does today. This keeps the signed output byte-for-byte compatible with today's output when there are no Custom_Attributes (Requirement 3.5), while unlocking arbitrary `NameFormat` values.

## Architecture

```mermaid
flowchart TD
    A[Login_Page form] -->|POST customAttributes JSON + existing fields| B[Auth_Endpoint]
    B --> C{parse & validate\ncustomAttributes}
    C -->|invalid| D[HTTP 400 + message]
    C -->|valid| E[group by Name+NameFormat]
    E --> F[build AttributeStatement XML\nDefault_Attributes + Custom_Attributes]
    F --> G[sign Assertion]
    G --> H[sign Response]
    H --> I[createPostForm HTML]
    I --> J[200 response to browser]
```

- **Login_Page** (`pages/saml/login.tsx`, re-exported by `pages/namespace/[namespace]/saml/login.tsx`): gains a client-side Custom_Attributes section. Because the existing page is server-rendered with no client interactivity today, the repeatable-row behavior (add/remove/toggle "Custom" NameFormat) is implemented as a small client component using React state, mounted inside the existing page.
- **Auth_Endpoint** (`pages/api/saml/auth.ts`, re-exported by `pages/api/namespace/[namespace]/saml/auth.ts`): gains parsing, validation, grouping, and XML assembly for Custom_Attributes, replacing the call to `saml.createSAMLResponse` with a local `createSignedSamlResponse` helper.
- **New shared module** `lib/custom-attributes.ts`: holds the `CustomAttribute` type, the JSON parsing/validation logic (used by both the Auth_Endpoint and, where applicable, the Login_Page's client-side pre-submit check), the grouping logic, and the Default_NameFormat / Maximum_Custom_Attributes / reserved-name constants. This is the "one validation function" referenced by Requirement 4.9, imported by both server and client code so the rules cannot drift apart.
- **New module** `lib/saml-response.ts`: holds `createSignedSamlResponse`, replacing the direct `saml.createSAMLResponse` call in the Auth_Endpoint. It builds the same XML shape the library builds today (copied from `@boxyhq/saml20`'s `response.js`), but computes the `saml:Attribute` list from `Default_Attributes` concatenated with grouped `Custom_Attributes`, then calls the library's `saml.sign` twice (Assertion, then Response) exactly as the library's own `createSAMLResponse` does.

## Components and Interfaces

### `lib/custom-attributes.ts`

```ts
export const DEFAULT_NAME_FORMAT = 'urn:oasis:names:tc:SAML:2.0:attrname-format:unspecified';
export const STANDARD_NAME_FORMATS = [
  DEFAULT_NAME_FORMAT,
  'urn:oasis:names:tc:SAML:2.0:attrname-format:uri',
  'urn:oasis:names:tc:SAML:2.0:attrname-format:basic',
] as const;
export const MAX_CUSTOM_ATTRIBUTES = 20;
export const DEFAULT_ATTRIBUTE_NAMES = ['id', 'email', 'firstName', 'lastName'] as const;
export const MAX_NAME_LENGTH = 256;
export const MAX_VALUE_LENGTH = 4096;

export type CustomAttributeInput = { name?: unknown; nameFormat?: unknown; value?: unknown };
export type CustomAttribute = { name: string; nameFormat: string; value: string };

export type ValidationError = { row: number; message: string } | { message: string };

export type ParseResult =
  | { ok: true; attributes: CustomAttribute[] }
  | { ok: false; error: ValidationError };

// Parses the raw `customAttributes` request field (a JSON string) into
// validated CustomAttribute[], applying Default_NameFormat where omitted/empty.
// Used by the Auth_Endpoint (Requirement 3, 4) and reused by the Login_Page's
// pre-submit check (Requirement 4.9) via the same validateAttributes() call.
export function parseCustomAttributesPayload(raw: unknown): ParseResult;

// Validates an already-structured list (used by the client before it serializes
// to JSON, and internally by parseCustomAttributesPayload).
export function validateAttributes(attributes: CustomAttributeInput[]): ParseResult;

// Groups attributes by (name, nameFormat), preserving first-seen group order
// and in-group value order (Requirement 3.3, 3.4).
export function groupAttributes(
  attributes: CustomAttribute[]
): { name: string; nameFormat: string; values: string[] }[];
```

Validation rules implemented by `validateAttributes` (Requirement 4):

1. Reject if `attributes.length > MAX_CUSTOM_ATTRIBUTES` → `{ message: "At most 20 custom attributes are allowed" }`.
2. For each row (0-indexed, reported as 1-indexed "row N" in the message):
   - `name` trimmed empty → `{ row, message: "Row N: name is required" }`.
   - `name` (untrimmed, as submitted) longer than 256 chars → `{ row, message: "Row N: name is too long" }`.
   - `nameFormat` non-empty and not a syntactically valid absolute URI (checked with the WHATWG `URL` constructor requiring a scheme) → `{ row, message: "Row N: nameFormat must be a valid absolute URI" }`.
   - `value` longer than 4096 chars → `{ row, message: "Row N: value is too long" }`.
   - `name` trimmed equals one of `DEFAULT_ATTRIBUTE_NAMES` **and** resolved `nameFormat` (empty/omitted treated as default) equals `DEFAULT_NAME_FORMAT` → `{ row, message: "Row N: name 'X' is reserved" }`.
3. Empty/omitted `nameFormat` resolves to `DEFAULT_NAME_FORMAT` (Requirement 2.5) before any further step, including the reserved-name check and grouping.

`parseCustomAttributesPayload` additionally catches `JSON.parse` failures and shape mismatches (not an array, or array containing non-objects) and returns `{ message: "Invalid custom attributes" }` (Requirement 4.7), without per-row detail since the payload could not be interpreted as rows at all.

### `lib/saml-response.ts`

```ts
export type Claims = { email: string; raw: Record<string, string> };

export async function createSignedSamlResponse(opts: {
  issuer: string;
  audience: string;
  acsUrl: string;
  requestId: string;
  claims: Claims;
  customAttributes: CustomAttribute[];
  privateKey: string;
  publicKey: string;
}): Promise<string>; // returns signed XML, mirrors saml.createSAMLResponse's return value
```

Internally this function builds the same `samlp:Response` / `saml:Assertion` node tree that `@boxyhq/saml20`'s `createSAMLResponse` builds (same field names: `id`, `IssueInstant`, `NotBefore`/`NotOnOrAfter`, `AuthnStatement`, etc.), with one change to the `saml:AttributeStatement` construction:

```ts
const defaultAttributes = Object.keys(claims.raw).map((name) => ({
  name,
  nameFormat: DEFAULT_NAME_FORMAT,
  values: [claims.raw[name]],
}));
const customGroups = groupAttributes(customAttributes); // already in submitted order
const allAttributes = [...defaultAttributes, ...customGroups]; // Requirement 3.3

'saml:AttributeStatement': {
  '@xmlns:saml': ASSERTION_NS,
  'saml:Attribute': allAttributes.map((attr) => ({
    '@Name': attr.name,
    '@NameFormat': attr.nameFormat,
    'saml:AttributeValue': attr.values.map((value) => ({
      '@xmlns:xs': XML_SCHEMA_NS,
      '@xmlns:xsi': XML_SCHEMA_INSTANCE_NS,
      '@xsi:type': 'xs:string',
      '#text': value,
    })),
  })),
}
```

The XML is then built with `xmlbuilder` (already a transitive dependency of `@boxyhq/saml20`, used the same way the library uses it) and signed with `saml.sign(xml, privateKey, publicKey, '//*[local-name(.)="Assertion"]')` followed by `saml.sign(signedAssertionXml, privateKey, publicKey, '/*[local-name(.)="Response" ...]')` — identical calls to what the library's own `createSAMLResponse` makes, satisfying Requirement 3.6 (signatures computed after attributes are added, validating against the same public certificate). `xmlbuilder`'s element-value escaping (used for all `#text` and attribute values) handles Requirement 3.8 (XML special character escaping) the same way the library already escapes `claims.raw` values today — no new escaping code is needed; the design simply routes Custom_Attribute strings through the same `#text`/`@Name`/`@NameFormat` node fields.

When `customAttributes` is empty, `allAttributes` is exactly `defaultAttributes`, so the produced `AttributeStatement` is identical to today's (Requirement 3.5).

### Auth_Endpoint (`pages/api/saml/auth.ts`)

Changes:
1. Read `req.body.customAttributes` (a JSON string field sent by the form, see Login_Page below).
2. Call `parseCustomAttributesPayload(req.body.customAttributes)`. On `{ ok: false }`, respond `400` with `error.message` (Requirement 4.1–4.7) and return before building any response (Requirement 4.8).
3. Pass the validated `CustomAttribute[]` to `createSignedSamlResponse` instead of calling `saml.createSAMLResponse` directly.
4. Everything else (namespace parsing, email derivation, allowed-domain check, post-form rendering, RelayState handling) is unchanged.

The namespaced re-export (`pages/api/namespace/[namespace]/saml/auth.ts`) requires no change — it already delegates to the same handler.

### Login_Page (`pages/saml/login.tsx`)

Changes:
1. A new client component `components/CustomAttributesFields.tsx` renders the repeatable rows:
   - State: `{ name: string; nameFormat: string; customNameFormat: string; value: string }[]`, initialized from the `customAttributes` URL query parameter (Requirement 5) or `[]`.
   - "Add attribute" button appends a row with `nameFormat` preset to `DEFAULT_NAME_FORMAT` (Requirement 2.2); disabled once `rows.length === MAX_CUSTOM_ATTRIBUTES` (Requirement 1.4).
   - Each row renders Name input, NameFormat `<select>` (3 standard URIs + "Custom"), a conditional free-form URI input shown only when "Custom" is selected (Requirement 2.4), a Value input, and a "Remove" button that splices only that row out of state (Requirement 1.3).
   - On submit, serializes the rows (resolving `nameFormat` to `customNameFormat` when "Custom" is selected) to a JSON string in a hidden `<input name="customAttributes">`, preserving row order (Requirement 1.6).
   - Before allowing submission, runs `validateAttributes` from `lib/custom-attributes.ts` against the current rows and, if invalid, shows the returned message inline and prevents submission (`preventDefault`) without navigating away (Requirement 4.9). This reuses the exact same validation function the server uses, so the two layers cannot diverge.
2. `pages/saml/login.tsx` renders `<CustomAttributesFields initial={...} />` inside the form, for both the IdP-initiated and SP-initiated branches (Requirement 1.5), passing parsed initial rows derived from `router.query.customAttributes`.
3. Query-parameter prefill (Requirement 5): a helper `parsePrefillCustomAttributes(raw: string | undefined)` in `lib/custom-attributes.ts`:
   - Returns `{ rows: [], warning: undefined }` when `raw` is undefined.
   - Attempts `JSON.parse`; if it throws, or the result is not an array, or any element is not an object with (optionally) `name`/`nameFormat`/`value` string-or-undefined keys, returns `{ rows: [], warning: 'Ignored invalid customAttributes parameter' }` (Requirement 5.3).
   - If valid but longer than `MAX_CUSTOM_ATTRIBUTES`, returns the first 20 rows with `warning: 'Only the first 20 custom attributes were applied'` (Requirement 5.4).
   - Otherwise returns all rows with no warning (Requirement 5.1, 5.2).
   - The warning, when present, is rendered in the existing blue info panel area of the page.

## Data Models

```ts
// lib/custom-attributes.ts
type CustomAttributeInput = {
  name?: unknown;
  nameFormat?: unknown;
  value?: unknown;
};

type CustomAttribute = {
  name: string;       // as submitted, untrimmed-for-length-check but trimmed for emptiness/reserved checks
  nameFormat: string;  // resolved: Default_NameFormat when omitted/empty
  value: string;
};

type AttributeGroup = {
  name: string;
  nameFormat: string;
  values: string[];   // one or more, submitted order
};
```

Wire format (form field `customAttributes`, a JSON-encoded string of `CustomAttributeInput[]`):

```json
[{ "name": "department", "nameFormat": "", "value": "engineering" }]
```

`nameFormat: ""` (or the key omitted) is accepted and resolves to `Default_NameFormat` server-side — this is intentional per Requirement 2.5, and lets the client always serialize a flat array without needing to omit keys.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

**Property reflection notes:** Requirement 3.8 (XML-escaping of special characters) is subsumed by Property 1's round-trip when the generator includes XML special characters (`<`, `>`, `&`, `"`, `'`) in Name/NameFormat/Value — a separate property would duplicate the same assertion, so Property 1's generator is required to include such characters rather than adding a dedicated property. Requirement 3.2 (`xsi:type="xs:string"`) is folded into Property 1 as an additional assertion on the parsed XML rather than a standalone property, since it is checked on the same generated document. Requirement 4.8 ("no SAMLResponse on rejection") is folded as an additional assertion into each of Properties 4–8 rather than stated as its own property, since it has no independent input space — it only has meaning paired with a rejection scenario. Requirement 1.2's "N rows after N adds" and 1.6's "order is preserved" both reduce to one property about list-building through sequential add/remove operations, stated as Property 10.

### Property 1: Custom attribute round trip through the signed response

For any issuer, audience, acsUrl, requestId, key pair, and any list of valid Custom_Attributes (including empty strings, duplicate `(Name, NameFormat)` pairs, and strings containing XML special characters `<`, `>`, `&`, `"`, `'`), building a signed SAML response with `createSignedSamlResponse` and then parsing the raw XML directly SHALL yield, for every `(Name, NameFormat)` group in the input, a `saml:Attribute` element with that Name and NameFormat whose ordered `saml:AttributeValue` texts equal the submitted values for that group, each carrying `xsi:type="xs:string"`.

**Validates: Requirements 3.1, 3.2, 3.7, 3.8**

### Property 2: Custom attributes follow default attributes in submitted order

For any list of valid Custom_Attributes, the `saml:Attribute` elements in the generated `AttributeStatement` SHALL list the four Default_Attributes first (in their existing fixed order), followed by one element per distinct `(Name, NameFormat)` group from the Custom_Attributes, in the order each group was first seen in the submitted list.

**Validates: Requirements 3.3**

### Property 3: Same Name and NameFormat merge into one attribute

For any list of Custom_Attributes containing two or more entries that share the same `Name` and resolved `NameFormat`, the generated `AttributeStatement` SHALL contain exactly one `saml:Attribute` element for that `(Name, NameFormat)` pair, containing one `saml:AttributeValue` per matching entry in submitted order.

**Validates: Requirements 3.4**

### Property 4: Empty Name is rejected

For any list of Custom_Attributes where at least one entry's `Name`, after trimming whitespace, is empty, `validateAttributes` SHALL return an error identifying that entry's row, and the Auth_Endpoint SHALL respond HTTP 400 without producing a SAMLResponse.

**Validates: Requirements 4.1, 4.8**

### Property 5: Oversized Name or Value is rejected

For any list of Custom_Attributes where at least one entry's `Name` exceeds 256 characters or `Value` exceeds 4096 characters, `validateAttributes` SHALL return an error identifying that entry's row, and the Auth_Endpoint SHALL respond HTTP 400 without producing a SAMLResponse.

**Validates: Requirements 4.2, 4.4, 4.8**

### Property 6: Malformed NameFormat URI is rejected

For any list of Custom_Attributes where at least one entry's `NameFormat` is non-empty and not a syntactically valid absolute URI, `validateAttributes` SHALL return an error identifying that entry's row, and the Auth_Endpoint SHALL respond HTTP 400 without producing a SAMLResponse.

**Validates: Requirements 4.3, 4.8**

### Property 7: Reserved default name with default NameFormat is rejected, other NameFormats are not

For any Custom_Attribute whose trimmed `Name` equals one of `id`, `email`, `firstName`, `lastName`: if its resolved `NameFormat` equals Default_NameFormat, `validateAttributes` SHALL return an error identifying that row stating the name is reserved and the Auth_Endpoint SHALL respond HTTP 400 without producing a SAMLResponse; if its resolved `NameFormat` differs from Default_NameFormat, that entry alone SHALL NOT be rejected for this reason.

**Validates: Requirements 4.6, 4.8**

### Property 8: Unparseable payload is rejected with a fixed message

For any string that is not valid JSON, or whose parsed JSON is not an array of objects, `parseCustomAttributesPayload` SHALL return the message "Invalid custom attributes", and the Auth_Endpoint SHALL respond HTTP 400 with that message without producing a SAMLResponse.

**Validates: Requirements 4.7, 4.8**

### Property 9: Attribute count above the maximum is rejected

For any list of Custom_Attributes with more than 20 entries, `validateAttributes` SHALL return an error stating the maximum, and the Auth_Endpoint SHALL respond HTTP 400 without producing a SAMLResponse.

**Validates: Requirements 4.5, 4.8**

### Property 10: Sequential add/remove operations preserve order and count

For any sequence of "add row" and "remove row at index" operations applied to the Custom_Attributes section starting from zero rows, the resulting row count SHALL equal the number of adds minus the number of successful removes, the remaining rows SHALL be exactly those not removed, and SHALL appear in their original relative order; submitting the form SHALL serialize exactly these rows, in this order, into the `customAttributes` field.

**Validates: Requirements 1.2, 1.3, 1.6**

### Property 11: Empty NameFormat resolves to the default

For any Custom_Attribute submitted with an empty or omitted `NameFormat`, the Auth_Endpoint SHALL treat it as Default_NameFormat for validation, grouping, and emission.

**Validates: Requirements 2.5**

### Property 12: Query-parameter prefill renders valid entries and bounds invalid ones

For any string used as the `customAttributes` query parameter: if it parses as a JSON array of at most 20 objects with optional string `name`/`nameFormat`/`value` keys, the Login_Page SHALL render exactly one row per entry, in order, with no warning; if it is not valid JSON or not an array of objects, the Login_Page SHALL render zero rows and a warning; if it is valid but has more than 20 entries, the Login_Page SHALL render only the first 20 entries, in order, with a warning.

**Validates: Requirements 5.1, 5.2, 5.3, 5.4**

## Error Handling

| Condition | Response | Notes |
|---|---|---|
| `customAttributes` field not valid JSON array of objects | `400 Invalid custom attributes` | Requirement 4.7; checked first, before any per-row validation |
| More than 20 custom attributes | `400` with max-count message | Requirement 4.5 |
| A row's `Name` empty after trim | `400` with row-identifying message | Requirement 4.1 |
| A row's `Name` > 256 chars | `400` with row-identifying message | Requirement 4.2 |
| A row's `NameFormat` non-empty and not an absolute URI | `400` with row-identifying message | Requirement 4.3 |
| A row's `Value` > 4096 chars | `400` with row-identifying message | Requirement 4.4 |
| A row reuses a Default_Attribute Name with Default_NameFormat | `400` with reserved-name message | Requirement 4.6 |
| Any of the above | No `SAMLResponse` produced; handler returns before calling `createSignedSamlResponse` | Requirement 4.8 |
| Existing email/domain/namespace errors (unchanged) | `400`/`403` as today | Out of scope for this feature, preserved as-is |

All validation happens before any SAML XML is built or signed, keeping the existing fail-fast behavior of the Auth_Endpoint. Validation error messages are plain strings (matching the existing handler's `res.status(400).send(...)` style), not JSON, to stay consistent with the current endpoint's error responses (e.g. `'email is required'`).

On the Login_Page, the same `validateAttributes` call runs client-side before submission; on failure the page shows the message near the Custom_Attributes section and does not submit the form, but it does not replace server-side validation — a request that bypasses the UI (or a stale/tampered client) still gets validated and rejected by the Auth_Endpoint.

## Testing Strategy

**Property-based tests** (new, in `tests/api/custom-attributes.test.ts` and `tests/lib/custom-attributes.test.ts`): using `fast-check` (to be added as a pinned dev dependency, e.g. `fast-check@3.23.2`), implementing Properties 1–9, 11 with a minimum of 100 iterations each. Properties 10 and 12 are UI/state-machine properties over a sequence of operations / a parsed query string and are implemented as property-based tests against the pure helper functions (`validateAttributes`, `parsePrefillCustomAttributes`, and a pure row-reducer extracted for `CustomAttributesFields`'s add/remove logic) rather than through Playwright, since driving 100+ randomized browser interactions is costly; one Playwright example test (Requirement 6.2) exercises the same add/fill/remove flow end-to-end to confirm the UI wiring matches the pure logic.

Each property test is tagged with a comment, e.g.:
```ts
// Feature: saml-custom-attributes, Property 1: Custom attribute round trip through the signed response
```

Generators:
- Name/Value strings: fast-check's `string()` plus a dedicated generator that injects `<`, `>`, `&`, `"`, `'` to satisfy Property 1's special-character requirement, and boundary generators around the 256/4096-char limits for Properties 5.
- NameFormat: `fc.constantFrom(...STANDARD_NAME_FORMATS)` mixed with arbitrary URI-like and non-URI-like strings for Property 6.
- Custom_Attribute lists: `fc.array(attributeArbitrary, { maxLength: 25 })` so both in-bounds and over-the-max (Property 9) cases are generated; a dedicated duplicate-pair generator for Property 3.
- Reading back the signed XML for Property 1/2/3 uses `xpath`/`DOMParser` (`@xmldom/xmldom`, already a transitive dependency) directly on the signed XML string — not `saml.parse`/`saml.validate` — because those APIs collapse `(Name, NameFormat)` pairs into a flat `claims` map and cannot distinguish attributes that share a Name but differ in NameFormat.

**Unit/example tests** (in `tests/api/custom-attributes.test.ts`, extending the existing `tests/api/auth.test.ts` suite style with `node:test`/`node-mocks-http`):
- Requirement 3.5: no Custom_Attributes produces an `AttributeStatement` byte-identical in structure to today's.
- Requirement 1.1, 1.4, 1.5, 2.1–2.4, 5.1 (one concrete case) as component-level or snapshot-style assertions on `CustomAttributesFields`.
- Requirement 6.3: a dedicated test that builds a response containing Custom_Attributes and asserts both the Assertion signature and the Response signature validate via `saml.validateSignature` against the fixture IdP certificate (`tests/fixtures/idp-cert.pem`).

**End-to-end test** (`tests/e2e/custom-attributes.spec.ts`, Playwright, Requirement 6.2): adds two rows, fills Name/NameFormat/Value (including selecting "Custom" NameFormat on one row), removes one row, submits, and asserts the ACS-captured `SAMLResponse` XML contains the expected remaining attribute via direct XML inspection (reusing the `captureAcsPost`/raw-XML approach already used in `tests/e2e/helpers.ts`, extended with an XML attribute lookup instead of `saml.validate().claims` for the same reason as above).

**Documentation** (Requirement 6.4): README gains a "Custom Attributes" section describing the form controls, the three standard NameFormat values plus "Custom", the validation limits (20 rows, 256-char Name, 4096-char Value, URI-shaped NameFormat, reserved default names), and the `customAttributes` query parameter's JSON shape with an example URL.
