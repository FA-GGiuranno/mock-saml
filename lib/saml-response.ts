import crypto from 'crypto';
import saml from '@boxyhq/saml20';
import { create } from 'xmlbuilder2';
import {
  DEFAULT_NAME_FORMAT,
  NAME_ID_FORMAT_EMAIL,
  groupAttributes,
  type CustomAttribute,
  type NameIdSubject,
} from './custom-attributes';

const PROTOCOL_NS = 'urn:oasis:names:tc:SAML:2.0:protocol';
const ASSERTION_NS = 'urn:oasis:names:tc:SAML:2.0:assertion';
const XML_SCHEMA_NS = 'http://www.w3.org/2001/XMLSchema';
const XML_SCHEMA_INSTANCE_NS = 'http://www.w3.org/2001/XMLSchema-instance';

// Same parameters as the signed Response built by @boxyhq/saml20 createSAMLResponse (3.2.1).
const CLOCK_SKEW_TOLERANCE_MINUTES = 5;
const TTL_MINUTES = 10;

export type Claims = { email: string; raw: Record<string, string> };

const generateId = () => '_' + crypto.randomBytes(10).toString('hex');

// XML 1.0 forbids these code points; xmlbuilder2 would otherwise emit them verbatim.
// eslint-disable-next-line no-control-regex
const ILLEGAL_CHAR = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;

const REFERENCE: Record<string, string> = { '\t': '&#x9;', '\n': '&#xA;', '\r': '&#xD;' };

// Keeps tab/newline/CR from being normalized away on parse (which would break the signature),
// as the library does: CR in text, tab/LF/CR inside tags (attribute values). No CDATA/comments here.
function escapeNormalizedWhitespace(xml: string): string {
  let out = '';
  let at = 0;
  for (;;) {
    const open = xml.indexOf('<', at);
    const chunk = open === -1 ? xml.slice(at) : xml.slice(at, open);
    out += chunk.replace(/\r/g, REFERENCE['\r']);
    if (open === -1) return out;
    const end = xml.indexOf('>', open + 1);
    if (end === -1) return out + xml.slice(open);
    out += xml.slice(open, end + 1).replace(/[\t\n\r]/g, (c) => REFERENCE[c]);
    at = end + 1;
  }
}

function buildXml(nodes: object): string {
  const xml = create({ version: '1.0', encoding: 'UTF-8' }, nodes).end();
  if (ILLEGAL_CHAR.test(xml)) {
    throw new Error('Invalid character in XML.');
  }
  return escapeNormalizedWhitespace(xml);
}

export async function createSignedSamlResponse(opts: {
  issuer: string;
  audience: string;
  acsUrl: string;
  requestId: string;
  claims: Claims;
  customAttributes: CustomAttribute[];
  // Overrides the Subject NameID (value and Format); defaults to the email address.
  nameId?: NameIdSubject;
  privateKey: string;
  publicKey: string;
}): Promise<string> {
  const { issuer, audience, acsUrl, requestId, claims, customAttributes, privateKey, publicKey } = opts;
  const nameId = opts.nameId ?? { value: claims.email, format: NAME_ID_FORMAT_EMAIL };

  const authDate = new Date();
  const authTimestamp = authDate.toISOString();
  authDate.setMinutes(authDate.getMinutes() - CLOCK_SKEW_TOLERANCE_MINUTES);
  const notBefore = authDate.toISOString();
  authDate.setMinutes(authDate.getMinutes() + CLOCK_SKEW_TOLERANCE_MINUTES + TTL_MINUTES);
  const notAfter = authDate.toISOString();

  const defaultAttributes = Object.keys(claims.raw || {}).map((name) => ({
    name,
    nameFormat: DEFAULT_NAME_FORMAT,
    values: [claims.raw[name]],
  }));
  const allAttributes = [...defaultAttributes, ...groupAttributes(customAttributes)];

  const nodes = {
    'samlp:Response': {
      '@Destination': acsUrl,
      '@ID': generateId(),
      '@InResponseTo': requestId,
      '@IssueInstant': authTimestamp,
      '@Version': '2.0',
      '@xmlns:samlp': PROTOCOL_NS,
      'saml:Issuer': {
        '@Format': 'urn:oasis:names:tc:SAML:2.0:nameid-format:entity',
        '@xmlns:saml': ASSERTION_NS,
        '#text': issuer,
      },
      'samlp:Status': {
        '@xmlns:samlp': PROTOCOL_NS,
        'samlp:StatusCode': {
          '@Value': 'urn:oasis:names:tc:SAML:2.0:status:Success',
        },
      },
      'saml:Assertion': {
        '@ID': generateId(),
        '@IssueInstant': authTimestamp,
        '@Version': '2.0',
        '@xmlns:saml': ASSERTION_NS,
        '@xmlns:xs': XML_SCHEMA_NS,
        'saml:Issuer': {
          '@Format': 'urn:oasis:names:tc:SAML:2.0:nameid-format:entity',
          '@xmlns:saml': ASSERTION_NS,
          '#text': issuer,
        },
        'saml:Subject': {
          '@xmlns:saml': ASSERTION_NS,
          'saml:NameID': {
            '@Format': nameId.format,
            '#text': nameId.value,
          },
          'saml:SubjectConfirmation': {
            '@Method': 'urn:oasis:names:tc:SAML:2.0:cm:bearer',
            'saml:SubjectConfirmationData': {
              '@InResponseTo': requestId,
              '@NotOnOrAfter': notAfter,
              '@Recipient': acsUrl,
            },
          },
        },
        'saml:Conditions': {
          '@NotBefore': notBefore,
          '@NotOnOrAfter': notAfter,
          '@xmlns:saml': ASSERTION_NS,
          'saml:AudienceRestriction': {
            'saml:Audience': {
              '#text': audience,
            },
          },
        },
        'saml:AuthnStatement': {
          '@AuthnInstant': authTimestamp,
          '@SessionIndex': requestId,
          '@xmlns:saml': ASSERTION_NS,
          'saml:AuthnContext': {
            'saml:AuthnContextClassRef': {
              '#text': 'urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport',
            },
          },
        },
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
        },
      },
    },
  };

  const xml = buildXml(nodes);
  const signedAssertionXml = saml.sign(xml, privateKey, publicKey, '//*[local-name(.)="Assertion"]');
  return saml.sign(
    signedAssertionXml,
    privateKey,
    publicKey,
    `/*[local-name(.)="Response" and namespace-uri(.)="${PROTOCOL_NS}"]`
  );
}
