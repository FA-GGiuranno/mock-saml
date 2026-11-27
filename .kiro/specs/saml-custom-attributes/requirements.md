# Requirements Document

## Introduction

The Mock_IdP is a Next.js SAML identity provider mock. Its Login_Page (`pages/saml/login.tsx`, re-exported for `pages/namespace/[namespace]/saml/login.tsx`) posts to the Auth_Endpoint (`pages/api/saml/auth.ts`, re-exported for `pages/api/namespace/[namespace]/saml/auth.ts`), which builds a signed SAML Response through `@boxyhq/saml20` `createSAMLResponse`.

Today the AttributeStatement contains only the attributes derived from the `raw` user object (`id`, `email`, `firstName`, `lastName`), and the library hardcodes every attribute's `NameFormat` to `urn:oasis:names:tc:SAML:2.0:attrname-format:unspecified`.

This feature lets the person logging in define Custom_Attributes (Name, NameFormat, and Value) on the Login_Page, and the Mock_IdP emits them as `saml:Attribute` elements in the signed assertion. Because the library does not support a per-attribute NameFormat, the attribute emission must still happen before signing so that both the Assertion and Response signatures remain valid.

## Glossary

- **Mock_IdP**: The suite-saml-mock Next.js application acting as a SAML Identity Provider.
- **Login_Page**: The page rendered by `pages/saml/login.tsx`, available at both the root and the `/namespace/[namespace]` routes.
- **Auth_Endpoint**: The API handler in `pages/api/saml/auth.ts`, also served under `/api/namespace/[namespace]/saml/auth`.
- **Custom_Attribute**: A user-defined entry with a Name, a NameFormat, and a Value that is added to the SAML AttributeStatement.
- **Name**: The `Name` XML attribute of a `saml:Attribute` element.
- **NameFormat**: The `NameFormat` XML attribute of a `saml:Attribute` element, a URI.
- **Value**: The text of the `saml:AttributeValue` element of a Custom_Attribute.
- **Standard_NameFormat**: One of the three SAML 2.0 URIs: `urn:oasis:names:tc:SAML:2.0:attrname-format:unspecified`, `urn:oasis:names:tc:SAML:2.0:attrname-format:uri`, `urn:oasis:names:tc:SAML:2.0:attrname-format:basic`.
- **Default_NameFormat**: `urn:oasis:names:tc:SAML:2.0:attrname-format:unspecified`.
- **Default_Attributes**: The attributes already emitted today (`id`, `email`, `firstName`, `lastName`).
- **SAML_Response**: The signed, base64-encoded SAML Response posted to the ACS URL.
- **Maximum_Custom_Attributes**: 20 Custom_Attributes per login.

## Requirements

### Requirement 1: Add Custom Attributes on Login Form

**User Story:** As a tester of a service provider, I want to add Custom_Attributes on the login form, so that I can test how my SP handles additional assertion attributes.

#### Acceptance Criteria

1. THE Login_Page SHALL display a Custom_Attributes section containing zero rows by default.
2. WHEN the user activates the "Add attribute" control, THE Login_Page SHALL append one row containing a Name input, a NameFormat selector, a Value input, and a "Remove" control.
3. WHEN the user activates the "Remove" control of a row, THE Login_Page SHALL delete that row only.
4. WHILE the number of rows equals the Maximum_Custom_Attributes, THE Login_Page SHALL disable the "Add attribute" control.
5. THE Login_Page SHALL display the Custom_Attributes section on both the root route and the namespace route, for both IdP-initiated and SP-initiated flows.
6. WHEN the Login_Page form is submitted, THE Login_Page SHALL send every row to the Auth_Endpoint in the order displayed.

### Requirement 2: Select NameFormat per Attribute

**User Story:** As a tester, I want to choose the NameFormat of each Custom_Attribute, so that I can test SPs that behave differently per NameFormat.

#### Acceptance Criteria

1. THE Login_Page SHALL offer the three Standard_NameFormat values in each NameFormat selector.
2. THE Login_Page SHALL preselect the Default_NameFormat in a newly added row.
3. THE Login_Page SHALL offer a "Custom" option in each NameFormat selector.
4. WHEN the user selects the "Custom" option in a row, THE Login_Page SHALL display a text input for a free-form NameFormat URI in that row.
5. WHEN the NameFormat of a row is submitted empty, THE Auth_Endpoint SHALL use the Default_NameFormat for that Custom_Attribute.

### Requirement 3: Emit Custom Attributes in Signed Assertion

**User Story:** As a tester, I want my Custom_Attributes included in the signed assertion, so that the SP receives them as if they came from a real IdP.

#### Acceptance Criteria

