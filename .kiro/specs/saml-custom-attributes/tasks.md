# Implementation Plan: SAML Custom Attributes

## Overview

Implementation language: TypeScript (as in the design). Order: shared validation/grouping module, then the signed-response builder, then Auth_Endpoint wiring, then the Login_Page UI, then e2e tests and docs. Each step is wired into the previous one so no code is orphaned.

## Tasks

- [x] 1. Implement shared Custom_Attributes module
  - [x] 1.1 Add `fast-check` as a pinned dev dependency
    - Add `fast-check@3.23.2` (exact version) to `devDependencies` in `package.json` and update `package-lock.json`
    - _Requirements: 6.1_

  - [x] 1.2 Create `lib/custom-attributes.ts`
    - Export constants: `DEFAULT_NAME_FORMAT`, `STANDARD_NAME_FORMATS`, `MAX_CUSTOM_ATTRIBUTES`, `DEFAULT_ATTRIBUTE_NAMES`, `MAX_NAME_LENGTH`, `MAX_VALUE_LENGTH`
    - Export types `CustomAttributeInput`, `CustomAttribute`, `ValidationError`, `ParseResult`, `AttributeGroup`
    - Implement `validateAttributes` (count limit, empty/oversized name, absolute-URI NameFormat via `URL`, oversized value, reserved default names; empty NameFormat resolves to default first)
    - Implement `parseCustomAttributesPayload` (JSON/shape failure returns "Invalid custom attributes"; undefined/empty payload yields an empty list)
    - Implement `groupAttributes` (group by name + nameFormat, preserve first-seen group order and in-group value order)
    - Implement `parsePrefillCustomAttributes` (invalid yields zero rows plus warning; more than 20 truncates plus warning)
    - Implement a pure row reducer (add / remove at index / update) for the UI add/remove logic
    - _Requirements: 1.2, 1.3, 2.5, 3.3, 3.4, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.9, 5.1, 5.2, 5.3, 5.4_

  - [x] 1.3 Write property tests for validation
    - Create `tests/lib/custom-attributes.test.ts` with `fast-check`, min 100 runs each, tagged `// Feature: saml-custom-attributes, Property N: ...`
    - **Property 4: Empty Name is rejected** — **Validates: Requirements 4.1**
    - **Property 5: Oversized Name or Value is rejected** — **Validates: Requirements 4.2, 4.4**
    - **Property 6: Malformed NameFormat URI is rejected** — **Validates: Requirements 4.3**
    - **Property 7: Reserved default name with default NameFormat is rejected, other NameFormats are not** — **Validates: Requirements 4.6**
    - **Property 8: Unparseable payload is rejected with a fixed message** — **Validates: Requirements 4.7**
    - **Property 9: Attribute count above the maximum is rejected** — **Validates: Requirements 4.5**
    - **Property 11: Empty NameFormat resolves to the default** — **Validates: Requirements 2.5**

- [x] 2. Implement signed SAML response builder
  - [x] 2.1 Create `lib/saml-response.ts` with `createSignedSamlResponse`
    - Mirror the node tree of `@boxyhq/saml20` `createSAMLResponse` (v3.2.1, see `node_modules/@boxyhq/saml20/lib/response.js`) and build XML with `xmlbuilder`
    - Build `AttributeStatement` from Default_Attributes (from `claims.raw`, default NameFormat) followed by `groupAttributes(customAttributes)`; each value with `xsi:type="xs:string"`
    - Sign Assertion then Response using `saml.sign` with the same XPath arguments as the library
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.8_

  - [x] 2.2 Write property tests for emitted XML
    - Create `tests/api/custom-attributes.test.ts`; read the XML directly with `@xmldom/xmldom` + `xpath` (not `saml.parse`/`saml.validate`); generators must include `<`, `>`, `&`, `"`, `'`
    - **Property 1: Custom attribute round trip through the signed response** — **Validates: Requirements 3.1, 3.2, 3.7, 3.8**
    - **Property 2: Custom attributes follow default attributes in submitted order** — **Validates: Requirements 3.3**
    - **Property 3: Same Name and NameFormat merge into one attribute** — **Validates: Requirements 3.4**

  - [x] 2.3 Write unit tests for no-attribute output and signatures
    - Extend `tests/api/custom-attributes.test.ts`
    - Empty `customAttributes` produces the same `AttributeStatement` structure as today
    - Response and Assertion signatures validate with `saml.validateSignature` against `tests/fixtures/idp-cert.pem`
    - _Requirements: 3.5, 3.6, 6.3_

