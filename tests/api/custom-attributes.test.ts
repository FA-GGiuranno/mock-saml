import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import fc from 'fast-check';
import saml from '@boxyhq/saml20';
import xpath from 'xpath';
import handler from 'pages/api/saml/auth';
import { extractSamlResponse, fixture, mockApi, sp } from '../helpers';
import {
  DEFAULT_NAME_FORMAT,
  STANDARD_NAME_FORMATS,
  groupAttributes,
  type CustomAttribute,
} from 'lib/custom-attributes';
import { MAX_CUSTOM_ATTRIBUTES } from 'lib/custom-attributes';
import { createSignedSamlResponse } from 'lib/saml-response';

const privateKey = fixture('idp-key.pem');
const publicKey = fixture('idp-cert.pem');

const NS = { saml: 'urn:oasis:names:tc:SAML:2.0:assertion', ds: 'http://www.w3.org/2000/09/xmldsig#' };
const xpathSelect = xpath.useNamespaces(NS);
// xmldom nodes and the DOM lib types are structurally incompatible; bridge once here.
const select = (expr: string, node: unknown) => xpathSelect(expr, node as Node) as Element[];

const claims = {
  email: 'jackson@example.com',
  raw: { id: 'abc123', email: 'jackson@example.com', firstName: 'jackson', lastName: 'jackson' },
};

const build = (customAttributes: CustomAttribute[]) =>
  createSignedSamlResponse({
    issuer: 'https://idp.test/entityid',
    audience: 'https://sp.test/entityid',
    acsUrl: 'https://sp.test/acs',
    requestId: 'req-1',
    claims,
    customAttributes,
    privateKey,
    publicKey,
  });

type ReadAttribute = { name: string; nameFormat: string; values: string[]; types: (string | null)[] };

// Reads the raw XML directly: saml.parse/validate drop NameFormat and merge same-Name attributes.
const readAttributes = (xml: string): ReadAttribute[] => {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const nodes = select('//saml:AttributeStatement/saml:Attribute', doc) as Element[];
  return nodes.map((el) => {
    const values = select('saml:AttributeValue', el) as Element[];
    return {
      name: el.getAttribute('Name') as string,
      nameFormat: el.getAttribute('NameFormat') as string,
      values: values.map((v) => v.textContent ?? ''),
      types: values.map((v) => v.getAttributeNS('http://www.w3.org/2001/XMLSchema-instance', 'type')),
    };
  });
};

// XML 1.0 legal characters only, biased toward the special characters under test.
const xmlChar = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom('<', '>', '&', '"', "'", ' ', '\t', '\n', '\r') },
  { weight: 5, arbitrary: fc.string({ unit: 'grapheme-ascii', minLength: 1, maxLength: 1 }) },
  { weight: 1, arbitrary: fc.constantFrom('é', '✓', '日') }
);
const xmlString = (maxLength: number) => fc.array(xmlChar, { maxLength }).map((c) => c.join(''));

// Prefixed so names never collide with the Default_Attributes.
const nameArb = xmlString(20).map((s) => `x${s}`);
const nameFormatArb = fc.oneof(
  fc.constantFrom(...STANDARD_NAME_FORMATS),
  fc.constant('http://example.test/fmt?a=1&b=<2>"\''),
  fc.stringMatching(/^[a-z0-9]{1,10}$/).map((s) => `urn:custom:${s}`)
);
const attributeArb: fc.Arbitrary<CustomAttribute> = fc.record({
  name: nameArb,
  nameFormat: nameFormatArb,
  value: xmlString(40),
});
const attributesArb = fc.array(attributeArb, { maxLength: 8 });

// Few distinct names/formats so duplicates are common.
const duplicateHeavyArb = fc.array(
  fc.record({
    name: fc.constantFrom('xa', 'xb'),
    nameFormat: fc.constantFrom(...STANDARD_NAME_FORMATS),
    value: xmlString(10),
  }),
  { minLength: 2, maxLength: 10 }
);

const runs = { numRuns: 100 };