1. WHEN a login request contains valid Custom_Attributes, THE Auth_Endpoint SHALL include one `saml:Attribute` element per Custom_Attribute in the AttributeStatement of the SAML_Response, with the submitted Name, NameFormat, and Value.
2. THE Auth_Endpoint SHALL emit each Custom_Attribute value with `xsi:type` equal to `xs:string`.
3. THE Auth_Endpoint SHALL emit the Custom_Attributes after the Default_Attributes, in submitted order.
4. WHEN two or more Custom_Attributes share the same Name and NameFormat, THE Auth_Endpoint SHALL emit a single `saml:Attribute` element containing one `saml:AttributeValue` per submitted Value, in submitted order.
5. WHEN a login request contains no Custom_Attributes, THE Auth_Endpoint SHALL produce an AttributeStatement identical to the current one.
6. THE Auth_Endpoint SHALL apply the Assertion signature and the Response signature after the Custom_Attributes are added, so that both signatures validate against the Mock_IdP public certificate.
7. FOR ALL valid Custom_Attribute lists, parsing the generated SAML_Response and reading its attributes SHALL return the submitted Name, NameFormat, and Value of each Custom_Attribute (round-trip property).
8. THE Auth_Endpoint SHALL emit Names, NameFormats, and Values containing XML special characters (`<`, `>`, `&`, `"`, `'`) as correctly escaped XML text.

### Requirement 4: Validate Custom Attributes

**User Story:** As a maintainer, I want invalid Custom_Attributes rejected with clear errors, so that the mock never emits malformed or ambiguous assertions.

#### Acceptance Criteria

1. IF a Custom_Attribute has an empty Name after trimming whitespace, THEN THE Auth_Endpoint SHALL respond with HTTP 400 and a message identifying the invalid row.
2. IF a Custom_Attribute Name exceeds 256 characters, THEN THE Auth_Endpoint SHALL respond with HTTP 400 and a message identifying the invalid row.
3. IF a Custom_Attribute NameFormat is non-empty and is not a syntactically valid absolute URI, THEN THE Auth_Endpoint SHALL respond with HTTP 400 and a message identifying the invalid row.
4. IF a Custom_Attribute Value exceeds 4096 characters, THEN THE Auth_Endpoint SHALL respond with HTTP 400 and a message identifying the invalid row.
5. IF the request contains more than the Maximum_Custom_Attributes, THEN THE Auth_Endpoint SHALL respond with HTTP 400 and a message stating the maximum.
6. IF a Custom_Attribute Name equals the Name of a Default_Attribute and uses the Default_NameFormat, THEN THE Auth_Endpoint SHALL respond with HTTP 400 and a message stating the Name is reserved.
7. IF the Custom_Attributes payload is not parseable, THEN THE Auth_Endpoint SHALL respond with HTTP 400 and the message "Invalid custom attributes".
8. IF the Auth_Endpoint rejects a request for an invalid Custom_Attribute, THEN THE Auth_Endpoint SHALL return no SAML_Response.
9. THE Login_Page SHALL apply the same validation rules for Name presence, length limits, and Maximum_Custom_Attributes before submission, so that the user sees the error without leaving the form.

### Requirement 5: Prefill Custom Attributes via URL

**User Story:** As a tester, I want to prefill Custom_Attributes through the login URL, so that I can start repeatable SP-initiated tests without retyping.

#### Acceptance Criteria

1. WHERE the login URL contains a valid `customAttributes` query parameter, THE Login_Page SHALL render one prefilled row per entry of that parameter.
2. THE Login_Page SHALL accept the `customAttributes` query parameter as a JSON array of objects with the keys `name`, `nameFormat`, and `value`.
3. IF the `customAttributes` query parameter is not a valid JSON array of objects, THEN THE Login_Page SHALL render zero Custom_Attribute rows and display a warning message.
4. IF the `customAttributes` query parameter contains more entries than the Maximum_Custom_Attributes, THEN THE Login_Page SHALL render the first Maximum_Custom_Attributes entries and display a warning message.

### Requirement 6: Tests and Documentation

**User Story:** As a maintainer, I want the feature covered by tests and documentation, so that regressions are caught and users know how to use it.

#### Acceptance Criteria

1. THE Mock_IdP test suite SHALL include API tests in `tests/api` covering emission of Custom_Attributes with each Standard_NameFormat, a Custom NameFormat, repeated Names, no Custom_Attributes, and each rejection case of Requirement 4.
2. THE Mock_IdP test suite SHALL include an end-to-end test in `tests/e2e` that adds, fills, and removes Custom_Attribute rows and submits the form.
3. THE Mock_IdP test suite SHALL include a test that verifies the Response and Assertion signatures of a SAML_Response containing Custom_Attributes.
4. THE README SHALL document the Custom_Attributes form section, the NameFormat options, the validation limits, and the `customAttributes` query parameter.
