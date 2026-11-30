import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import {
  DEFAULT_ATTRIBUTE_NAMES,
  DEFAULT_NAME_FORMAT,
  MAX_CUSTOM_ATTRIBUTES,
  MAX_NAME_LENGTH,
  MAX_VALUE_LENGTH,
  parseCustomAttributesPayload,
  importSamlResponseAttributes,
  parseNameIdSubject,
  parsePrefillCustomAttributes,
  rowsReducer,
  rowsToInputs,
  STANDARD_NAME_FORMATS,
  type AttributeRow,
  validateAttributes,
  type CustomAttributeInput,
} from 'lib/custom-attributes';

const runs = { numRuns: 100 };

const validName = fc
  .stringMatching(/^[A-Za-z][A-Za-z0-9_.-]{0,29}$/)
  .filter((n) => !(DEFAULT_ATTRIBUTE_NAMES as readonly string[]).includes(n));
const validValue = fc.string({ maxLength: 50 });
const validFormat = fc.oneof(
  fc.constant(DEFAULT_NAME_FORMAT),
  fc.constant('urn:oasis:names:tc:SAML:2.0:attrname-format:uri'),
  fc.stringMatching(/^[a-z]{1,8}$/).map((s) => `urn:test:${s}`)
);
const validEntry: fc.Arbitrary<CustomAttributeInput> = fc.record({
  name: validName,
  nameFormat: validFormat,
  value: validValue,
});
const whitespace = fc.stringMatching(/^[ \t\n]{0,5}$/);

// Splices `bad` at a random position of a list of valid entries and returns the list and the 1-based row.
const withBadEntry = (bad: fc.Arbitrary<CustomAttributeInput>) =>
  fc.tuple(fc.array(validEntry, { maxLength: 5 }), bad).chain(([list, entry]) =>
    fc.nat({ max: list.length }).map((pos) => ({
      list: [...list.slice(0, pos), entry, ...list.slice(pos)],
      row: pos + 1,
    }))
  );

const assertRowError = (result: ReturnType<typeof validateAttributes>, row: number) => {
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok('row' in result.error);
    assert.equal((result.error as { row: number }).row, row);
  }
};