- [x] 3. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Wire Auth_Endpoint
  - [x] 4.1 Update `pages/api/saml/auth.ts`
    - Read `req.body.customAttributes`, call `parseCustomAttributesPayload`, on error respond `400` with the plain-string message and return before building any response
    - Replace `saml.createSAMLResponse` with `createSignedSamlResponse`, passing validated attributes
    - Leave namespace parsing, email derivation, allowed-domain check, post-form rendering, and RelayState handling unchanged
    - Confirm `pages/api/namespace/[namespace]/saml/auth.ts` still delegates to the same handler
    - _Requirements: 2.5, 3.1, 3.5, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8_

  - [x] 4.2 Write API tests for the Auth_Endpoint
    - Extend `tests/api/custom-attributes.test.ts` using the style of `tests/api/auth.test.ts` (`node:test`, `node-mocks-http`)
    - Emission with each Standard_NameFormat, a Custom NameFormat, repeated Names, and no Custom_Attributes
    - Each rejection case of Requirement 4 returns 400 with the expected message and no `SAMLResponse`
    - _Requirements: 6.1, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8_

- [x] 5. Implement Login_Page UI
  - [x] 5.1 Create `components/CustomAttributesFields.tsx`
    - Client component using the row reducer from `lib/custom-attributes.ts`; props: initial rows and warning
    - "Add attribute" button (new row preselects Default_NameFormat; disabled at `MAX_CUSTOM_ATTRIBUTES`); per row: Name input, NameFormat `<select>` (3 standard URIs + "Custom"), conditional free-form URI input when "Custom" is selected, Value input, "Remove" button
    - Serialize rows in displayed order into hidden `<input name="customAttributes">`; resolve "Custom" to the typed URI
    - Run `validateAttributes` on submit; on failure show message inline and `preventDefault`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.6, 2.1, 2.2, 2.3, 2.4, 4.9_

  - [x] 5.2 Integrate into `pages/saml/login.tsx`
    - Render `CustomAttributesFields` inside the form in both IdP-initiated and SP-initiated branches
    - Derive initial rows from `router.query.customAttributes` via `parsePrefillCustomAttributes` and show the warning in the existing blue info panel
    - Confirm `pages/namespace/[namespace]/saml/login.tsx` re-export picks up the change
    - _Requirements: 1.5, 5.1, 5.2, 5.3, 5.4_

  - [x] 5.3 Write property tests for row reducer and prefill
    - Extend `tests/lib/custom-attributes.test.ts`
    - **Property 10: Sequential add/remove operations preserve order and count** — **Validates: Requirements 1.2, 1.3, 1.6**
    - **Property 12: Query-parameter prefill renders valid entries and bounds invalid ones** — **Validates: Requirements 5.1, 5.2, 5.3, 5.4**

  - [x] 5.4 Write component-level tests for `CustomAttributesFields`
    - Zero rows by default, add control disabled at 20 rows, standard options plus "Custom", free-form input shown only for "Custom", default preselected in new row, one concrete prefill case
    - _Requirements: 1.1, 1.4, 1.5, 2.1, 2.2, 2.3, 2.4, 5.1_

- [x] 6. End-to-end test and documentation
  - [x] 6.1 Write Playwright test `tests/e2e/custom-attributes.spec.ts`
    - Add two rows, fill Name/NameFormat/Value (one with "Custom" NameFormat), remove one, submit
    - Assert the captured ACS `SAMLResponse` XML contains the remaining attribute, via direct XML inspection (extend `tests/e2e/helpers.ts` with an XML attribute lookup)
    - _Requirements: 6.2_

  - [x] 6.2 Update `README.md`
    - Add a "Custom Attributes" section: form controls, the three standard NameFormats plus "Custom", validation limits (20 rows, 256-char Name, 4096-char Value, URI-shaped NameFormat, reserved default names), and the `customAttributes` query parameter JSON shape with an example URL
    - _Requirements: 6.4_

- [x] 7. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties; unit and e2e tests validate examples and wiring
- Property 1–3 tests must read raw XML directly, since `saml.parse`/`saml.validate` drop NameFormat

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3", "2.1"] },
    { "id": 3, "tasks": ["2.2"] },
    { "id": 4, "tasks": ["2.3"] },
    { "id": 5, "tasks": ["3"] },
    { "id": 6, "tasks": ["4.1", "5.1"] },
    { "id": 7, "tasks": ["4.2", "5.2", "5.3", "5.4"] },
    { "id": 8, "tasks": ["6.1", "6.2"] },
    { "id": 9, "tasks": ["7"] }
  ]
}
```