describe('createSignedSamlResponse properties', () => {
  // Feature: saml-custom-attributes, Property 1: Custom attribute round trip through the signed response
  it('Property 1: round-trips every (Name, NameFormat) group with xs:string values', async () => {
    await fc.assert(
      fc.asyncProperty(attributesArb, async (attrs) => {
        const read = readAttributes(await build(attrs));
        for (const group of groupAttributes(attrs)) {
          const found = read.filter((a) => a.name === group.name && a.nameFormat === group.nameFormat);
          assert.equal(found.length, 1);
          assert.deepEqual(found[0].values, group.values);
          assert.ok(found[0].types.every((t) => t === 'xs:string'));
        }
      }),
      runs
    );
  });

  // Feature: saml-custom-attributes, Property 2: Custom attributes follow default attributes in submitted order
  it('Property 2: default attributes first, then custom groups in first-seen order', async () => {
    await fc.assert(
      fc.asyncProperty(attributesArb, async (attrs) => {
        const read = readAttributes(await build(attrs));
        const expected = [
          ...Object.keys(claims.raw).map((name) => ({ name, nameFormat: DEFAULT_NAME_FORMAT })),
          ...groupAttributes(attrs).map(({ name, nameFormat }) => ({ name, nameFormat })),
        ];
        assert.deepEqual(
          read.map(({ name, nameFormat }) => ({ name, nameFormat })),
          expected
        );
      }),
      runs
    );
  });

  // Feature: saml-custom-attributes, Property 3: Same Name and NameFormat merge into one attribute
  it('Property 3: duplicate (Name, NameFormat) entries merge into one attribute', async () => {
    await fc.assert(
      fc.asyncProperty(duplicateHeavyArb, async (attrs) => {
        const read = readAttributes(await build(attrs));
        for (const [i, group] of groupAttributes(attrs).entries()) {
          const found = read.filter((a) => a.name === group.name && a.nameFormat === group.nameFormat);
          assert.equal(found.length, 1);
          assert.deepEqual(found[0].values, group.values);
          assert.equal(read[Object.keys(claims.raw).length + i], found[0]);
        }
      }),
      runs
    );
  });
});

describe('createSignedSamlResponse examples', () => {
  it('without custom attributes emits exactly the four default attributes', async () => {
    const read = readAttributes(await build([]));
    assert.deepEqual(
      read.map((a) => [a.name, a.nameFormat, a.values]),
      Object.entries(claims.raw).map(([k, v]) => [k, DEFAULT_NAME_FORMAT, [v]])
    );
  });

  it('keeps Response and Assertion signatures valid with custom attributes', async () => {
    const xml = await build([
      { name: 'department', nameFormat: DEFAULT_NAME_FORMAT, value: 'engineering' },
      { name: 'role', nameFormat: 'urn:custom:fmt', value: 'a<b&c' },
    ]);
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    const signatures = select('//ds:Signature', doc) as Element[];
    assert.equal(signatures.length, 2);
    const parents = signatures.map((s) => (s.parentNode as Element).localName).sort();
    assert.deepEqual(parents, ['Assertion', 'Response']);

    const profile = await saml.validate(xml, {
      publicKey,
      audience: 'https://sp.test/entityid',
      inResponseTo: 'req-1',
      recipient: 'https://sp.test/acs',
    });
    assert.equal(profile.claims.department, 'engineering');
    assert.equal(profile.claims.role, 'a<b&c');
  });

  it('invalidates the signature when a custom attribute value is tampered with', async () => {
    const xml = (
      await build([{ name: 'department', nameFormat: DEFAULT_NAME_FORMAT, value: 'engineering' }])
    ).replace('engineering', 'finance');
    await assert.rejects(
      saml.validate(xml, {
        publicKey,
        audience: 'https://sp.test/entityid',
        inResponseTo: 'req-1',
        recipient: 'https://sp.test/acs',
      })
    );
  });
});