describe('custom attributes validation properties', () => {
  it('Property 4: empty name is rejected', () => {
    // Feature: saml-custom-attributes, Property 4: Empty Name is rejected
    fc.assert(
      fc.property(
        withBadEntry(
          fc.record({
            name: fc.oneof(whitespace, fc.constant(undefined), fc.constant(null)),
            nameFormat: validFormat,
            value: validValue,
          })
        ),
        ({ list, row }) => assertRowError(validateAttributes(list), row)
      ),
      runs
    );
  });

  it('Property 5: oversized name or value is rejected', () => {
    // Feature: saml-custom-attributes, Property 5: Oversized Name or Value is rejected
    const oversizedName = fc.integer({ min: MAX_NAME_LENGTH + 1, max: MAX_NAME_LENGTH + 50 }).map((n) => ({
      name: 'a'.repeat(n),
      nameFormat: DEFAULT_NAME_FORMAT,
      value: 'v',
    }));
    const oversizedValue = fc
      .tuple(validName, fc.integer({ min: MAX_VALUE_LENGTH + 1, max: MAX_VALUE_LENGTH + 50 }))
      .map(([name, n]) => ({ name, nameFormat: DEFAULT_NAME_FORMAT, value: 'v'.repeat(n) }));
    fc.assert(
      fc.property(withBadEntry(fc.oneof(oversizedName, oversizedValue)), ({ list, row }) =>
        assertRowError(validateAttributes(list), row)
      ),
      runs
    );
  });

  it('Property 6: malformed NameFormat URI is rejected', () => {
    // Feature: saml-custom-attributes, Property 6: Malformed NameFormat URI is rejected
    const malformed = fc.string({ minLength: 1, maxLength: 30 }).filter((s) => {
      try {
        new URL(s);
        return false;
      } catch {
        return true;
      }
    });
    fc.assert(
      fc.property(
        withBadEntry(fc.record({ name: validName, nameFormat: malformed, value: validValue })),
        ({ list, row }) => assertRowError(validateAttributes(list), row)
      ),
      runs
    );
  });

  it('Property 7: reserved default name with default NameFormat is rejected, other NameFormats are not', () => {
    // Feature: saml-custom-attributes, Property 7: Reserved default name with default NameFormat is rejected
    const reserved = fc.constantFrom(...DEFAULT_ATTRIBUTE_NAMES);
    const nonDefaultFormat = fc.oneof(
      fc.constant('urn:oasis:names:tc:SAML:2.0:attrname-format:uri'),
      fc.constant('urn:oasis:names:tc:SAML:2.0:attrname-format:basic'),
      fc.stringMatching(/^[a-z]{1,8}$/).map((s) => `urn:test:${s}`)
    );
    const padded = fc.tuple(whitespace, reserved, whitespace).map(([a, n, b]) => `${a}${n}${b}`);

    fc.assert(
      fc.property(
        padded,
        fc.oneof(fc.constant(DEFAULT_NAME_FORMAT), fc.constant(''), fc.constant(undefined)),
        validValue,
        (name, nameFormat, value) => {
          const result = validateAttributes([{ name, nameFormat, value }]);
          assertRowError(result, 1);
          if (!result.ok) assert.match(result.error.message, /reserved/);
        }
      ),
      runs
    );
    fc.assert(
      fc.property(padded, nonDefaultFormat, validValue, (name, nameFormat, value) => {
        const result = validateAttributes([{ name, nameFormat, value }]);
        assert.equal(result.ok, true);
      }),
      runs
    );
  });

  it('Property 8: unparseable payload is rejected with a fixed message', () => {
    // Feature: saml-custom-attributes, Property 8: Unparseable payload is rejected with a fixed message
    const notJson = fc.string({ minLength: 1 }).filter((s) => {
      try {
        JSON.parse(s);
        return false;
      } catch {
        return true;
      }
    });
    const notArrayOfObjects = fc
      .oneof(
        fc.jsonValue().filter((v) => !Array.isArray(v)),
        fc.array(
          fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null), fc.array(fc.integer())),
          {
            minLength: 1,
          }
        )
      )
      .map((v) => JSON.stringify(v));
    fc.assert(
      fc.property(fc.oneof(notJson, notArrayOfObjects), (raw) => {
        const result = parseCustomAttributesPayload(raw);
        assert.equal(result.ok, false);
        if (!result.ok) assert.equal(result.error.message, 'Invalid custom attributes');
      }),
      runs
    );
  });

  it('Property 9: attribute count above max is rejected', () => {
    // Feature: saml-custom-attributes, Property 9: Attribute count above max is rejected
    fc.assert(
      fc.property(
        fc.array(validEntry, { minLength: MAX_CUSTOM_ATTRIBUTES + 1, maxLength: MAX_CUSTOM_ATTRIBUTES + 15 }),
        (list) => {
          assert.equal(validateAttributes(list).ok, false);
          assert.equal(parseCustomAttributesPayload(JSON.stringify(list)).ok, false);
        }
      ),
      runs
    );
  });

  it('Property 11: empty NameFormat resolves to the default', () => {
    // Feature: saml-custom-attributes, Property 11: Empty NameFormat resolves to default
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            name: validName,
            nameFormat: fc.constantFrom('', undefined, null),
            value: validValue,
          }),
          { minLength: 1, maxLength: MAX_CUSTOM_ATTRIBUTES }
        ),
        (list) => {
          const result = validateAttributes(list);
          assert.equal(result.ok, true);
          if (result.ok) {
            assert.equal(result.attributes.length, list.length);
            for (const a of result.attributes) assert.equal(a.nameFormat, DEFAULT_NAME_FORMAT);
          }
        }
      ),
      runs
    );
  });
});

describe('row reducer and prefill properties', () => {
  const actionArb = fc.oneof(
    fc.constant({ kind: 'add' as const }),
    fc.record({ kind: fc.constant('remove' as const), index: fc.integer({ min: -1, max: 25 }) })
  );

  // Feature: saml-custom-attributes, Property 10: Sequential add/remove operations preserve order and count
  it('Property 10: add/remove keeps count, relative order, and serialization order', () => {
    fc.assert(
      fc.property(fc.array(actionArb, { maxLength: 250 }), (actions) => {
        let rows: AttributeRow[] = [];
        let model: number[] = [];
        let next = 0;
        for (const a of actions) {
          if (a.kind === 'add') {
            const before = rows.length;
            rows = rowsReducer(rows, { type: 'add' });
            if (before < MAX_CUSTOM_ATTRIBUTES) {
              // Tag the new row so identity can be tracked through later removals.
              rows = rowsReducer(rows, {
                type: 'update',
                index: rows.length - 1,
                changes: { name: `r${next}` },
              });
              model.push(next++);
            }
          } else {
            rows = rowsReducer(rows, { type: 'remove', index: a.index });
            if (a.index >= 0 && a.index < model.length) model = model.filter((_, i) => i !== a.index);
          }
          assert.ok(rows.length <= MAX_CUSTOM_ATTRIBUTES);
        }
        assert.deepEqual(
          rows.map((r) => r.name),
          model.map((n) => `r${n}`)
        );
        assert.deepEqual(
          rowsToInputs(rows).map((i) => i.name),
          model.map((n) => `r${n}`)
        );
      }),
      runs
    );
  });

  const entryArb = fc.record(
    {
      name: fc.string({ maxLength: 10 }),
      nameFormat: fc.oneof(fc.constantFrom(...STANDARD_NAME_FORMATS), fc.constant('urn:x:y')),
      value: fc.string({ maxLength: 10 }),
    },
    { requiredKeys: [] }
  );

  // Feature: saml-custom-attributes, Property 12: Query-parameter prefill renders valid entries and bounds invalid ones
  it('Property 12: prefill renders valid entries, truncates above the max, rejects invalid input', () => {
    fc.assert(
      fc.property(fc.array(entryArb, { maxLength: MAX_CUSTOM_ATTRIBUTES + 10 }), (entries) => {
        const { rows, warning } = parsePrefillCustomAttributes(JSON.stringify(entries));
        const expected = entries.slice(0, MAX_CUSTOM_ATTRIBUTES);
        assert.deepEqual(
          rows.map((r) => r.name),
          expected.map((e) => e.name ?? '')
        );
        assert.deepEqual(
          rowsToInputs(rows).map((r) => r.nameFormat),
          expected.map((e) => e.nameFormat ?? DEFAULT_NAME_FORMAT)
        );
        assert.equal(warning !== undefined, entries.length > MAX_CUSTOM_ATTRIBUTES);
      }),
      runs
    );

    fc.assert(
      fc.property(
        fc.oneof(
          fc.string().filter((s) => {
            try {
              JSON.parse(s);
              return false;
            } catch {
              return true;
            }
          }),
          fc.constantFrom('{}', '"x"', '1', 'null', '[1]', '[[]]', '[null]', '[{"name":1}]')
        ),
        (raw) => {
          const { rows, warning } = parsePrefillCustomAttributes(raw);
          assert.equal(rows.length, 0);
          assert.ok(warning);
        }
      ),
      runs
    );
  });

  it('returns no rows and no warning when the parameter is absent', () => {
    assert.deepEqual(parsePrefillCustomAttributes(undefined), { rows: [], warning: undefined });
  });
});