describe('POST /api/saml/auth with customAttributes', () => {
  const post = async (customAttributes?: unknown) => {
    const { req, res } = mockApi({
      method: 'POST',
      body: {
        audience: sp.entityId,
        acsUrl: sp.acsUrl,
        id: 'req-1',
        email: 'jackson@example.com',
        ...(customAttributes === undefined ? {} : { customAttributes }),
      },
    });
    await handler(req, res);
    return res;
  };

  const attributesOf = (res: Awaited<ReturnType<typeof post>>) =>
    readAttributes(extractSamlResponse(res._getData()));

  it('emits custom attributes with each standard NameFormat and a custom one', async () => {
    const formats = [...STANDARD_NAME_FORMATS, 'urn:custom:fmt'];
    const res = await post(
      JSON.stringify(formats.map((nameFormat, i) => ({ name: `attr${i}`, nameFormat, value: `v${i}` })))
    );
    assert.equal(res._getStatusCode(), 200);
    const read = attributesOf(res);
    formats.forEach((nameFormat, i) => {
      const found = read.find((a) => a.name === `attr${i}`);
      assert.equal(found?.nameFormat, nameFormat);
      assert.deepEqual(found?.values, [`v${i}`]);
    });
  });

  it('merges repeated names and resolves an empty NameFormat to the default', async () => {
    const res = await post(
      JSON.stringify([
        { name: 'group', nameFormat: '', value: 'a' },
        { name: 'group', value: 'b' },
        { name: 'group', nameFormat: 'urn:custom:fmt', value: 'c' },
      ])
    );
    assert.equal(res._getStatusCode(), 200);
    const groups = attributesOf(res).filter((a) => a.name === 'group');
    assert.deepEqual(
      groups.map((g) => [g.nameFormat, g.values]),
      [
        [DEFAULT_NAME_FORMAT, ['a', 'b']],
        ['urn:custom:fmt', ['c']],
      ]
    );
  });

  it('emits only the default attributes when none are submitted', async () => {
    for (const body of [undefined, '', '[]']) {
      const res = await post(body);
      assert.equal(res._getStatusCode(), 200);
      assert.deepEqual(
        attributesOf(res).map((a) => a.name),
        ['id', 'email', 'firstName', 'lastName']
      );
    }
  });

  const rejections: [string, unknown, string][] = [
    ['empty name', JSON.stringify([{ name: '  ', value: 'x' }]), 'Row 1: name is required'],
    ['long name', JSON.stringify([{ name: 'n'.repeat(257) }]), 'Row 1: name is too long'],
    [
      'bad NameFormat',
      JSON.stringify([{ name: 'a' }, { name: 'b', nameFormat: 'not a uri' }]),
      'Row 2: nameFormat must be a valid absolute URI',
    ],
    ['long value', JSON.stringify([{ name: 'a', value: 'v'.repeat(4097) }]), 'Row 1: value is too long'],
    [
      'too many',
      JSON.stringify(Array.from({ length: MAX_CUSTOM_ATTRIBUTES + 1 }, (_, i) => ({ name: `a${i}` }))),
      `At most ${MAX_CUSTOM_ATTRIBUTES} custom attributes are allowed`,
    ],
    ['reserved name', JSON.stringify([{ name: 'email' }]), "Row 1: name 'email' is reserved"],
    ['invalid JSON', '{nope', 'Invalid custom attributes'],
    ['non-array JSON', '{"name":"a"}', 'Invalid custom attributes'],
  ];

  for (const [label, payload, message] of rejections) {
    it(`rejects ${label} with 400 and no SAMLResponse`, async () => {
      const res = await post(payload);
      assert.equal(res._getStatusCode(), 400);
      assert.equal(res._getData(), message);
      assert.doesNotMatch(String(res._getData()), /SAMLResponse/);
    });
  }

  it('allows a default attribute name with a non-default NameFormat', async () => {
    const res = await post(JSON.stringify([{ name: 'email', nameFormat: 'urn:custom:fmt', value: 'x' }]));
    assert.equal(res._getStatusCode(), 200);
  });

  it('uses the imported NameID and format as the Subject', async () => {
    const { req, res } = mockApi({
      method: 'POST',
      body: {
        audience: sp.entityId,
        acsUrl: sp.acsUrl,
        id: 'req-1',
        email: 'jackson@example.com',
        nameId: 'GE_93887',
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
      },
    });
    await handler(req, res);
    assert.equal(res._getStatusCode(), 200);
    const doc = new DOMParser().parseFromString(extractSamlResponse(res._getData()), 'text/xml');
    const [nameId] = select('//saml:Subject/saml:NameID', doc);
    assert.equal(nameId.textContent, 'GE_93887');
    assert.equal(nameId.getAttribute('Format'), 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified');
  });

  it('keeps the email NameID when no override is posted', async () => {
    const res = await post();
    const doc = new DOMParser().parseFromString(extractSamlResponse(res._getData()), 'text/xml');
    const [nameId] = select('//saml:Subject/saml:NameID', doc);
    assert.equal(nameId.textContent, 'jackson@example.com');
    assert.match(nameId.getAttribute('Format') ?? '', /emailAddress$/);
  });

  it('rejects an invalid nameIdFormat', async () => {
    const { req, res } = mockApi({
      method: 'POST',
      body: {
        audience: sp.entityId,
        acsUrl: sp.acsUrl,
        id: 'r',
        email: 'a@example.com',
        nameId: 'x',
        nameIdFormat: 'bad',
      },
    });
    await handler(req, res);
    assert.equal(res._getStatusCode(), 400);
    assert.equal(res._getData(), 'Invalid nameIdFormat');
  });
});