describe('importSamlResponseAttributes', () => {
  const basic = 'urn:oasis:names:tc:SAML:2.0:attrname-format:basic';
  // Deliberately not well-formed (unclosed Audience/Conditions/Assertion), like real pasted samples.
  const sample = `<?xml version="1.0"?>
<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">
  <saml:Issuer>https://idp.example</saml:Issuer>
  <saml:EncryptedAssertion><saml:Assertion>
    <saml:Conditions><saml:AudienceRestriction><saml:Audience>https://sp.example
    <saml:AttributeStatement>
      <saml:Attribute Name="CSESrAbi" NameFormat="${basic}">
        <saml:AttributeValue>03075</saml:AttributeValue>
      </saml:Attribute>
      <saml:Attribute Name="CSESrcoduff" NameFormat="${basic}">
        <saml:AttributeValue/>
      </saml:Attribute>
      <saml:Attribute Name="CSESrtermprec" NameFormat="${basic}">
        <saml:AttributeValue>Z6L]</saml:AttributeValue>
      </saml:Attribute>
      <saml:Attribute Name="CSESrabides" NameFormat="${basic}">
        <saml:AttributeValue>BANCA &amp; CO &lt;1&gt; &#65;</saml:AttributeValue>
      </saml:Attribute>
      <saml:Attribute Name="groups">
        <saml:AttributeValue>a</saml:AttributeValue>
        <saml:AttributeValue>b</saml:AttributeValue>
      </saml:Attribute>
      <saml:Attribute Name="email" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:unspecified">
        <saml:AttributeValue>x@y.z</saml:AttributeValue>
      </saml:Attribute>
      <saml:Attribute Name='custom' NameFormat='urn:x:y'><saml:AttributeValue>q</saml:AttributeValue></saml:Attribute>
    </saml:AttributeStatement>`;

  it('extracts attributes, formats and values from a malformed response', () => {
    const { rows, warning, error } = importSamlResponseAttributes(sample);
    assert.equal(error, undefined);
    assert.match(warning ?? '', /Skipped reserved attributes: email/);
    assert.deepEqual(
      rowsToInputs(rows).map((r) => [r.name, r.nameFormat, r.value]),
      [
        ['CSESrAbi', basic, '03075'],
        ['CSESrcoduff', basic, ''],
        ['CSESrtermprec', basic, 'Z6L]'],
        ['CSESrabides', basic, 'BANCA & CO <1> A'],
        ['groups', DEFAULT_NAME_FORMAT, 'a'],
        ['groups', DEFAULT_NAME_FORMAT, 'b'],
        ['custom', 'urn:x:y', 'q'],
      ]
    );
    assert.ok(validateAttributes(rowsToInputs(rows)).ok);
  });

  it('accepts a base64 encoded response', () => {
    const { rows } = importSamlResponseAttributes(Buffer.from(sample).toString('base64'));
    assert.equal(rows.length, 7);
  });

  it('imports more than 20 attributes up to the maximum', () => {
    const many = Array.from(
      { length: 48 },
      (_, i) =>
        `<saml:Attribute Name="a${i}"><saml:AttributeValue>${i}</saml:AttributeValue></saml:Attribute>`
    ).join('');
    assert.equal(importSamlResponseAttributes(many).rows.length, 48);
  });

  it('reports an error when no attribute is found', () => {
    assert.ok(importSamlResponseAttributes('<a>nothing</a>').error);
    assert.ok(importSamlResponseAttributes('').error);
  });

  it('extracts the NameID value and format', () => {
    const xml = `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified">GE_93887</saml:NameID></saml:Subject>
      <saml:Attribute Name="a"><saml:AttributeValue>1</saml:AttributeValue></saml:Attribute>`;
    assert.deepEqual(importSamlResponseAttributes(xml).nameId, {
      value: 'GE_93887',
      format: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
    });
    assert.equal(importSamlResponseAttributes(sample).nameId, undefined);
  });

  it('validates the NameID overrides', () => {
    assert.deepEqual(parseNameIdSubject(undefined, undefined), { ok: true });
    assert.deepEqual(parseNameIdSubject('x', ''), {
      ok: true,
      nameId: { value: 'x', format: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress' },
    });
    assert.equal(parseNameIdSubject('x'.repeat(257), '').ok, false);
    assert.equal(parseNameIdSubject('x', 'not a uri').ok, false);
    assert.equal(parseNameIdSubject(['x'], '').ok, false);
  });
});
